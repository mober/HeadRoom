#!/usr/bin/env python3
"""Watchlist für Aktien, Rohstoffe und Crypto mit Charts.

Nur Python-Standardbibliothek. Kurse und Suche kommen von Yahoo Finance (ohne API-Key),
die Favoriten liegen in data/favorites.json.

    python3 server.py                  → http://localhost:8001
    python3 server.py --port 8080 --no-browser
    python3 server.py --host 0.0.0.0   → im Heimnetz erreichbar
"""

import argparse
import bisect
import collections
import json
import os
import re
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")
# Datenordner: auf dem Server von systemd (StateDirectory) bzw. per WATCHLIST_DATA vorgegeben, lokal ./data
DATA = os.environ.get("WATCHLIST_DATA") or os.environ.get("STATE_DIRECTORY") or os.path.join(ROOT, "data")
FAV_FILE = os.path.join(DATA, "favorites.json")

YAHOO_HOSTS = ("https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com")
USER_AGENT = "Mozilla/5.0"  # Yahoo antwortet mit langen Browser-Kennungen öfter mit 429
TIMEOUT = 15

# Zeitrahmen im Chart → (Kerzen-Intervall bei Yahoo, Zeitraum). Yahoo begrenzt Minutenkerzen
# auf 60 Tage und Stundenkerzen auf 730 Tage.
INTERVALS = {
    "5m": ("5m", "1mo"),
    "15m": ("15m", "60d"),
    "1h": ("60m", "2y"),
    "1d": ("1d", "max"),
    "1wk": ("1wk", "max"),
    "1mo": ("1mo", "max"),
}
CHART_TTL = {"5m": 30, "15m": 60, "1h": 60, "1d": 120, "1wk": 600, "1mo": 600}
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
    def __init__(self):
        self.data = {}
        self.lock = threading.Lock()

    def get(self, key, ttl):
        with self.lock:
            hit = self.data.get(key)
        if hit and time.time() - hit[0] < ttl:
            return hit[1]
        return None

    def stale(self, key):
        with self.lock:
            hit = self.data.get(key)
        return hit[1] if hit else None

    def set(self, key, value):
        with self.lock:
            self.data[key] = (time.time(), value)
            if len(self.data) > 2000:  # grob aufräumen
                for k in sorted(self.data, key=lambda k: self.data[k][0])[:500]:
                    del self.data[k]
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


def yahoo(path, params):
    guard.check()
    query = urllib.parse.urlencode(params)
    last = None
    for host in YAHOO_HOSTS:
        req = urllib.request.Request(f"{host}{path}?{query}", headers={"User-Agent": USER_AGENT})
        guard.hit()
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                data = json.loads(r.read().decode("utf-8"))
            guard.ok()
            return data
        except urllib.error.HTTPError as e:
            if e.code == 429:  # Limit: sofort pausieren, nicht noch den zweiten Host anfragen
                guard.limited()
                raise UpstreamError("Yahoo-Limit erreicht – kurze Pause")
            if e.code == 404:
                try:
                    return json.loads(e.read().decode("utf-8"))
                except Exception:
                    raise UpstreamError("Titel nicht gefunden")
            last = f"Yahoo antwortet mit HTTP {e.code}"
        except Exception as e:  # Netzwerk, Zeitüberschreitung, kaputtes JSON
            last = f"Yahoo nicht erreichbar ({e.__class__.__name__})"
    raise UpstreamError(last or "Yahoo nicht erreichbar")


def cached(key, ttl, fn):
    hit = cache.get(key, ttl)
    if hit is not None:
        return hit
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
    interval, rng = INTERVALS[tf]
    ext = ext and tf in ("5m", "15m", "1h")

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
            "intraday": tf in ("5m", "15m", "1h"),
            "candles": candles,
            "fetched_at": time.time(),
        }

    return cached(("chart", symbol, tf, ext), CHART_TTL[tf], fetch)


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

    return cached(("live", symbol), LIVE_TTL, fetch)


def live_in(symbol, cur):
    d = live(symbol)
    src = d.get("currency") or ""
    if not cur or not src or src == cur:
        return d
    try:
        fx = FxSeries(src, cur, "1h")
    except UpstreamError as e:
        return {**d, "fxError": str(e)}
    now, prev = current_rates(src, cur, d.get("time"), fx)
    out = {**d, "currency": cur, "origCurrency": src}
    for key in ("price", "dayHigh", "dayLow"):
        if out.get(key) is not None:
            out[key] = out[key] * now
    if d.get("changePct") is not None and prev:
        out["changePct"] = ((1 + d["changePct"] / 100) * now / prev - 1) * 100
    return out


