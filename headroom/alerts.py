"""Kursalarme: anlegen, Trendlinien-Alarme, Prüfung jede Minute."""

import bisect
import math
import os
import time
import urllib.error
import urllib.parse
import urllib.request

from .auth import USER_RE
from .cache import cached, fresh_only
from .config import DATA
from .drawings import clean_drawing
from .fx import quotes
from .market import INTERVALS, chart
from .storage import SYMBOL_RE, CorruptFile, clean_text, lock_for, read_doc, user_file, write_doc
from .telegram import APP_URL, tg_notify
from .userdata import load_prefs, new_list_id
from .yahoo import UpstreamError

# ---------------------------------------------------------------- Kursalarme
# alerts.json je Benutzer: [{id, symbol, name, price, dir: "above"|"below", note, active, created, triggered, hit}]
# Kurs in Originalwährung des Titels. Ein Hintergrund-Thread prüft jede Minute alle aktiven Alarme (gleiche
# Sammelabfragen und Caches wie die Liste) und meldet ausgelöste per Telegram. Jeder Alarm löst einmal aus und lässt
# sich danach wieder scharf schalten.

ALERT_MAX = 100             # Alarme je Benutzer
ALERT_EVERY = int(os.environ.get("HEADROOM_ALERT_EVERY") or 60)  # Sekunden zwischen zwei Prüfungen


def alerts_file(user):
    return user_file(user, "alerts.json")


def alerts_lock(user):
    """Sperre der Alarm-Datei eines Benutzers: um Lesen, Ändern und Speichern (App, Zeichnungen, Prüfung)."""
    return lock_for(alerts_file(user))


def load_alerts(user):
    return read_doc(alerts_file(user), [], list)


def save_alerts(user, alerts):
    write_doc(alerts_file(user), alerts)


def quote_list(symbols):
    """Kurse in Originalwährung als Liste – gleiche Sammelabfragen und Caches wie die Liste."""
    return quotes(symbols)["quotes"]


def current_price(symbol):
    """Aktueller Kurs in Originalwährung oder None."""
    try:
        with fresh_only():  # Richtung des Alarms hängt am aktuellen Kurs – kein Stand aus dem Zwischenspeicher
            q = quote_list([symbol])[0]
    except (UpstreamError, IndexError):
        return None
    p = q.get("price")
    return p if isinstance(p, (int, float)) and math.isfinite(p) else None


# Alarm an einer Trendlinie oder einem Strahl: Die Linie läuft im Chart gerade durch die Kerzen (nicht durch die
# Kalenderzeit – Wochenenden und Nächte zählen nicht). Deshalb rechnet der Server wie das Chart: Zeit → Kerzenposition
# im Zeitrahmen, in dem der Alarm angelegt wurde, und nimmt den Wert der Linie an der letzten Kerze.
LINE_TYPES = ("trend", "ray")
AXIS_TTL = {"5m": 60, "15m": 120, "1h": 300, "4h": 300, "1d": 900, "1wk": 3600, "1mo": 3600}


def bar_axis(symbol, tf):
    """Kerzenzeiten so, wie das Chart sie verwendet (Tageskerzen: Kalendertag an der Börse) und gmtoffset."""
    def build():
        d = chart(symbol, tf)
        intraday, gmt = d["intraday"], d["gmtoffset"]
        out = []
        for c in d["candles"]:
            t = c[0] if intraday else (c[0] + gmt) // 86400 * 86400
            if not out or t > out[-1]:
                out.append(t)
        return {"times": out, "gmt": 0 if intraday else gmt}
    return cached(("axis", symbol, tf), AXIS_TTL[tf], build)


