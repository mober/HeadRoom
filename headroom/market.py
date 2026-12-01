"""Kursdaten von Yahoo Finance: Suche, Kerzen, Kurse, Handelszeiten, Einordnung in Gruppen,
Cache und Schutz vor dem Anfrage-Limit (HTTP 429)."""

import bisect
import collections
import contextlib
import json
import sqlite3
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

YAHOO_HOSTS = ("https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com")
USER_AGENT = "Mozilla/5.0"  # Yahoo antwortet mit langen Browser-Kennungen öfter mit 429
TIMEOUT = 15
SLOW_YAHOO = 1.0     # Sekunden: langsamere Yahoo-Antworten landen im Log (journalctl -u watchlist)
SLOW_REQUEST = 1.5   # Sekunden: ebenso langsame /api/-Anfragen insgesamt

# Zeitrahmen im Chart → (Kerzen-Intervall bei Yahoo, Zeitraum). Yahoo begrenzt Minutenkerzen
# auf 60 Tage und Stundenkerzen auf 730 Tage.
INTERVALS = {
    "5m": ("5m", "1mo"),
    "15m": ("15m", "60d"),
    "1h": ("60m", "2y"),
    "4h": ("60m", "2y"),  # Yahoo kennt kein 4h: aus Stundenkerzen zusammengesetzt (aggregate_hours)
    "1d": ("1d", "max"),
    "1wk": ("1wk", "max"),
    "1mo": ("1mo", "max"),
}
CHART_TTL = {"5m": 30, "15m": 60, "1h": 60, "4h": 60, "1d": 120, "1wk": 600, "1mo": 600}
INTRADAY = ("5m", "15m", "1h", "4h")
LIVE_TTL = 4  # Sekunden; der Browser fragt alle 5 s nach dem Kurs des geöffneten Titels

# Gruppen der Favoritenliste: Assetklasse → Untergruppe (bei Aktien der Sektor).
CLASS_ORDER = ["Indizes", "Aktien", "ETFs & Fonds", "Rohstoffe", "Crypto", "Devisen", "Anleihen", "Futures", "Sonstige"]

SECTOR_DE = {
    "Technology": "Technologie",
    "Healthcare": "Gesundheit",
    "Financial Services": "Finanzen",
    "Consumer Cyclical": "Zyklischer Konsum",
    "Consumer Defensive": "Basiskonsum",
    "Communication Services": "Kommunikation",
    "Industrials": "Industrie",
    "Energy": "Energie",
    "Basic Materials": "Grundstoffe",
    "Real Estate": "Immobilien",
    "Utilities": "Versorger",
}

# Futures nach Wurzelsymbol (vor "=F"): Rohstoffe in Untergruppen, dazu Index-, Crypto- und Zinsfutures.
FUTURE_GROUPS = {
    ("Rohstoffe", "Edelmetalle"): "GC MGC SI SIL PL PA",
    ("Rohstoffe", "Energie"): "CL QM MCL BZ NG QG RB HO",
    ("Rohstoffe", "Industriemetalle"): "HG MHG ALI",
    ("Rohstoffe", "Agrar"): "ZC ZW KE ZS ZM ZL ZO ZR KC SB CC CT OJ LBS LE HE GF DC",
    ("Indizes", ""): "ES MES NQ MNQ YM MYM RTY M2K NKD",
    ("Crypto", ""): "BTC MBT ETH MET BFF",
    ("Anleihen", ""): "ZB UB ZN TN ZF ZT",
}
FUTURE_ROOT = {root: grp for grp, roots in FUTURE_GROUPS.items() for root in roots.split()}