# ---------------------------------------------------------------- Währungsumrechnung

# Kurse in Untereinheiten (Pence, Cent, Agorot) → Hauptwährung und Faktor
MINOR_CCY = {"GBp": ("GBP", 0.01), "GBX": ("GBP", 0.01), "ZAc": ("ZAR", 0.01), "ILA": ("ILS", 0.01)}
CCY_RE = re.compile(r"^[A-Z]{3}$")


class FxSeries:
    """Wechselkurs-Verlauf (Schlusskurse) von src nach dst; rate(t) = letzter Kurs bis zum Zeitpunkt t."""

    def __init__(self, src, dst, tf):
        base, self.factor = MINOR_CCY.get(src, (src, 1.0))
        self.identity = base == dst
        if self.identity:
            self.times, self.rates = [], []
            return
        data = chart(f"{base}{dst}=X", tf)
        self.times = [k[0] for k in data["candles"]]
        self.rates = [k[4] for k in data["candles"]]
        self.now = data.get("price") or (self.rates[-1] if self.rates else None)
        if not self.rates or not self.now:
            raise UpstreamError(f"Kein Wechselkurs {base}/{dst}")

    def rate(self, t):
        if self.identity:
            return self.factor
        i = bisect.bisect_right(self.times, t) - 1
        return self.rates[max(i, 0)] * self.factor  # vor Beginn der Kursreihe: erster bekannter Kurs

    def current(self):
        return self.factor if self.identity else self.now * self.factor


def chart_in(symbol, tf, ext, cur):
    """Wie chart(), aber Kurse in die Währung cur umgerechnet – jede Kerze mit dem Wechselkurs ihres Zeitpunkts."""
    data = chart(symbol, tf, ext)
    src = data.get("currency") or ""
    if not cur or not src or src == cur:
        return data
    try:
        fx = FxSeries(src, cur, tf)
    except UpstreamError as e:
        return {**data, "fxError": str(e)}
    # Aktueller Kurs und Tagesänderung immer mit Stunden-Wechselkursen (wie in der Liste); die letzte Kerze bekommt
    # denselben Kurs, damit Liste, Kopf, Legende und Chart in jedem Zeitrahmen übereinstimmen
    now, prev = current_rates(src, cur, data.get("time"), fx)
    rates = [fx.rate(k[0]) for k in data["candles"]]
    if rates:
        rates[-1] = now
    candles = [[k[0], k[1] * r, k[2] * r, k[3] * r, k[4] * r, *k[5:]] for k, r in zip(data["candles"], rates)]
    out = {**data, "candles": candles, "fx": rates, "currency": cur, "origCurrency": src, "fxNow": now}
    for key in ("price", "dayHigh", "dayLow", "high52", "low52"):
        if out.get(key) is not None:
            out[key] = out[key] * now
    if data.get("changePct") is not None and prev:  # Tagesänderung inkl. Wechselkursänderung
        out["changePct"] = ((1 + data["changePct"] / 100) * now / prev - 1) * 100
    return out


def current_rates(src, cur, t, fallback):
    """Wechselkurs zum Zeitpunkt t und 24 h davor, aus Stundenkursen (Rückfall: übergebene Reihe)."""
    try:
        fx = FxSeries(src, cur, "1h")
    except UpstreamError:
        fx = fallback
    if not t:
        return fx.current(), None
    return fx.rate(t), fx.rate(t - 86400)


def convert_quote(q, cur):
    src = q.get("currency") or ""
    if not cur or not src or src == cur:
        return q
    fx = FxSeries(src, cur, "1d")
    now, prev = current_rates(src, cur, q.get("rate_t") or q.get("time"), fx)
    spark = [c * fx.rate(t) for c, t in zip(q["spark"], q["spark_t"])]
    if spark:
        spark[-1] = q["spark"][-1] * now
    out = {**q, "currency": cur, "origCurrency": src,
           "price": q["price"] * now if q.get("price") is not None else None, "spark": spark}
    if q.get("changePct") is not None and prev:
        out["changePct"] = ((1 + q["changePct"] / 100) * now / prev - 1) * 100
    return out