def to_logical(times, t):
    """Kerzenposition (auch zwischen und außerhalb der Kerzen) – wie timeToLogical in draw.js."""
    n = len(times)
    diffs = sorted(times[i] - times[i - 1] for i in range(max(1, n - 60), n))
    step = diffs[len(diffs) // 2] if diffs else 86400
    if t <= times[0]:
        return (t - times[0]) / step
    if t >= times[-1]:
        return n - 1 + (t - times[-1]) / step
    i = bisect.bisect_right(times, t) - 1
    return i + (t - times[i]) / (times[i + 1] - times[i])


def line_level(line, axis):
    """Wert der Linie an der letzten Kerze (Originalwährung)."""
    times = axis["times"]
    if len(times) < 2:
        raise ValueError("Zu wenige Kerzen für die Linie")
    (a, b), gmt = line["points"], axis["gmt"]
    l1, l2, ln = to_logical(times, a["t"] + gmt), to_logical(times, b["t"] + gmt), len(times) - 1
    if abs(l2 - l1) < 1e-6:
        raise ValueError("Senkrechte Linie – kein Alarm möglich")
    if line["type"] == "ray" and l2 < l1:
        raise ValueError("Der Strahl zeigt nach links – kein Alarm möglich")
    k = (ln - l1) / (l2 - l1)
    if line.get("log"):
        if a["p"] <= 0 or b["p"] <= 0:
            raise ValueError("Ungültige Linie")
        return math.exp(math.log(a["p"]) + (math.log(b["p"]) - math.log(a["p"])) * k)
    return a["p"] + (b["p"] - a["p"]) * k


def clean_line(v):
    if not isinstance(v, dict) or v.get("type") not in LINE_TYPES or v.get("tf") not in INTERVALS:
        raise ValueError("Ungültige Linie")
    d = clean_drawing({"id": v.get("drawing"), "type": v["type"], "points": v.get("points")})
    return {"drawing": d["id"], "type": d["type"], "points": d["points"], "tf": v["tf"], "log": bool(v.get("log"))}


def alerts_action(body, user, price_of=current_price, axis_of=bar_axis):
    action = body.get("action")
    with alerts_lock(user):
        alerts = load_alerts(user)
        if action == "add":
            symbol = clean_text(body.get("symbol"), 30)
            if not SYMBOL_RE.match(symbol):
                raise ValueError("Ungültiges Symbol")
            if len(alerts) >= ALERT_MAX:
                raise ValueError(f"Höchstens {ALERT_MAX} Alarme")
            kind = body.get("kind") or "price"
            extra = {}
            if kind == "move":
                # Tagesbewegung: "above" = steigt heute um mindestens pct %, "below" = fällt um mindestens pct %
                try:
                    pct = float(body.get("pct"))
                except (TypeError, ValueError):
                    raise ValueError("Prozentwert fehlt") from None
                if not math.isfinite(pct) or not 0 < pct <= 1000:
                    raise ValueError("Prozentwert muss größer als 0 sein")
                d = body.get("dir")
                if d not in ("above", "below"):
                    raise ValueError("Richtung fehlt")
                target, extra = None, {"pct": pct}
            elif kind in ("price", "line"):
                if kind == "line":
                    line = clean_line(body.get("line"))
                    try:
                        target = line_level(line, axis_of(symbol, line["tf"]))
                    except UpstreamError:
                        raise ValueError("Kerzen für die Linie nicht abrufbar – bitte später noch einmal") from None
                    extra = {"line": line}
                else:
                    try:
                        target = float(body.get("price"))
                    except (TypeError, ValueError):
                        raise ValueError("Kurs fehlt") from None
                if not math.isfinite(target) or target <= 0:
                    raise ValueError("Kurs muss größer als 0 sein")
                now_p = price_of(symbol)
                # Richtung aus dem aktuellen Kurs: darüber → "steigt auf", darunter → "fällt auf"
                d = body.get("dir") if kind == "price" else None
                if d not in ("above", "below"):
                    if now_p is None:
                        raise ValueError("Aktueller Kurs unbekannt – bitte Richtung angeben")
                    d = "above" if target >= now_p else "below"
            else:
                raise ValueError("Unbekannte Alarmart")
            alerts.append({
                "id": new_list_id({a["id"] for a in alerts}), "kind": kind, "symbol": symbol,
                "name": clean_text(body.get("name")) or symbol, "price": target, "dir": d,
                "currency": clean_text(body.get("currency"), 5).upper(),
                "note": clean_text(body.get("note"), 120), "active": True,
                "created": int(time.time()), "triggered": None, "hit": None, **extra,
            })
        elif action in ("remove", "rearm"):
            a = next((x for x in alerts if x["id"] == body.get("id")), None)
            if a is None:
                raise ValueError("Alarm nicht gefunden")
            if action == "remove":
                alerts.remove(a)
            else:
                if a.get("kind") == "line":
                    a["resync"] = True  # Seite der Linie bei der nächsten Prüfung neu bestimmen, ohne auszulösen
                elif a.get("kind") != "move":
                    now_p = price_of(a["symbol"])
                    if now_p is not None:  # Richtung neu bestimmen, sonst löste er sofort wieder aus
                        a["dir"] = "above" if a["price"] >= now_p else "below"
                a.update(active=True, triggered=None, hit=None)
        else:
            raise ValueError("Unbekannte Aktion")
        save_alerts(user, alerts)
        return {"alerts": alerts}


def sync_line_alerts(user, symbol, drawings):
    """Nach dem Speichern der Zeichnungen: Alarme an verschobenen Linien mitziehen. Gelöschte Linien behalten ihren
    Alarm mit den letzten Punkten (er lässt sich unter ☰ → Kursalarme löschen)."""
    by_id = {d["id"]: d for d in drawings if d["type"] in LINE_TYPES}
    with alerts_lock(user):
        alerts = load_alerts(user)
        changed = False
        for a in alerts:
            ln = a.get("line")
            if a.get("kind") != "line" or a["symbol"] != symbol or not ln or ln["drawing"] not in by_id:
                continue
            d = by_id[ln["drawing"]]
            if d["points"] != ln["points"] or d["type"] != ln["type"]:
                ln.update(points=d["points"], type=d["type"])
                a["resync"] = True
                changed = True
        if changed:
            save_alerts(user, alerts)


def fmt_price(v, lang="de"):
    a = abs(v)
    d = 2 if a >= 1 else 4 if a >= 0.01 else 6
    s = f"{v:,.{d}f}"
    return s.translate(str.maketrans(",.", ".,")) if lang == "de" else s


def alert_message(a, price, change, lang="de"):
    de = lang != "en"
    cur = f" {a['currency']}" if a.get("currency") else ""
    up = a["dir"] == "above"
    kind = a.get("kind") or "price"
    fmt_pct = (lambda v: f"{v:+.2f} %".replace(".", ",")) if de else (lambda v: f"{v:+.2f}%")
    if kind == "move":
        lim = f"{a['pct']:g}".replace(".", ",") if de else f"{a['pct']:g}"
        head = (f"🔔 {a['name']} ({a['symbol']}) ist heute um {fmt_pct(change)} {'gestiegen' if up else 'gefallen'} (Alarm ab {lim} %)" if de else
                f"🔔 {a['name']} ({a['symbol']}) is {'up' if up else 'down'} {fmt_pct(change)} today (alert at {lim}%)")
    elif kind == "line":
        trend = a["line"]["type"] == "trend"
        what = ("die Trendlinie" if trend else "den Strahl") if de else ("trend line" if trend else "ray")
        head = (f"🔔 {a['name']} ({a['symbol']}) hat {what} bei {fmt_price(a['price'], lang)}{cur} nach {'oben' if up else 'unten'} durchbrochen" if de else
                f"🔔 {a['name']} ({a['symbol']}) broke {'above' if up else 'below'} the {what} at {fmt_price(a['price'], lang)}{cur}")
    else:
        head = (f"🔔 {a['name']} ({a['symbol']}) ist auf {fmt_price(a['price'], lang)}{cur} {'gestiegen' if up else 'gefallen'}" if de else
                f"🔔 {a['name']} ({a['symbol']}) {'rose to' if up else 'fell to'} {fmt_price(a['price'], lang)}{cur}")
    now = (f"Aktuell {fmt_price(price, lang)}{cur}" if de else f"Now {fmt_price(price, lang)}{cur}")
    if isinstance(change, (int, float)) and math.isfinite(change) and kind != "move":
        now += f" · {'heute' if de else 'today'} {fmt_pct(change)}"
    lines = [head, now]
    if a.get("note"):
        lines.append(("Notiz: " if de else "Note: ") + a["note"])
    if APP_URL:
        lines.append(APP_URL + "#s=" + urllib.parse.quote(a["symbol"], safe=""))
    return "\n".join(lines)


def alert_hit(a, q):
    """Löst der Alarm beim Kurs q aus? Linien-Alarme brauchen a["price"] = aktueller Wert der Linie."""
    if a.get("kind") == "move":
        ch = q.get("changePct")
        if not isinstance(ch, (int, float)) or not math.isfinite(ch):
            return False
        return ch >= a["pct"] if a["dir"] == "above" else ch <= -a["pct"]
    return q["price"] >= a["price"] if a["dir"] == "above" else q["price"] <= a["price"]


def check_alerts(fetch_quotes=quote_list, send=None, axis_of=bar_axis):
    """Eine Prüfrunde über alle Benutzer. Gibt die Zahl ausgelöster Alarme zurück."""
    send = send or tg_notify
    users_dir = os.path.join(DATA, "users")
    names = [n for n in (os.listdir(users_dir) if os.path.isdir(users_dir) else []) if USER_RE.match(n)]
    active = {}
    for n in names:
        try:
            active[n] = [a for a in load_alerts(n) if a.get("active")]
        except CorruptFile:
            pass  # schon geloggt; die Alarme der anderen Benutzer trotzdem prüfen
    symbols = sorted({a["symbol"] for lst in active.values() for a in lst})
    if not symbols:
        return 0
    got = {}
    for i in range(0, len(symbols), 100):
        try:
            for q in fetch_quotes(symbols[i:i + 100]):
                if isinstance(q.get("price"), (int, float)) and math.isfinite(q["price"]):
                    got[q["symbol"]] = q
        except UpstreamError:
            pass
    fired = 0
    for n, lst in active.items():
        hits, updates = [], {}
        for a in lst:
            q = got.get(a["symbol"])
            if not q:
                continue
            if a.get("kind") == "line":
                try:
                    level = line_level(a["line"], axis_of(a["symbol"], a["line"]["tf"]))
                except (UpstreamError, ValueError):
                    continue
                if not math.isfinite(level) or level <= 0:
                    continue
                if a.get("resync"):  # Linie verschoben oder wieder scharf: nur die Seite neu bestimmen, nicht auslösen
                    updates[a["id"]] = {"price": level, "dir": "above" if level >= q["price"] else "below", "resync": None}
                    continue
                if level != a["price"]:
                    updates[a["id"]] = {"price": level}  # aktueller Wert der Linie für App und Nachricht
                a = {**a, "price": level}  # noqa: PLW2901 – Kopie mit aktuellem Linienwert, nur für die Prüfung
            if alert_hit(a, q):
                hits.append((a["id"], q))
        if not hits and not updates:
            continue
        with alerts_lock(n):  # neu laden: der Benutzer kann inzwischen etwas geändert haben
            alerts = load_alerts(n)
            ids = dict(hits)
            done = []
            for a in alerts:
                if not a.get("active"):
                    continue
                for k, v in updates.get(a["id"], {}).items():
                    if v is None:
                        a.pop(k, None)
                    else:
                        a[k] = v
                if a["id"] in ids:
                    q = ids[a["id"]]
                    a.update(active=False, triggered=int(time.time()), hit=q["price"])
                    done.append((a, q))
            save_alerts(n, alerts)
        lang = "en" if load_prefs(n).get("lang") == "en" else "de"
        for a, q in done:
            fired += 1
            try:
                send(n, alert_message(a, q["price"], q.get("changePct"), lang))
            except Exception as e:  # Telegram-Fehler dürfen die Prüfung nicht stoppen
                print(f"Telegram-Nachricht fehlgeschlagen ({e.__class__.__name__})", flush=True)
    return fired


def alert_loop():
    while True:
        time.sleep(ALERT_EVERY)
        try:
            with fresh_only():  # Alarme nie mit abgelaufenen Kursen aus dem Zwischenspeicher prüfen
                check_alerts()
        except Exception as e:
            print(f"Alarm-Prüfung fehlgeschlagen: {e.__class__.__name__}: {e}", flush=True)