# Region bekannter Indizes (für die Untergruppe in der Favoritenliste)
INDEX_REGIONS = {
    "USA": "^GSPC ^SPX ^NDX ^IXIC ^DJI ^RUT ^VIX ^DJT ^SOX ^NYA",
    "Europa": "^GDAXI ^MDAXI ^SDAXI ^TECDAX ^STOXX50E ^STOXX ^FTSE ^FTMC ^FCHI ^AEX ^IBEX ^SSMI ^ATX ^BFX "
              "FTSEMIB.MI ^OMX ^OMXC25 ^OSEAX ^PSI20 WIG20.WA",
    "Asien": "^N225 ^HSI ^HSCE 000001.SS 000300.SS 399001.SZ ^BSESN ^NSEI ^KS11 ^TWII ^STI ^JKSE ^KLSE ^SET.BK",
    "Amerika (sonst.)": "^GSPTSE ^BVSP ^MXX ^MERV",
    "Ozeanien": "^AXJO ^AORD ^NZ50",
}
INDEX_REGION = {sym: reg for reg, syms in INDEX_REGIONS.items() for sym in syms.split()}

TYPE_DE = {
    "EQUITY": "Aktie",
    "ETF": "ETF",
    "MUTUALFUND": "Fonds",
    "INDEX": "Index",
    "FUTURE": "Future",
    "CRYPTOCURRENCY": "Crypto",
    "CURRENCY": "Devisen",
}


def classify(symbol, quote_type, sector=None):
    """Assetklasse und Untergruppe für einen Titel."""
    qt = (quote_type or "").upper()
    if qt == "EQUITY":
        return "Aktien", SECTOR_DE.get(sector or "", sector or "Ohne Sektor")
    if qt in ("ETF", "MUTUALFUND"):
        return "ETFs & Fonds", ""
    if qt == "INDEX":
        return "Indizes", INDEX_REGION.get(symbol.upper(), "")
    if qt == "CRYPTOCURRENCY":
        return "Crypto", ""
    if qt == "CURRENCY":
        return "Devisen", ""
    if qt == "FUTURE":
        root = symbol.split("=")[0].upper()
        return FUTURE_ROOT.get(root, ("Futures", ""))  # z. B. Einzelaktien-Futures, unbekannte Kontrakte
    return "Sonstige", ""


# ---------------------------------------------------------------- Yahoo-Abfragen

class TTLCache:
    """Zwischenspeicher für Yahoo-Antworten: im Arbeitsspeicher und – nach open_db() – zusätzlich in SQLite, damit
    nach einem Neustart (Deploy) sofort der letzte Stand da ist statt erst nach den Yahoo-Abfragen."""

    def __init__(self):
        self.data = {}
        self.lock = threading.Lock()
        self.db = None

    def open_db(self, path, keep_days=7):
        db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)  # autocommit
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=NORMAL")
        db.execute("CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, t REAL NOT NULL, value TEXT NOT NULL)")
        db.execute("DELETE FROM cache WHERE t < ?", (time.time() - keep_days * 86400,))
        self.db, self.keep_days, self.writes = db, keep_days, 0

    @staticmethod
    def dbkey(key):
        try:
            return json.dumps(key, separators=(",", ":"))
        except (TypeError, ValueError):
            return None

    def entry(self, key):
        """(Zeitpunkt, Wert) oder None – erst Arbeitsspeicher, dann SQLite."""
        with self.lock:
            hit = self.data.get(key)
            if hit or not self.db:
                return hit
            k = self.dbkey(key)
            row = k and self.db.execute("SELECT t, value FROM cache WHERE key = ?", (k,)).fetchone()
            if not row:
                return None
            try:
                hit = (row[0], json.loads(row[1]))
            except ValueError:
                return None
            self.data[key] = hit
            return hit

    def get(self, key, ttl):
        hit = self.entry(key)
        if hit and time.time() - hit[0] < ttl:
            return hit[1]
        return None

    def stale(self, key):
        hit = self.entry(key)
        return hit[1] if hit else None

    def set(self, key, value):
        now = time.time()
        with self.lock:
            self.data[key] = (now, value)
            if len(self.data) > 2000:  # grob aufräumen
                for k in sorted(self.data, key=lambda k: self.data[k][0])[:500]:
                    del self.data[k]
            k = self.db and self.dbkey(key)
            if k:
                try:
                    self.db.execute("INSERT OR REPLACE INTO cache (key, t, value) VALUES (?, ?, ?)",
                                    (k, now, json.dumps(value, separators=(",", ":"))))
                    self.writes += 1
                    if self.writes % 1000 == 0:
                        self.db.execute("DELETE FROM cache WHERE t < ?", (now - self.keep_days * 86400,))
                except (TypeError, ValueError, sqlite3.Error) as e:
                    print(f"Cache-DB: {key[0]} nicht gespeichert ({e.__class__.__name__}: {e})", flush=True)
        return value