pool = ThreadPoolExecutor(max_workers=8)


def is_future(symbol):
    return symbol.endswith("=F")


def quotes(symbols, cur=""):
    """Kurse der Favoritenliste: Sammelabfragen à 20 Titel (1 Anfrage statt 20).

    Futures einzeln und nur alle 2 Min.: Yahoo rechnet deren Tagesänderung gegen den Abrechnungskurs, die
    Sammelabfrage nur gegen den letzten Handelskurs – sonst wiche die Liste vom Kopf der Detailseite ab.
    """
    batch_syms = [s for s in symbols if not is_future(s)]
    got = {}
    for i in range(0, len(batch_syms), 20):
        try:
            got.update(spark(batch_syms[i:i + 20]))
        except UpstreamError:
            pass  # Rückfall unten: Einzelabfragen bzw. letzte bekannte Werte

    def one(s):
        try:
            q = got.get(s) or quote(s, ttl=120 if is_future(s) else 60)
        except UpstreamError as e:
            return {"symbol": s, "error": str(e)}
        if not cur:
            return q
        try:
            if not q.get("currency"):
                q = {**q, "currency": currency_of(s)}
            return convert_quote(q, cur)
        except UpstreamError:
            return q  # ohne Wechselkurs lieber in Originalwährung als gar nicht

    return {"quotes": list(pool.map(one, symbols)), "fetched_at": time.time()}


# ---------------------------------------------------------------- Favoriten

fav_lock = threading.Lock()

# Standardliste, die einmalig beim ersten Start eingetragen wird (Flag "seeded" in favorites.json).
# Danach gehört die Liste dir: Löschst du alles, erscheinen wieder die Vorschläge statt der Standardliste.
# Crypto: die 7 größten nach Marktkapitalisierung (CoinGecko, Nov. 2026) ohne Stablecoins (USDT, USDC)
# und ohne tokenisierte Kredite (Figure Heloc).
DEFAULT_FAVS = [
    # (Symbol, Name, Typ, Klasse, Untergruppe)
    ("^GSPC", "S&P 500", "INDEX", "Indizes", "USA"),
    ("^NDX", "Nasdaq 100", "INDEX", "Indizes", "USA"),
    ("^DJI", "Dow Jones", "INDEX", "Indizes", "USA"),
    ("^RUT", "Russell 2000", "INDEX", "Indizes", "USA"),
    ("^GDAXI", "DAX", "INDEX", "Indizes", "Europa"),
    ("^STOXX50E", "Euro Stoxx 50", "INDEX", "Indizes", "Europa"),
    ("^FTSE", "FTSE 100", "INDEX", "Indizes", "Europa"),
    ("^FCHI", "CAC 40", "INDEX", "Indizes", "Europa"),
    ("^N225", "Nikkei 225", "INDEX", "Indizes", "Asien"),
    ("^HSI", "Hang Seng", "INDEX", "Indizes", "Asien"),
    ("000001.SS", "Shanghai Composite", "INDEX", "Indizes", "Asien"),
    ("^BSESN", "Sensex (Indien)", "INDEX", "Indizes", "Asien"),
    ("AAPL", "Apple", "EQUITY", "Aktien", "Technologie"),
    ("MSFT", "Microsoft", "EQUITY", "Aktien", "Technologie"),
    ("NVDA", "Nvidia", "EQUITY", "Aktien", "Technologie"),
    ("GOOGL", "Alphabet (Google)", "EQUITY", "Aktien", "Kommunikation"),
    ("META", "Meta Platforms", "EQUITY", "Aktien", "Kommunikation"),
    ("AMZN", "Amazon", "EQUITY", "Aktien", "Zyklischer Konsum"),
    ("TSLA", "Tesla", "EQUITY", "Aktien", "Zyklischer Konsum"),
    ("GC=F", "Gold", "FUTURE", "Rohstoffe", "Edelmetalle"),
    ("SI=F", "Silber", "FUTURE", "Rohstoffe", "Edelmetalle"),
    ("CL=F", "Rohöl WTI", "FUTURE", "Rohstoffe", "Energie"),
    ("BZ=F", "Rohöl Brent", "FUTURE", "Rohstoffe", "Energie"),
    ("BTC-USD", "Bitcoin", "CRYPTOCURRENCY", "Crypto", ""),
    ("ETH-USD", "Ethereum", "CRYPTOCURRENCY", "Crypto", ""),
    ("BNB-USD", "BNB", "CRYPTOCURRENCY", "Crypto", ""),
    ("XRP-USD", "XRP", "CRYPTOCURRENCY", "Crypto", ""),
    ("SOL-USD", "Solana", "CRYPTOCURRENCY", "Crypto", ""),
    ("TRX-USD", "TRON", "CRYPTOCURRENCY", "Crypto", ""),
    ("HYPE32196-USD", "Hyperliquid", "CRYPTOCURRENCY", "Crypto", ""),
]


