"""Depot-Übersicht: Gesamtwert, Aufteilung und Wertverlauf aller Positionen, immer in Euro.

Grundlage sind die Positionen (Stückzahl, Einstand) und dieselben Tageskerzen wie im Chart (chart_in, jede Kerze
zum Wechselkurs ihres Tages). Der Verlauf rechnet mit den heutigen Stückzahlen – Käufe und Verkäufe kennt die App
nicht. Die Performance über 7 Tage, 1 Monat usw. ist also die Wertentwicklung des heutigen Depots.
"""

import calendar
import time
from datetime import date, datetime, timedelta, timezone

from .assets import CLASS_ORDER, classify
from .fx import chart_in, pool, quotes
from .userdata import load_favs, load_positions
from .yahoo import UpstreamError

CUR = "EUR"
HISTORY_DAYS = 5 * 366 + 7  # Verlauf: 5 Jahre (plus ein paar Tage, damit „5 J“ einen Startwert hat)
DAY_SHIFT = 6 * 3600  # Tageskerzen beginnen je nach Börse zwischen 22 Uhr (Vortag, Sydney) und 15:30 Uhr UTC


def day_of(t):
    return datetime.fromtimestamp(t + DAY_SHIFT, timezone.utc).strftime("%Y-%m-%d")


def period_starts(today):
    """Vergleichstage der Änderung je Position (wie die Performance-Kacheln): Schluss vor 7 Tagen bzw. 1 Monat."""
    d = date.fromisoformat(today)
    y, m = (d.year, d.month - 1) if d.month > 1 else (d.year - 1, 12)
    month = date(y, m, min(d.day, calendar.monthrange(y, m)[1]))
    return {"1W": (d - timedelta(days=7)).isoformat(), "1M": month.isoformat()}


def period_change(closes, start, px, qty):
    """Änderung seit dem letzten Schlusskurs bis einschließlich start: {pct, abs}; None, wenn der Titel jünger ist."""
    days = [d for d in closes if d <= start]
    if not days:
        return None
    base = closes[max(days)]
    return {"pct": (px / base - 1) * 100 if base else None, "abs": qty * (px - base)}


def item_info(user):
    """symbol → {name, cls, sub} aus den Watchlisten (deine eigene Einordnung, auch umgruppierte Titel)."""
    out = {}
    try:
        lists = load_favs(user)["lists"]
    except Exception:  # noqa: BLE001 – ohne Listen ordnet classify() ein
        return out
    for lst in lists:
        for it in lst.get("items") or []:
            out.setdefault(it.get("symbol"), it)
    return out


def position_row(sym, p, data, info, q=None):
    """Eine Position in Euro: Wert, Einstand, Gewinn/Verlust, Tagesänderung und die Schlusskurse je Tag.

    Kurs und Tagesänderung kommen aus der Kursliste (q, wie in der Watchlist – bei Crypto seit 00:00 UTC), die
    Tageskerzen (data) liefern den Verlauf; ohne Listenkurs gilt der Kurs der Kerzen."""
    candles = data.get("candles") or []
    orig = data.get("origCurrency") or data.get("currency") or ""
    if data.get("currency") != CUR and orig != CUR:
        raise UpstreamError(data.get("fxError") or f"Kein Wechselkurs {orig}/{CUR}")
    if q and not q.get("error") and q.get("currency") == CUR and q.get("price") is not None:
        px, chg, fx_now = q["price"], q.get("changePct"), q.get("fx") if q.get("origCurrency") else 1.0
    else:
        px, chg, fx_now = data.get("price"), data.get("changePct"), data.get("fxNow")
        if px is None and candles:
            px = candles[-1][4]
    if px is None:
        raise UpstreamError("Kein Kurs")
    fx_now = fx_now or data.get("fxNow") or 1.0  # Handelswährung → Euro heute (inkl. Pence/Cent)
    # Einstand in Euro: so gespeichert oder in Handelswährung zum heutigen Kurs umgerechnet (wie positions.js)
    cost = p["price"] if p.get("currency") == CUR else p["price"] * fx_now
    qty = p["qty"]
    cls, sub = (info.get("cls"), info.get("sub")) if info.get("cls") else classify(sym, data.get("type"))
    value = qty * px
    closes = {day_of(k[0]): k[4] for k in candles if k[0] >= time.time() - HISTORY_DAYS * 86400}
    starts = period_starts(day_of(time.time()))
    return {
        "symbol": sym, "name": info.get("name") or data.get("name") or sym, "type": info.get("type") or data.get("type") or "",
        "cls": cls or "Sonstige", "sub": sub or "", "currency": orig,
        "qty": qty, "price": px, "cost": cost, "value": value, "costValue": qty * cost,
        "entry": p["price"], "entryCurrency": p.get("currency") or orig,  # Einstand je Stück, wie eingetragen
        "pnl": value - qty * cost, "pnlPct": (px / cost - 1) * 100 if cost else None,
        "changePct": chg, "dayChange": value - value / (1 + chg / 100) if chg is not None else None,
        "perf": {k: period_change(closes, d, px, qty) for k, d in starts.items()},  # 7 Tage, 1 Monat
        "first": day_of(candles[0][0]) if candles else None,  # erster Kurs überhaupt (jünger als das Fenster?)
    }, closes