cache = TTLCache()


class UpstreamError(Exception):
    pass


class RateGuard:
    """Zählt Anfragen an Yahoo und pausiert nach einem 429 (Limit) alle Anfragen.

    Pause erst 60 s, bei erneutem 429 direkt danach doppelt so lang (höchstens 15 Min.); ein Erfolg setzt zurück.
    Während der Pause liefern die Caches ihre letzten Werte (cached() mit stale-Rückfall).
    """

    def __init__(self):
        self.lock = threading.Lock()
        self.until = 0.0
        self.backoff = 60
        self.sent = collections.deque()

    def check(self):
        if time.time() < self.until:
            raise UpstreamError(f"Yahoo-Limit erreicht – Pause bis {time.strftime('%H:%M:%S', time.localtime(self.until))}")

    def hit(self):
        with self.lock:
            now = time.time()
            self.sent.append(now)
            while self.sent and self.sent[0] < now - 3600:
                self.sent.popleft()

    def limited(self):
        with self.lock:
            self.until = time.time() + self.backoff
            self.backoff = min(self.backoff * 2, 900)
            print(f"Yahoo meldet 429 – Pause {int(self.until - time.time())} s", flush=True)

    def ok(self):
        if time.time() >= self.until:
            self.backoff = 60

    def status(self):
        with self.lock:
            now = time.time()
            while self.sent and self.sent[0] < now - 3600:
                self.sent.popleft()
            return {"requestsLastHour": len(self.sent), "cooldownUntil": self.until if self.until > now else None}


guard = RateGuard()
CURRENCIES = {}  # Symbol → Währung, gelernt aus allen Abfragen (die Sammelabfrage liefert keine Währung)


def slow_log(host, path, t0, result, always=False):
    """Langsame oder gescheiterte Yahoo-Anfragen protokollieren. Nur Host und Pfad-Art, keine Suchbegriffe."""
    took = time.time() - t0
    if always or took > SLOW_YAHOO:
        kind = "/".join(path.split("/")[:4])  # z. B. /v8/finance/chart – ohne Symbol
        print(f"Yahoo {'langsam' if result == 'ok' else 'Fehler'}: {host.split('//')[1]} {kind} {took:.1f} s ({result})", flush=True)


def yahoo(path, params):
    guard.check()
    query = urllib.parse.urlencode(params)
    last = None
    for host in YAHOO_HOSTS:
        req = urllib.request.Request(f"{host}{path}?{query}", headers={"User-Agent": USER_AGENT})
        guard.hit()
        t0 = time.time()
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                data = json.loads(r.read().decode("utf-8"))
            slow_log(host, path, t0, "ok")
            guard.ok()
            return data
        except urllib.error.HTTPError as e:
            slow_log(host, path, t0, f"HTTP {e.code}")
            if e.code == 429:  # Limit: sofort pausieren, nicht noch den zweiten Host anfragen
                guard.limited()
                raise UpstreamError("Yahoo-Limit erreicht – kurze Pause") from None
            if e.code == 404:
                try:
                    return json.loads(e.read().decode("utf-8"))
                except Exception:
                    raise UpstreamError("Titel nicht gefunden") from None
            last = f"Yahoo antwortet mit HTTP {e.code}"
        except Exception as e:  # Netzwerk, Zeitüberschreitung, kaputtes JSON
            slow_log(host, path, t0, e.__class__.__name__, always=True)
            last = f"Yahoo nicht erreichbar ({e.__class__.__name__})"
    raise UpstreamError(last or "Yahoo nicht erreichbar")