def default_items():
    now = int(time.time())
    return [{"symbol": s, "name": n, "type": t, "exchange": "", "cls": c, "sub": sub, "added": now}
            for s, n, t, c, sub in DEFAULT_FAVS]


def load_favs():
    try:
        with open(FAV_FILE, encoding="utf-8") as f:
            data = json.load(f)
        if not (isinstance(data, dict) and isinstance(data.get("items"), list)):
            data = {"items": []}
    except FileNotFoundError:
        data = {"items": []}
    if not data.get("seeded"):
        have = {it["symbol"] for it in data["items"]}
        data["items"] = [it for it in default_items() if it["symbol"] not in have] + data["items"]
        data["seeded"] = True
        save_favs(data)
    return data


def save_favs(data):
    os.makedirs(DATA, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=DATA, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, FAV_FILE)


def clean_text(v, limit=80):
    return re.sub(r"\s+", " ", str(v or "")).strip()[:limit]


def favorites_action(body):
    action = body.get("action")
    symbol = clean_text(body.get("symbol"), 30)
    with fav_lock:
        data = load_favs()
        items = data["items"]
        idx = next((i for i, it in enumerate(items) if it["symbol"] == symbol), None)
        if action == "add":
            if not symbol:
                raise ValueError("Symbol fehlt")
            if idx is None:
                qt = clean_text(body.get("type"), 20).upper()
                cls, sub = classify(symbol, qt, None)
                items.append({
                    "symbol": symbol,
                    "name": clean_text(body.get("name")) or symbol,
                    "type": qt,
                    "exchange": clean_text(body.get("exchange"), 40),
                    "cls": clean_text(body.get("cls"), 40) or cls,
                    "sub": clean_text(body.get("sub"), 40) if "sub" in body else sub,
                    "added": int(time.time()),
                })
        elif action == "remove":
            if idx is not None:
                items.pop(idx)
        elif action == "regroup":
            if idx is None:
                raise ValueError("Titel nicht in der Liste")
            items[idx]["cls"] = clean_text(body.get("cls"), 40) or items[idx]["cls"]
            items[idx]["sub"] = clean_text(body.get("sub"), 40)
        elif action == "move":
            # Innerhalb derselben Gruppe vor/hinter den Nachbarn schieben
            if idx is None:
                raise ValueError("Titel nicht in der Liste")
            step = -1 if body.get("dir") == "up" else 1
            it = items[idx]
            same = [i for i, x in enumerate(items) if x["cls"] == it["cls"] and x.get("sub", "") == it.get("sub", "")]
            pos = same.index(idx)
            if 0 <= pos + step < len(same):
                j = same[pos + step]
                items[idx], items[j] = items[j], items[idx]
        elif action == "reorder":
            # Drag & Drop: vor/hinter einen anderen Titel setzen und dessen Gruppe übernehmen
            target = clean_text(body.get("target"), 30)
            if idx is None or target == symbol:
                raise ValueError("Titel nicht in der Liste")
            item = items.pop(idx)
            t = next((i for i, it in enumerate(items) if it["symbol"] == target), None)
            if t is None:
                items.insert(idx, item)
                raise ValueError("Ziel nicht in der Liste")
            item["cls"], item["sub"] = items[t]["cls"], items[t].get("sub", "")
            items.insert(t + (1 if body.get("pos") == "after" else 0), item)
        else:
            raise ValueError("Unbekannte Aktion")
        save_favs(data)
        return favorites_payload(data)


def favorites_payload(data=None):
    data = data or load_favs()
    return {"items": data["items"], "classOrder": CLASS_ORDER}


# ---------------------------------------------------------------- Zeichnungen