def history(rows, closes):
    """Depotwert je Tag mit den heutigen Stückzahlen. Tage ohne Kurs (Wochenende, Feiertag) übernehmen den letzten
    Schlusskurs; vor dem ersten Kurs eines Titels zählt sein erster Kurs (Rendite 0 bis dahin, siehe fullFrom)."""
    days = sorted({d for c in closes.values() for d in c})
    if not days:
        return []
    last = {}
    for r in rows:
        c = closes[r["symbol"]]
        last[r["symbol"]] = c[min(c)] if c else r["price"]
    out = []
    for d in days:
        total = 0.0
        for r in rows:
            v = closes[r["symbol"]].get(d)
            if v is not None:
                last[r["symbol"]] = v
            total += r["qty"] * last[r["symbol"]]
        out.append([d, total])
    return out


def portfolio(user):
    positions = load_positions(user)
    info = item_info(user)
    syms = sorted(positions)
    live = {q.get("symbol"): q for q in quotes(syms, CUR)["quotes"]} if syms else {}

    def one(sym):
        try:
            return position_row(sym, positions[sym], chart_in(sym, "1d", False, CUR), info.get(sym) or {}, live.get(sym))
        except (UpstreamError, KeyError, TypeError, ValueError, ZeroDivisionError) as e:
            return {"symbol": sym, "name": (info.get(sym) or {}).get("name") or sym, "error": str(e)}, None

    rows, closes, missing = [], {}, []
    for row, c in pool.map(one, syms):
        if c is None:
            missing.append(row)
        else:
            rows.append(row)
            closes[row["symbol"]] = c
    total = sum(r["value"] for r in rows)
    cost = sum(r["costValue"] for r in rows)
    day = [r for r in rows if r["dayChange"] is not None]
    day_change = sum(r["dayChange"] for r in day)
    day_base = sum(r["value"] for r in day) - day_change
    for r in rows:
        r["weight"] = r["value"] / total * 100 if total else 0
    rows.sort(key=lambda r: -r["value"])
    series = history(rows, closes)
    if series:
        series[-1][1] = total  # letzter Punkt = heutiger Wert (gleiche Kurse wie Liste und Kopf)
    firsts = [r["first"] for r in rows if r["first"]]
    return {
        "currency": CUR, "total": total, "cost": cost, "pnl": total - cost,
        "pnlPct": (total / cost - 1) * 100 if cost else None,
        "dayChange": day_change if day else None, "dayChangePct": day_change / day_base * 100 if day and day_base else None,
        "positions": rows, "missing": missing, "classOrder": CLASS_ORDER,
        "history": series, "fullFrom": max(firsts) if firsts else None,  # ab hier haben alle Titel echte Kurse
        "fetched_at": time.time(),
    }