# Stale-while-revalidate: Ist ein Eintrag abgelaufen, gibt es sofort den alten Wert und Yahoo wird im Hintergrund
# gefragt – der Browser fragt kurz darauf noch einmal nach (app.js). Nur im laufenden Server (main), nicht in Tests,
# und nie für Abfragen, die frische Werte brauchen (Preisalarme: fresh_only()).
SWR = False
refresh_pool = None  # ThreadPoolExecutor, von enable_swr() angelegt
refreshing = set()
refreshing_lock = threading.Lock()
_tl = threading.local()


def enable_swr(workers=4):
    global SWR, refresh_pool
    from concurrent.futures import ThreadPoolExecutor
    refresh_pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="refresh")
    SWR = True


@contextlib.contextmanager
def fresh_only(on=True):
    """Innerhalb dieses Blocks liefert cached() keine abgelaufenen Werte (außer Yahoo ist nicht erreichbar)."""
    old = getattr(_tl, "fresh", False)
    _tl.fresh = on
    try:
        yield
    finally:
        _tl.fresh = old


def wants_fresh():
    return getattr(_tl, "fresh", False)


def refresh_later(key, fn):
    with refreshing_lock:
        if key in refreshing:
            return
        refreshing.add(key)

    def run():
        try:
            cache.set(key, fn())
        except Exception:  # Yahoo-Fehler: der alte Wert bleibt, nächster Versuch bei der nächsten Anfrage
            pass
        finally:
            with refreshing_lock:
                refreshing.discard(key)

    refresh_pool.submit(run)


def cached(key, ttl, fn, swr=True):
    hit = cache.entry(key)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    if hit and swr and SWR and not wants_fresh():
        refresh_later(key, fn)
        return hit[1]
    try:
        return cache.set(key, fn())
    except UpstreamError:
        old = cache.stale(key)
        if old is not None:
            return old
        raise


def search(q):
    def fetch():
        raw = yahoo("/v1/finance/search", {
            "q": q, "quotesCount": 20, "newsCount": 0, "listsCount": 0,
            "enableFuzzyQuery": "false", "lang": "de-DE", "region": "DE",
        })
        out = []
        for it in raw.get("quotes", []):
            qt = it.get("quoteType")
            sym = it.get("symbol")
            if not sym or qt not in TYPE_DE:
                continue
            cls, sub = classify(sym, qt, it.get("sector"))
            out.append({
                "symbol": sym,
                "name": (it.get("longname") or it.get("shortname") or sym).strip(),
                "type": qt,
                "typeLabel": TYPE_DE[qt],
                "exchange": it.get("exchDisp") or it.get("exchange") or "",
                "sector": SECTOR_DE.get(it.get("sector") or "", it.get("sector") or ""),
                "industry": it.get("industryDisp") or it.get("industry") or "",
                "cls": cls,
                "sub": sub,
            })
        return {"query": q, "results": out}

    return cached(("search", q.lower()), 600, fetch)