DRAW_FILE = os.path.join(DATA, "drawings.json")
DRAW_TYPES = {"trend": 2, "ray": 2, "hline": 1, "vline": 1, "rect": 2, "fib": 2, "measure": 2, "text": 1}
DRAW_MAX = 300           # Zeichnungen je Titel
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
draw_lock = threading.Lock()


def load_drawings():
    try:
        with open(DRAW_FILE, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except FileNotFoundError:
        return {}


def clean_drawing(d):
    """Eine Zeichnung prüfen; Punkte sind echte Unix-Zeit (t) und Kurs (p)."""
    if not isinstance(d, dict) or d.get("type") not in DRAW_TYPES:
        raise ValueError("Ungültige Zeichnung")
    pts = d.get("points")
    if not isinstance(pts, list) or len(pts) != DRAW_TYPES[d["type"]]:
        raise ValueError("Ungültige Punkte")
    points = []
    for p in pts:
        t, pr = float(p["t"]), float(p["p"])
        if not (-5e9 < t < 5e9) or pr != pr or abs(pr) > 1e15:
            raise ValueError("Ungültiger Punkt")
        points.append({"t": round(t, 1), "p": pr})
    out = {"id": clean_text(d.get("id"), 40) or str(time.time()), "type": d["type"], "points": points,
           "color": d.get("color") if COLOR_RE.match(str(d.get("color", ""))) else "#2962ff"}
    if d["type"] == "text":
        out["text"] = str(d.get("text") or "")[:300]
    return out


def save_drawings(symbol, drawings):
    if not isinstance(drawings, list) or len(drawings) > DRAW_MAX:
        raise ValueError("Zu viele Zeichnungen")
    clean = [clean_drawing(d) for d in drawings]
    with draw_lock:
        data = load_drawings()
        if clean:
            data[symbol] = clean
        else:
            data.pop(symbol, None)
        os.makedirs(DATA, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=DATA, suffix=".tmp")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False)
        os.replace(tmp, DRAW_FILE)
    return {"symbol": symbol, "drawings": clean}


# ---------------------------------------------------------------- Export / Import

def export_all():
    return {"app": "watchlist", "version": 1, "exported": int(time.time()),
            "favorites": load_favs()["items"], "drawings": load_drawings()}


def import_all(body):
    """Ersetzt Favoriten und Zeichnungen durch den Inhalt einer Exportdatei (vorher alles prüfen, dann schreiben)."""
    favs = body.get("favorites")
    draws = body.get("drawings") or {}
    if not isinstance(favs, list) or not isinstance(draws, dict):
        raise ValueError("Keine gültige Exportdatei")
    items, seen = [], set()
    for it in favs[:1000]:
        sym = clean_text((it or {}).get("symbol"), 30)
        if not SYMBOL_RE.match(sym) or sym in seen:
            continue
        seen.add(sym)
        items.append({"symbol": sym, "name": clean_text(it.get("name")) or sym, "type": clean_text(it.get("type"), 20).upper(),
                      "exchange": clean_text(it.get("exchange"), 40), "cls": clean_text(it.get("cls"), 40) or "Sonstige",
                      "sub": clean_text(it.get("sub"), 40), "added": int(it.get("added") or time.time())})
    clean_draws = {}
    for sym, lst in list(draws.items())[:2000]:
        if SYMBOL_RE.match(str(sym)) and isinstance(lst, list) and lst:
            clean_draws[sym] = [clean_drawing(d) for d in lst[:DRAW_MAX]]
    with fav_lock:
        save_favs({"items": items, "seeded": True})
    with draw_lock:
        os.makedirs(DATA, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=DATA, suffix=".tmp")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(clean_draws, f, ensure_ascii=False)
        os.replace(tmp, DRAW_FILE)
    return {"favorites": len(items), "drawings": sum(len(v) for v in clean_draws.values())}


# ---------------------------------------------------------------- HTTP

MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
        ".ico": "image/x-icon", ".json": "application/json"}

SYMBOL_RE = re.compile(r"^[A-Za-z0-9.\-=^&]{1,30}$")