def chart(symbol, tf, ext=False):
    """Kerzen; ext=True nimmt bei Intraday den vor- und nachbörslichen Handel mit."""
    ext = ext and tf in INTRADAY
    if tf == "4h":
        return cached(("chart", symbol, tf, ext), CHART_TTL[tf], lambda: aggregate_hours(chart(symbol, "1h", ext), 4))
    interval, rng = INTERVALS[tf]

    def fetch():
        params = {"interval": interval, "includePrePost": "true" if ext else "false", "events": "div,splits"}
        if rng == "max":  # range=max liefert bei Tageskerzen nur Monatswerte, daher über Zeitstempel
            params.update(period1=0, period2=int(time.time()))
        else:
            params["range"] = rng
        raw = yahoo(f"/v8/finance/chart/{urllib.parse.quote(symbol, safe='')}", params)
        res = (raw.get("chart") or {}).get("result")
        if not res:
            err = ((raw.get("chart") or {}).get("error") or {}).get("description")
            raise UpstreamError(err or "Keine Kursdaten")
        res = res[0]
        meta = res.get("meta", {})
        ts = res.get("timestamp") or []
        q = ((res.get("indicators") or {}).get("quote") or [{}])[0]
        candles = []
        last_t = None
        for i, t in enumerate(ts):
            o, h, l, c = (q.get(k, [None] * len(ts))[i] for k in ("open", "high", "low", "close"))
            if c is None:
                continue
            o = c if o is None else o
            h = max(o, c) if h is None else h
            l = min(o, c) if l is None else l
            if last_t is not None and t <= last_t:  # Yahoo hängt manchmal eine doppelte letzte Kerze an
                candles[-1] = [last_t, o, h, l, c, (q.get("volume") or [0] * len(ts))[i] or 0]
                continue
            candles.append([t, o, h, l, c, (q.get("volume") or [0] * len(ts))[i] or 0])
            last_t = t
        if ext:
            mark_extended(candles, meta)
        divs = ((res.get("events") or {}).get("dividends")) or {}
        dividends = sorted([d["date"], d["amount"]] for d in divs.values()
                           if isinstance(d, dict) and isinstance(d.get("date"), int) and isinstance(d.get("amount"), (int, float)))
        if meta.get("currency"):
            CURRENCIES[symbol] = meta["currency"]
        return {
            "symbol": meta.get("symbol", symbol),
            "name": meta.get("longName") or meta.get("shortName") or symbol,
            "currency": meta.get("currency") or "",
            "exchange": meta.get("fullExchangeName") or meta.get("exchangeName") or "",
            "type": meta.get("instrumentType") or "",
            "gmtoffset": meta.get("gmtoffset") or 0,
            "ext": ext,
            "state": market_state(meta),
            "price": meta.get("regularMarketPrice"),
            "time": meta.get("regularMarketTime"),
            "dayHigh": meta.get("regularMarketDayHigh"),
            "dayLow": meta.get("regularMarketDayLow"),
            "high52": meta.get("fiftyTwoWeekHigh"),
            "low52": meta.get("fiftyTwoWeekLow"),
            "volume": meta.get("regularMarketVolume"),
            "changePct": meta.get("regularMarketChangePercent"),
            "interval": tf,
            "intraday": tf in INTRADAY,
            "candles": candles,
            "dividends": dividends,  # [Zeit, Betrag je Aktie in der Kurswährung]
            "fetched_at": time.time(),
        }

    return cached(("chart", symbol, tf, ext), CHART_TTL[tf], fetch)


FUNDAMENTALS_TTL = 6 * 3600


def fundamentals(symbol):
    """Marktkapitalisierung und KGV (TTM) aus Yahoos Kennzahlen-Zeitreihen (ohne Crumb nutzbar, aber inoffiziell).

    Yahoo führt die Werte nicht für jeden Börsenplatz (z. B. fehlen sie bei .DE); dann bleibt das Ergebnis leer.
    """
    def fetch():
        now = int(time.time())
        raw = yahoo(f"/ws/fundamentals-timeseries/v1/finance/timeseries/{urllib.parse.quote(symbol, safe='')}",
                    {"type": "trailingMarketCap,trailingPeRatio", "period1": now - 40 * 86400, "period2": now})
        out = {}
        for series in ((raw.get("timeseries") or {}).get("result")) or []:
            kind = ((series.get("meta") or {}).get("type") or [None])[0]
            values = [v for v in series.get(kind) or [] if isinstance(v, dict) and isinstance((v.get("reportedValue") or {}).get("raw"), (int, float))]
            if not values:
                continue
            last = max(values, key=lambda v: v.get("asOfDate") or "")
            if kind == "trailingMarketCap":
                out.update(marketCap=last["reportedValue"]["raw"], marketCapCurrency=last.get("currencyCode") or "", asOf=last.get("asOfDate"))
            elif kind == "trailingPeRatio":
                out["pe"] = last["reportedValue"]["raw"]
        return out

    return cached(("fundamentals", symbol), FUNDAMENTALS_TTL, fetch)


def aggregate_hours(data, hours):
    """Fasst Stundenkerzen zu Kerzen über `hours` Stunden zusammen.

    Die Blöcke beginnen mit der ersten Kerze jedes Börsentags (Ortszeit laut gmtoffset): Crypto also 00, 04, 08 … UTC,
    US-Aktien 9:30 und 13:30 – wie bei TradingView. Eine Kerze gilt als außerbörslich (7. Feld = 1), wenn keine
    ihrer Stundenkerzen in die reguläre Handelszeit fällt.
    """
    step, gmt = hours * 3600, data.get("gmtoffset") or 0
    out, day, anchor = [], None, 0
    for k in data["candles"]:
        t = k[0]
        if (t + gmt) // 86400 != day:
            day, anchor = (t + gmt) // 86400, t
        start = anchor + (t - anchor) // step * step
        regular = len(k) < 7 or not k[6]
        if out and out[-1][0] == start:
            c = out[-1]
            c[2], c[3], c[4], c[5] = max(c[2], k[2]), min(c[3], k[3]), k[4], c[5] + k[5]
            if regular and len(c) > 6:
                del c[6:]
        else:
            out.append([start, *k[1:6]] + ([] if regular else [1]))
    return {**data, "interval": f"{hours}h", "candles": out, "fetched_at": time.time()}


def mark_extended(candles, meta):
    """Hängt an jede Kerze außerhalb der regulären Handelszeit eine 1 an (7. Feld).

    Yahoo liefert die Handelszeit je Tag (tradingPeriods.regular), dadurch stimmen auch Feiertage
    und verkürzte Tage. 24/7-Märkte (Crypto) haben keine Zeiten außerhalb.
    """
    periods = ((meta.get("tradingPeriods") or {}).get("regular")) if isinstance(meta.get("tradingPeriods"), dict) else None
    spans = sorted((p["start"], p["end"]) for day in (periods or []) for p in (day if isinstance(day, list) else [day])
                   if p.get("start") and p.get("end"))
    if not spans or any(e - s >= 86000 for s, e in spans):
        return
    starts = [s for s, _ in spans]
    for k in candles:
        i = bisect.bisect_right(starts, k[0]) - 1
        if i < 0 or k[0] >= spans[i][1]:
            k.append(1)


def quote(symbol, ttl=60):
    """Kurs, Tagesänderung und 1-Monats-Verlauf (für die Sparkline) eines Titels – Einzelabfrage."""

    def fetch():
        raw = yahoo(f"/v8/finance/chart/{urllib.parse.quote(symbol, safe='')}", {
            "interval": "1d", "range": "1mo", "includePrePost": "false",
        })
        res = (raw.get("chart") or {}).get("result")
        if not res:
            raise UpstreamError("Keine Kursdaten")
        res = res[0]
        meta = res.get("meta", {})
        raw_closes = ((res.get("indicators") or {}).get("quote") or [{}])[0].get("close", [])
        pairs = [(t, c) for t, c in zip(res.get("timestamp") or [], raw_closes) if c is not None]
        closes = [c for _, c in pairs]
        if meta.get("currency"):
            CURRENCIES[symbol] = meta["currency"]
        price = meta.get("regularMarketPrice")
        pct = meta.get("regularMarketChangePercent")
        if pct is None and price is not None and len(closes) >= 2 and closes[-2]:
            pct = (price / closes[-2] - 1) * 100
        return {
            "symbol": symbol,
            "price": price,
            "changePct": pct,
            "currency": meta.get("currency") or "",
            "time": meta.get("regularMarketTime"),
            "spark": [round(c, 6) for c in closes],
            "spark_t": [t for t, _ in pairs],
        }

    return cached(("quote", symbol), ttl, fetch)