class Handler(BaseHTTPRequestHandler):
    server_version = "Watchlist/1.0"

    def log_message(self, fmt, *args):
        if args and str(args[1]) not in ("200", "304"):
            super().log_message(fmt, *args)

    def send_json(self, obj, status=200):
        if isinstance(obj, dict) and self.path.startswith("/api/"):
            st = guard.status()
            if st["cooldownUntil"]:
                obj = {**obj, "cooldownUntil": st["cooldownUntil"]}  # Browser zeigt dann einen Hinweis
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(url.query)
        arg = lambda k, d="": (qs.get(k) or [d])[0]
        try:
            if url.path == "/api/search":
                q = clean_text(arg("q"), 60)
                return self.send_json(search(q) if q else {"query": "", "results": []})
            if url.path == "/api/chart":
                sym, tf = arg("symbol"), arg("interval", "1d")
                if not SYMBOL_RE.match(sym) or tf not in INTERVALS:
                    return self.send_json({"error": "Ungültiges Symbol oder Intervall"}, 400)
                cur = arg("cur").upper()
                return self.send_json(chart_in(sym, tf, arg("ext") == "1", cur if CCY_RE.match(cur) else ""))
            if url.path == "/api/quotes":
                syms = [s for s in arg("symbols").split(",") if SYMBOL_RE.match(s)][:100]
                cur = arg("cur").upper()
                return self.send_json(quotes(syms, cur if CCY_RE.match(cur) else ""))
            if url.path == "/api/favorites":
                return self.send_json(favorites_payload())
            if url.path == "/api/status":
                return self.send_json(guard.status())
            if url.path == "/api/live":
                sym, cur = arg("symbol"), arg("cur").upper()
                if not SYMBOL_RE.match(sym):
                    return self.send_json({"error": "Ungültiges Symbol"}, 400)
                return self.send_json(live_in(sym, cur if CCY_RE.match(cur) else ""))
            if url.path == "/api/export":
                return self.send_json(export_all())
            if url.path == "/api/drawings":
                sym = arg("symbol")
                if not SYMBOL_RE.match(sym):
                    return self.send_json({"error": "Ungültiges Symbol"}, 400)
                return self.send_json({"symbol": sym, "drawings": load_drawings().get(sym, [])})
        except UpstreamError as e:
            return self.send_json({"error": str(e)}, 502)
        return self.serve_static(url.path)

    def do_POST(self):
        # Favoriten und Zeichnungen liegen seit 29.11.2026 im Browser jedes Besuchers. Der Server speichert nichts
        # mehr; favorites.json ist nur noch die Vorlage für den ersten Besuch (GET /api/favorites) und lässt sich
        # von außen nicht überschreiben. Die Aktionen unten bleiben für den Fall, dass das wieder gebraucht wird
        # (dann ALLOW_SERVER_WRITES=1 setzen).
        if os.environ.get("ALLOW_SERVER_WRITES") != "1":
            return self.send_json({"error": "Speichern auf dem Server ist abgeschaltet"}, 405)
        url = urllib.parse.urlparse(self.path)
        if url.path not in ("/api/favorites", "/api/drawings", "/api/import"):
            return self.send_json({"error": "Nicht gefunden"}, 404)
        # Nur JSON annehmen, damit fremde Webseiten per Formular nichts ändern können
        if not self.headers.get("Content-Type", "").startswith("application/json"):
            return self.send_json({"error": "Nur application/json"}, 415)
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length > (20_000_000 if url.path == "/api/import" else 500_000):
                return self.send_json({"error": "Anfrage zu groß"}, 413)
            body = json.loads(self.rfile.read(length) or b"{}")
            if url.path == "/api/import":
                return self.send_json(import_all(body))
            if url.path == "/api/drawings":
                sym = str(body.get("symbol", ""))
                if not SYMBOL_RE.match(sym):
                    raise ValueError("Ungültiges Symbol")
                return self.send_json(save_drawings(sym, body.get("drawings")))
            return self.send_json(favorites_action(body))
        except (ValueError, KeyError, TypeError) as e:
            return self.send_json({"error": str(e)}, 400)

    def serve_static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        full = os.path.realpath(os.path.join(WEB, path.lstrip("/")))
        if not full.startswith(WEB + os.sep) or not os.path.isfile(full):
            return self.send_json({"error": "Nicht gefunden"}, 404)
        with open(full, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(os.path.splitext(full)[1], "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)


def main():
    ap = argparse.ArgumentParser(description="Watchlist für Aktien, Rohstoffe und Crypto")
    ap.add_argument("--port", type=int, default=8001)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    url = f"http://localhost:{args.port}"
    print(f"Watchlist läuft auf {url}  (Beenden mit Strg+C)")
    if not args.no_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