def spark(symbols):
    """Kurs, Tagesänderung und 1-Monats-Verlauf für bis zu 20 Titel in einer Anfrage (Yahoo-Grenze)."""

    def fetch():
        raw = yahoo("/v8/finance/spark", {"symbols": ",".join(symbols), "range": "1mo", "interval": "1d"})
        if "spark" in raw:  # Fehlerform {"spark": {"error": …}}
            raise UpstreamError(((raw["spark"] or {}).get("error") or {}).get("description") or "Sammelabfrage fehlgeschlagen")
        out = {}
        for sym, v in raw.items():
            if not isinstance(v, dict):
                continue
            pairs = [(t, c) for t, c in zip(v.get("timestamp") or [], v.get("close") or []) if c is not None]
            if not pairs:
                continue
            closes = [c for _, c in pairs]
            price = v.get("fulldayPrice") or closes[-1]
            out[sym] = {
                "symbol": sym, "price": price,
                "changePct": (price / closes[-2] - 1) * 100 if len(closes) >= 2 and closes[-2] else None,
                "currency": CURRENCIES.get(sym, ""), "time": pairs[-1][0], "rate_t": time.time(),
                "spark": [round(c, 6) for c in closes], "spark_t": [t for t, _ in pairs],
            }
        return out

    return cached(("spark", tuple(symbols)), 60, fetch)


def currency_of(symbol):
    """Währung eines Titels; unbekannt → einmalig per Einzelabfrage lernen."""
    return CURRENCIES.get(symbol) or quote(symbol).get("currency") or ""


def market_state(meta, now=None):
    """open / pre / post / closed aus den Handelszeiten des aktuellen Tages; 24/7-Märkte sind immer offen."""
    now = now or time.time()
    # Yahoo gibt bei Futures (und Crypto) nur einen ganzen Kalendertag als Handelszeit an. Deshalb zählt zusätzlich
    # das Alter des letzten Kurses: über 30 Min. ohne neuen Kurs (Yahoo verzögert bis 15 Min.) → geschlossen.
    last = meta.get("regularMarketTime") or 0
    stale = now - last > 1800
    tp = meta.get("currentTradingPeriod") or {}
    for key, name in (("regular", "open"), ("pre", "pre"), ("post", "post")):
        p = tp.get(key) or {}
        if p.get("start") and p.get("end") and p["start"] <= now < p["end"]:
            return "closed" if name == "open" and stale else name
    return "closed"


def crypto_change(meta):
    """Crypto: Änderung seit dem Tagesschluss (00:00 UTC) wie in der Liste und bei TradingView,
    nicht Yahoos 24-h-Wert – sonst zeigten Liste und Kopf unterschiedliche Prozente."""
    price, prev = meta.get("regularMarketPrice"), meta.get("previousClose") or meta.get("chartPreviousClose")
    return (price / prev - 1) * 100 if price and prev else meta.get("regularMarketChangePercent")


def live(symbol):
    """Aktueller Kurs des geöffneten Titels (Minutenkerzen des Tages, nur die Kopfdaten), kurz gecacht."""

    def fetch():
        raw = yahoo(f"/v8/finance/chart/{urllib.parse.quote(symbol, safe='')}", {
            "interval": "1m", "range": "1d", "includePrePost": "false",
        })
        res = (raw.get("chart") or {}).get("result")
        if not res:
            raise UpstreamError("Keine Kursdaten")
        meta = res[0].get("meta", {})
        if meta.get("currency"):
            CURRENCIES[symbol] = meta["currency"]
        return {
            "symbol": symbol,
            "price": meta.get("regularMarketPrice"),
            "time": meta.get("regularMarketTime"),
            "changePct": crypto_change(meta) if meta.get("instrumentType") == "CRYPTOCURRENCY" else meta.get("regularMarketChangePercent"),
            "dayHigh": meta.get("regularMarketDayHigh"),
            "dayLow": meta.get("regularMarketDayLow"),
            "volume": meta.get("regularMarketVolume"),
            "currency": meta.get("currency") or "",
            "state": market_state(meta),
            "fetched_at": time.time(),
        }

    return cached(("live", symbol), LIVE_TTL, fetch, swr=False)  # Live-Kurs alle 5 s: immer frisch
