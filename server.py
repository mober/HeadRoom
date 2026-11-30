#!/usr/bin/env python3
"""Headroom – Watchlist für Aktien, Rohstoffe und Crypto mit Charts.

Nur Python-Standardbibliothek. Kurse und Suche kommen von Yahoo Finance (ohne API-Key),
die Favoriten liegen in data/favorites.json.

    python3 server.py                  → http://localhost:8001
    python3 server.py --port 8080 --no-browser
    python3 server.py --host 0.0.0.0   → im Heimnetz erreichbar
"""

import argparse
import bisect
import collections
import hashlib
import hmac
import http.cookies
import json
import math
import os
import re
import secrets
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
SLOW_YAHOO = 1.0     # Sekunden: langsamere Yahoo-Antworten landen im Log (journalctl -u watchlist)
SLOW_REQUEST = 1.5   # Sekunden: ebenso langsame /api/-Anfragen insgesamt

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
                raise UpstreamError("Yahoo-Limit erreicht – kurze Pause")
            if e.code == 404:
                try:
                    return json.loads(e.read().decode("utf-8"))
                except Exception:
                    raise UpstreamError("Titel nicht gefunden")
            last = f"Yahoo antwortet mit HTTP {e.code}"
        except Exception as e:  # Netzwerk, Zeitüberschreitung, kaputtes JSON
            slow_log(host, path, t0, e.__class__.__name__, always=True)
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
    out = {**q, "currency": cur, "origCurrency": src, "fx": now,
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

fav_lock = threading.RLock()  # RLock: favorites_action → load_favs → template_items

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


# ---------------------------------------------------------------- Dateien

class CorruptFile(Exception):
    """Eine Datendatei ist kein gültiges JSON. Bewusst kein ValueError, damit sie nicht als 400 durchrutscht."""


def read_json(path, default, reset=False):
    """Fehlende Datei → default. Kaputte Datei → CorruptFile; die Datei bleibt unangetastet, damit sie niemand
    mit dem Standardwert überschreibt (früher: still default → beim nächsten Speichern waren die Daten weg).
    reset=True nur für entbehrliche Daten (Sessions): kaputte Datei als <name>.corrupt-<zeit> beiseitelegen, default."""
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default
    except ValueError as e:  # auch UnicodeDecodeError
        if reset:
            aside = f"{path}.corrupt-{int(time.time())}"
            os.replace(path, aside)
            print(f"Beschädigte Datei {path} beiseitegelegt als {aside} ({e})", flush=True)
            return default
        print(f"Beschädigte Datei {path}: {e} – bitte prüfen oder aus der Sicherung holen", flush=True)
        raise CorruptFile(f"Datei beschädigt: {os.path.basename(path)}") from None


def write_json(path, data):
    """Atomar schreiben (Temp-Datei, fsync, umbenennen), damit auch nach Absturz/Stromausfall nie eine halbe
    oder leere Datei entsteht."""
    folder = os.path.dirname(path)
    os.makedirs(folder, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=folder, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise


def clean_text(v, limit=80):
    return re.sub(r"\s+", " ", str(v or "")).strip()[:limit]


def template_items():
    """Startliste für neue Benutzer: data/favorites.json (beim ersten Mal aus DEFAULT_FAVS angelegt)."""
    with fav_lock:
        data = read_json(FAV_FILE, {"items": []})
        if not isinstance(data, dict) or not isinstance(data.get("items"), list):
            data = {"items": []}
        if not data.get("seeded"):
            have = {it["symbol"] for it in data["items"]}
            data["items"] = [it for it in default_items() if it["symbol"] not in have] + data["items"]
            data["seeded"] = True
            write_json(FAV_FILE, data)
        return [dict(it) for it in data["items"]]


# ---------------------------------------------------------------- Benutzer & Sessions
# users.json: Benutzer mit PBKDF2-Hash (nie das Passwort selbst), Rolle admin/user.
# sessions.json: SHA-256 des Session-Tokens (das Token selbst steht nur im Cookie des Browsers).

USERS_FILE = os.path.join(DATA, "users.json")
SESSIONS_FILE = os.path.join(DATA, "sessions.json")
USER_RE = re.compile(r"^[a-z0-9._-]{2,32}$")
PBKDF2_ITER = 200_000
SESSION_DAYS = 90
MIN_PW = 6
COOKIE = "wl_session"
auth_lock = threading.Lock()


def hash_pw(pw, salt=None, iterations=PBKDF2_ITER):
    salt = salt or secrets.token_hex(16)
    return salt, hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), bytes.fromhex(salt), iterations).hex()


def load_users():
    """Benutzerliste; fehlt sie, wird der Start-Admin admin:admin angelegt (muss Passwort ändern)."""
    users = read_json(USERS_FILE, None)
    if users is not None and not (isinstance(users, dict) and isinstance(users.get("users"), dict)):
        # Nie admin:admin über eine vorhandene (falsch aufgebaute) Benutzerliste legen
        raise CorruptFile(f"Datei beschädigt: {os.path.basename(USERS_FILE)}")
    if users is None:
        salt, h = hash_pw("admin")
        users = {"users": {"admin": {"salt": salt, "hash": h, "iter": PBKDF2_ITER, "role": "admin",
                                     "created": int(time.time()), "mustChange": True}}}
        write_json(USERS_FILE, users)
        print("Benutzer admin:admin angelegt – Passwort bitte im Menü ändern", flush=True)
    return users


def verify_pw(u, pw):
    _, h = hash_pw(pw, u["salt"], u.get("iter", PBKDF2_ITER))
    return hmac.compare_digest(h, u["hash"])


def check_new_pw(pw):
    if not isinstance(pw, str) or len(pw) < MIN_PW:
        raise ValueError(f"Passwort zu kurz (mindestens {MIN_PW} Zeichen)")
    if len(pw) > 200:
        raise ValueError("Passwort zu lang")


def token_key(token):
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def new_session(user):
    token = secrets.token_urlsafe(32)
    with auth_lock:
        sessions = read_json(SESSIONS_FILE, {}, reset=True)
        now = time.time()
        sessions = {k: v for k, v in sessions.items() if v.get("exp", 0) > now}  # abgelaufene aufräumen
        sessions[token_key(token)] = {"user": user, "exp": now + SESSION_DAYS * 86400, "created": int(now)}
        write_json(SESSIONS_FILE, sessions)
    return token


def session_user(token):
    if not token:
        return None
    with auth_lock:
        s = read_json(SESSIONS_FILE, {}, reset=True).get(token_key(token))
        if not s or s.get("exp", 0) < time.time():
            return None
        return s["user"] if s["user"] in load_users()["users"] else None


def end_sessions(token=None, user=None, keep=None):
    """Eine Session (token) oder alle eines Benutzers beenden (außer keep)."""
    with auth_lock:
        sessions = read_json(SESSIONS_FILE, {}, reset=True)
        keep_key = token_key(keep) if keep else None
        if token:
            sessions.pop(token_key(token), None)
        if user:
            sessions = {k: v for k, v in sessions.items() if v.get("user") != user or k == keep_key}
        write_json(SESSIONS_FILE, sessions)


class LoginThrottle:
    """Höchstens 5 Fehlversuche je IP in 10 Minuten, danach warten (gegen Durchprobieren von Passwörtern)."""

    def __init__(self, limit=5, window=600):
        self.limit, self.window = limit, window
        self.fails = collections.defaultdict(collections.deque)
        self.lock = threading.Lock()

    def wait(self, ip):
        with self.lock:
            q, now = self.fails[ip], time.time()
            while q and q[0] < now - self.window:
                q.popleft()
            return int(q[0] + self.window - now) + 1 if len(q) >= self.limit else 0

    def fail(self, ip):
        with self.lock:
            self.fails[ip].append(time.time())

    def ok(self, ip):
        with self.lock:
            self.fails.pop(ip, None)


throttle = LoginThrottle()


def login(username, password, ip):
    wait = throttle.wait(ip)
    if wait:
        raise PermissionError(f"Zu viele Fehlversuche – bitte in {max(1, wait // 60)} Min. erneut versuchen")
    name = clean_text(username, 40).lower()
    u = load_users()["users"].get(name)
    # Unbekannter Name: trotzdem einen Hash rechnen, sonst verriete die kürzere Antwortzeit, welche Namen es gibt
    if not verify_pw(u or {"salt": "00" * 16, "hash": "", "iter": PBKDF2_ITER}, str(password or "")) or not u:
        throttle.fail(ip)
        raise PermissionError("Benutzername oder Passwort falsch")
    throttle.ok(ip)
    return name, new_session(name)


def me_payload(user):
    u = load_users()["users"][user]
    return {"user": user, "role": u.get("role", "user"), "mustChange": bool(u.get("mustChange"))}


def change_password(user, old, new, keep_token):
    with auth_lock:
        users = load_users()
        u = users["users"][user]
        if not verify_pw(u, str(old or "")):
            raise PermissionError("Bisheriges Passwort falsch")
        check_new_pw(new)
        u["salt"], u["hash"] = hash_pw(new)
        u["iter"], u["mustChange"] = PBKDF2_ITER, False
        write_json(USERS_FILE, users)
    end_sessions(user=user, keep=keep_token)  # andere Geräte abmelden
    return me_payload(user)


def users_list():
    return {"users": [{"username": n, "role": u.get("role", "user"), "created": u.get("created"),
                       "mustChange": bool(u.get("mustChange"))} for n, u in sorted(load_users()["users"].items())]}


def users_action(body, admin):
    """Benutzerverwaltung für Admins: add, reset (Passwort), role, delete."""
    action = body.get("action")
    name = clean_text(body.get("username"), 40).lower()
    with auth_lock:
        users = load_users()
        all_users = users["users"]
        if action == "add":
            if not USER_RE.match(name):
                raise ValueError("Benutzername: 2–32 Zeichen, nur a–z, 0–9, Punkt, Strich, Unterstrich")
            if name in all_users:
                raise ValueError("Benutzer gibt es schon")
            check_new_pw(body.get("password"))
            salt, h = hash_pw(body["password"])
            all_users[name] = {"salt": salt, "hash": h, "iter": PBKDF2_ITER, "role": "admin" if body.get("role") == "admin" else "user",
                               "created": int(time.time()), "mustChange": True}
        elif name not in all_users:
            raise ValueError("Benutzer nicht gefunden")
        elif action == "reset":
            check_new_pw(body.get("password"))
            u = all_users[name]
            u["salt"], u["hash"] = hash_pw(body["password"])
            u["iter"], u["mustChange"] = PBKDF2_ITER, True
        elif action == "role":
            if name == admin:
                raise ValueError("Die eigene Rolle kann man nicht ändern")
            all_users[name]["role"] = "admin" if body.get("role") == "admin" else "user"
        elif action == "delete":
            if name == admin:
                raise ValueError("Den eigenen Benutzer kann man nicht löschen")
            del all_users[name]
        else:
            raise ValueError("Unbekannte Aktion")
        write_json(USERS_FILE, users)
    if action in ("reset", "delete"):
        end_sessions(user=name)
    if action == "delete":
        import shutil
        shutil.rmtree(user_dir(name), ignore_errors=True)
    return users_list()


# ---------------------------------------------------------------- Daten je Benutzer
# data/users/<name>/favorites.json, drawings.json, prefs.json

def user_dir(user):
    return os.path.join(DATA, "users", user)


# favorites.json: {"lists": [{"id", "name", "items": [...]}, ...]} – beliebig viele Listen, die Reihenfolge ist die
# Anzeige-Reihenfolge. Ein Titel darf in mehreren Listen stehen (je mit eigener Gruppe). Zeichnungen gelten je Titel
# für alle Listen. Bis Nov. 2026 gab es nur eine Liste ({"items": [...]}) – sie wird beim ersten Laden zur Liste
# "Watchlist" (Sicherung der alten Datei: favorites.v1.json).
LIST_MAX = 50            # Listen je Benutzer
LIST_ITEMS_MAX = 1000    # Titel je Liste
LIST_ID_RE = re.compile(r"^[0-9a-f]{8}$")
DEFAULT_LIST_NAME = "Watchlist"


def new_list_id(taken=()):
    while True:
        lid = secrets.token_hex(4)
        if lid not in taken:
            return lid


def load_favs(user):
    path = os.path.join(user_dir(user), "favorites.json")
    with fav_lock:
        data = read_json(path, None)
        if isinstance(data, dict) and isinstance(data.get("lists"), list) and data["lists"]:
            return data
        if isinstance(data, dict) and isinstance(data.get("items"), list):
            write_json(os.path.join(user_dir(user), "favorites.v1.json"), data)  # altes Format aufheben
            items = data["items"]
        else:
            items = template_items()  # erster Besuch: Startliste übernehmen
        data = {"lists": [{"id": new_list_id(), "name": DEFAULT_LIST_NAME, "items": items}]}
        write_json(path, data)
        return data


def save_favs(user, data):
    write_json(os.path.join(user_dir(user), "favorites.json"), data)


def favorites_payload(data):
    return {"lists": data["lists"], "classOrder": CLASS_ORDER}


def list_name(v, lists, skip=None):
    name = clean_text(v, 40)
    if not name:
        raise ValueError("Name der Liste fehlt")
    if any(l["name"].lower() == name.lower() and l is not skip for l in lists):
        raise ValueError(f"Eine Liste „{name}“ gibt es schon")
    return name


def find_list(lists, lid):
    lst = next((l for l in lists if l["id"] == lid), None)
    if lst is None:
        raise ValueError("Liste nicht gefunden")
    return lst


def new_item(body, symbol):
    qt = clean_text(body.get("type"), 20).upper()
    cls, sub = classify(symbol, qt, None)
    return {
        "symbol": symbol,
        "name": clean_text(body.get("name")) or symbol,
        "type": qt,
        "exchange": clean_text(body.get("exchange"), 40),
        "cls": clean_text(body.get("cls"), 40) or cls,
        "sub": clean_text(body.get("sub"), 40) if "sub" in body else sub,
        "added": int(time.time()),
    }


def favorites_action(body, user):
    action = body.get("action")
    symbol = clean_text(body.get("symbol"), 30)
    with fav_lock:
        data = load_favs(user)
        lists = data["lists"]
        extra = {}

        # --- Listen selbst
        if action == "createList":
            if len(lists) >= LIST_MAX:
                raise ValueError(f"Höchstens {LIST_MAX} Listen")
            lst = {"id": new_list_id({l["id"] for l in lists}), "name": list_name(body.get("name"), lists), "items": []}
            lists.append(lst)
            extra["created"] = lst["id"]
        elif action == "renameList":
            lst = find_list(lists, body.get("list"))
            lst["name"] = list_name(body.get("name"), lists, skip=lst)
        elif action == "deleteList":
            lst = find_list(lists, body.get("list"))
            if len(lists) == 1:
                raise ValueError("Die letzte Liste kann man nicht löschen")
            lists.remove(lst)
        elif action == "moveList":
            lst = find_list(lists, body.get("list"))
            i = lists.index(lst)
            j = i + (-1 if body.get("dir") == "up" else 1)
            if 0 <= j < len(lists):
                lists[i], lists[j] = lists[j], lists[i]

        # --- Titel in einer Liste
        else:
            lst = find_list(lists, body.get("list"))
            items = lst["items"]
            idx = next((i for i, it in enumerate(items) if it["symbol"] == symbol), None)
            if action == "add":
                if not symbol:
                    raise ValueError("Symbol fehlt")
                if idx is None:
                    if len(items) >= LIST_ITEMS_MAX:
                        raise ValueError(f"Höchstens {LIST_ITEMS_MAX} Titel je Liste")
                    items.append(new_item(body, symbol))
            elif action == "remove":
                if idx is not None:
                    items.pop(idx)
            elif action in ("copyTo", "moveTo"):
                # In eine andere Liste übernehmen (Gruppe bleibt); steht der Titel dort schon, nur ggf. hier entfernen
                if idx is None:
                    raise ValueError("Titel nicht in der Liste")
                dest = find_list(lists, body.get("to"))
                if dest is lst:
                    raise ValueError("Das ist dieselbe Liste")
                if not any(it["symbol"] == symbol for it in dest["items"]):
                    if len(dest["items"]) >= LIST_ITEMS_MAX:
                        raise ValueError(f"Höchstens {LIST_ITEMS_MAX} Titel je Liste")
                    dest["items"].append({**items[idx], "added": int(time.time())})
                if action == "moveTo":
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
            elif action == "reset":
                lst["items"] = template_items()  # diese Liste durch die Startliste ersetzen
            else:
                raise ValueError("Unbekannte Aktion")
        save_favs(user, data)
        return {**favorites_payload(data), **extra}


DRAW_TYPES = {"trend": 2, "ray": 2, "hline": 1, "vline": 1, "rect": 2, "fib": 2, "measure": 2, "text": 1}
DRAW_MAX = 300           # Zeichnungen je Titel
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
draw_lock = threading.Lock()


def load_drawings(user):
    data = read_json(os.path.join(user_dir(user), "drawings.json"), {})
    return data if isinstance(data, dict) else {}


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


def save_drawings(user, symbol, drawings):
    if not isinstance(drawings, list) or len(drawings) > DRAW_MAX:
        raise ValueError("Zu viele Zeichnungen")
    clean = [clean_drawing(d) for d in drawings]
    with draw_lock:
        data = load_drawings(user)
        if clean:
            data[symbol] = clean
        else:
            data.pop(symbol, None)
        write_json(os.path.join(user_dir(user), "drawings.json"), data)
    sync_line_alerts(user, symbol, clean)
    return {"symbol": symbol, "drawings": clean}


# Einstellungen (Sprache, Design, Währung, Chart-Standard …) als Schlüssel → Text, so wie im localStorage des Browsers
PREF_KEY_RE = re.compile(r"^[A-Za-z]{1,30}$")
prefs_lock = threading.Lock()


def load_prefs(user):
    data = read_json(os.path.join(user_dir(user), "prefs.json"), {})
    return data if isinstance(data, dict) else {}


def clean_prefs(prefs):
    if not isinstance(prefs, dict) or len(prefs) > 50:
        raise ValueError("Ungültige Einstellungen")
    out = {}
    for k, v in prefs.items():
        if PREF_KEY_RE.match(str(k)) and isinstance(v, str) and len(v) <= 20000:
            out[k] = v
    return out


def save_prefs(user, prefs):
    clean = clean_prefs(prefs)
    with prefs_lock:
        write_json(os.path.join(user_dir(user), "prefs.json"), clean)
    return {"prefs": clean}


# ---------------------------------------------------------------- Positionen (Einstandskurs und Stückzahl je Titel)
# positions.json je Benutzer: {symbol: {qty, price, currency, updated}}. Kurs in Originalwährung des Titels
# (wie Zeichnungen und Alarme); Gewinn/Verlust rechnet die App, ohne Währungseffekt.

POS_MAX = 500
pos_lock = threading.Lock()


def load_positions(user):
    data = read_json(os.path.join(user_dir(user), "positions.json"), {})
    return data if isinstance(data, dict) else {}


def clean_position(v):
    try:
        qty, pr = float(v.get("qty")), float(v.get("price"))
    except (AttributeError, TypeError, ValueError):
        raise ValueError("Stückzahl und Einstandskurs angeben")
    if not (math.isfinite(qty) and math.isfinite(pr)) or qty <= 0 or pr <= 0 or qty > 1e12 or pr > 1e12:
        raise ValueError("Stückzahl und Einstandskurs müssen größer als 0 sein")
    upd = v.get("updated")
    return {"qty": qty, "price": pr, "currency": clean_text(v.get("currency"), 5).upper(),
            "updated": int(upd) if isinstance(upd, (int, float)) and upd > 0 else int(time.time())}


def positions_action(body, user):
    """{"symbol", "qty", "price", "currency"} speichert, {"symbol", "remove": true} entfernt die Position."""
    sym = clean_text(body.get("symbol"), 30)
    if not SYMBOL_RE.match(sym):
        raise ValueError("Ungültiges Symbol")
    with pos_lock:
        data = load_positions(user)
        if body.get("remove"):
            data.pop(sym, None)
        else:
            if sym not in data and len(data) >= POS_MAX:
                raise ValueError(f"Höchstens {POS_MAX} Positionen")
            data[sym] = clean_position({**body, "updated": None})
        write_json(os.path.join(user_dir(user), "positions.json"), data)
    return {"positions": data}


# ---------------------------------------------------------------- Export / Import (je Benutzer)

def export_all(user):
    # "app" bleibt "watchlist" (Format der Sicherung, nicht der Name der App); ab Version 4 mit mehreren Listen
    return {"app": "watchlist", "version": 4, "exported": int(time.time()), "user": user,
            "lists": load_favs(user)["lists"], "drawings": load_drawings(user), "prefs": load_prefs(user),
            "positions": load_positions(user)}


def clean_items(favs):
    items, seen = [], set()
    for it in favs[:LIST_ITEMS_MAX]:
        if not isinstance(it, dict):
            continue
        sym = clean_text(it.get("symbol"), 30)
        if not SYMBOL_RE.match(sym) or sym in seen:
            continue
        seen.add(sym)
        items.append({"symbol": sym, "name": clean_text(it.get("name")) or sym, "type": clean_text(it.get("type"), 20).upper(),
                      "exchange": clean_text(it.get("exchange"), 40), "cls": clean_text(it.get("cls"), 40) or "Sonstige",
                      "sub": clean_text(it.get("sub"), 40), "added": int(it.get("added") or time.time())})
    return items


def import_all(body, user):
    """Ersetzt Listen, Zeichnungen (und Einstellungen, falls enthalten) durch den Inhalt einer Exportdatei.
    Versteht Sicherungen mit mehreren Listen ("lists", ab Version 4) und ältere mit einer ("favorites")."""
    draws = body.get("drawings") or {}
    raw = body.get("lists")
    if raw is None and isinstance(body.get("favorites"), list):
        raw = [{"name": DEFAULT_LIST_NAME, "items": body["favorites"]}]
    if not isinstance(raw, list) or not raw or not isinstance(draws, dict):
        raise ValueError("Keine gültige Exportdatei")
    lists = []
    for l in raw[:LIST_MAX]:
        if not isinstance(l, dict) or not isinstance(l.get("items"), list):
            continue
        base = name = clean_text(l.get("name"), 40) or DEFAULT_LIST_NAME
        n = 2
        while any(x["name"].lower() == name.lower() for x in lists):  # doppelte Namen: "Depot (2)"
            name, n = f"{base[:34]} ({n})", n + 1
        lid = l.get("id") if LIST_ID_RE.match(str(l.get("id", ""))) and l.get("id") not in {x["id"] for x in lists} \
            else new_list_id({x["id"] for x in lists})
        lists.append({"id": lid, "name": name, "items": clean_items(l["items"])})
    if not lists:
        raise ValueError("Keine gültige Exportdatei")
    clean_draws = {}
    for sym, lst in list(draws.items())[:2000]:
        if SYMBOL_RE.match(str(sym)) and isinstance(lst, list) and lst:
            clean_draws[sym] = [clean_drawing(d) for d in lst[:DRAW_MAX] if isinstance(d, dict) and d.get("type") in DRAW_TYPES]
    prefs = clean_prefs(body["prefs"]) if isinstance(body.get("prefs"), dict) else None
    positions = None
    if isinstance(body.get("positions"), dict):  # ältere Sicherungen ohne Positionen lassen die vorhandenen stehen
        positions = {}
        for sym, v in list(body["positions"].items())[:POS_MAX]:
            if SYMBOL_RE.match(str(sym)) and isinstance(v, dict):
                try:
                    positions[sym] = clean_position(v)
                except ValueError:
                    pass
    with fav_lock:
        save_favs(user, {"lists": lists})
    with draw_lock:
        write_json(os.path.join(user_dir(user), "drawings.json"), clean_draws)
    if prefs is not None:
        save_prefs(user, prefs)
    if positions is not None:
        with pos_lock:
            write_json(os.path.join(user_dir(user), "positions.json"), positions)
    return {"lists": len(lists), "favorites": sum(len(l["items"]) for l in lists),
            "drawings": sum(len(v) for v in clean_draws.values()), "prefs": prefs is not None,
            "positions": len(positions or {})}


# ---------------------------------------------------------------- Kursalarme & Telegram
# alerts.json je Benutzer: [{id, symbol, name, price, dir: "above"|"below", note, active, created, triggered, hit}]
# Kurs in Originalwährung des Titels. Ein Hintergrund-Thread prüft jede Minute alle aktiven Alarme (gleiche
# Sammelabfragen und Caches wie die Liste) und meldet ausgelöste per Telegram. Jeder Alarm löst einmal aus und lässt
# sich danach wieder scharf schalten.
# telegram.json je Benutzer: {chatId, chatName, linked}. Verbinden: Die App holt einen Einmal-Code, der Link
# t.me/<bot>?start=<code> öffnet Telegram, der Bot bekommt "/start <code>" (Long-Polling, kein Webhook nötig).
# Bot-Token nur aus der Umgebung (TELEGRAM_BOT_TOKEN, auf dem Server /etc/watchlist/telegram.env) – nie im Repo.

ALERT_MAX = 100             # Alarme je Benutzer
ALERT_EVERY = int(os.environ.get("HEADROOM_ALERT_EVERY") or 60)  # Sekunden zwischen zwei Prüfungen
TG_TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
TG_API = os.environ.get("TELEGRAM_API", "https://api.telegram.org").rstrip("/")  # für Tests umstellbar
APP_URL = os.environ.get("HEADROOM_URL", "").strip()  # Link in Nachrichten, z. B. https://maxheadroom23.org/headroom/
TG_LINK_TTL = 900           # Sekunden, die ein Verbindungs-Code gilt
alert_lock = threading.Lock()
tg_lock = threading.Lock()
tg_codes = {}               # Code → (Benutzer, gültig bis)
tg_bot = {"username": None}


def load_alerts(user):
    data = read_json(os.path.join(user_dir(user), "alerts.json"), [])
    return data if isinstance(data, list) else []


def save_alerts(user, alerts):
    write_json(os.path.join(user_dir(user), "alerts.json"), alerts)


def quote_list(symbols):
    """Kurse in Originalwährung als Liste – gleiche Sammelabfragen und Caches wie die Liste."""
    return quotes(symbols)["quotes"]


def current_price(symbol):
    """Aktueller Kurs in Originalwährung oder None."""
    try:
        q = quote_list([symbol])[0]
    except (UpstreamError, IndexError):
        return None
    p = q.get("price")
    return p if isinstance(p, (int, float)) and math.isfinite(p) else None


# Alarm an einer Trendlinie oder einem Strahl: Die Linie läuft im Chart gerade durch die Kerzen (nicht durch die
# Kalenderzeit – Wochenenden und Nächte zählen nicht). Deshalb rechnet der Server wie das Chart: Zeit → Kerzenposition
# im Zeitrahmen, in dem der Alarm angelegt wurde, und nimmt den Wert der Linie an der letzten Kerze.
LINE_TYPES = ("trend", "ray")
AXIS_TTL = {"5m": 60, "15m": 120, "1h": 300, "1d": 900, "1wk": 3600, "1mo": 3600}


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
    with alert_lock:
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
                    raise ValueError("Prozentwert fehlt")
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
                        raise ValueError("Kerzen für die Linie nicht abrufbar – bitte später noch einmal")
                    extra = {"line": line}
                else:
                    try:
                        target = float(body.get("price"))
                    except (TypeError, ValueError):
                        raise ValueError("Kurs fehlt")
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
    with alert_lock:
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
                a = {**a, "price": level}
            if alert_hit(a, q):
                hits.append((a["id"], q))
        if not hits and not updates:
            continue
        with alert_lock:  # neu laden: der Benutzer kann inzwischen etwas geändert haben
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
            check_alerts()
        except Exception as e:
            print(f"Alarm-Prüfung fehlgeschlagen: {e.__class__.__name__}: {e}", flush=True)


def tg_call(method, params=None, timeout=15):
    if not TG_TOKEN:
        raise RuntimeError("Telegram ist nicht eingerichtet")
    req = urllib.request.Request(f"{TG_API}/bot{TG_TOKEN}/{method}", data=json.dumps(params or {}).encode("utf-8"),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = json.loads(r.read().decode("utf-8"))
    if not data.get("ok"):
        raise RuntimeError(data.get("description") or "Telegram-Fehler")
    return data.get("result")


def load_tg(user):
    data = read_json(os.path.join(user_dir(user), "telegram.json"), {})
    return data if isinstance(data, dict) else {}


def tg_notify(user, text):
    """Nachricht an den verbundenen Telegram-Chat des Benutzers (ohne Verbindung: nichts tun)."""
    chat = load_tg(user).get("chatId")
    if chat and TG_TOKEN:
        tg_call("sendMessage", {"chat_id": chat, "text": text, "disable_web_page_preview": True})


def tg_bot_name():
    if TG_TOKEN and not tg_bot["username"]:
        try:
            tg_bot["username"] = tg_call("getMe").get("username")
        except Exception as e:
            print(f"Telegram getMe fehlgeschlagen ({e.__class__.__name__})", flush=True)
    return tg_bot["username"]


def telegram_status(user):
    tg = load_tg(user)
    return {"configured": bool(TG_TOKEN), "bot": tg_bot_name(), "linked": bool(tg.get("chatId")), "chatName": tg.get("chatName", "")}


def telegram_action(body, user):
    action = body.get("action")
    if action == "link":
        bot = tg_bot_name()
        if not bot:
            raise ValueError("Telegram ist auf dem Server nicht eingerichtet")
        code = secrets.token_urlsafe(12)
        with tg_lock:
            now = time.time()
            for c in [c for c, (_, exp) in tg_codes.items() if exp < now]:
                del tg_codes[c]
            tg_codes[code] = (user, now + TG_LINK_TTL)
        return {**telegram_status(user), "url": f"https://t.me/{bot}?start={code}", "expires": int(now + TG_LINK_TTL)}
    if action == "unlink":
        write_json(os.path.join(user_dir(user), "telegram.json"), {})
        return telegram_status(user)
    if action == "test":
        if not load_tg(user).get("chatId"):
            raise ValueError("Noch nicht mit Telegram verbunden")
        try:
            tg_notify(user, "✅ Testnachricht von Headroom – Kursalarme kommen hier an.")
        except Exception as e:
            raise ValueError(f"Telegram: {e}")
        return telegram_status(user)
    raise ValueError("Unbekannte Aktion")


def tg_handle(msg):
    """Eine eingehende Nachricht an den Bot: /start <code> verbindet, /stop trennt."""
    chat = (msg.get("chat") or {}).get("id")
    text = (msg.get("text") or "").strip()
    if not chat or not text.startswith("/"):
        return
    cmd, _, arg = text.partition(" ")
    cmd = cmd.split("@")[0]
    if cmd == "/start" and arg:
        with tg_lock:
            user, exp = tg_codes.pop(arg.strip(), (None, 0))
        if user and exp >= time.time() and user in load_users()["users"]:
            frm = msg.get("from") or {}
            name = frm.get("username") and "@" + frm["username"] or frm.get("first_name") or ""
            write_json(os.path.join(user_dir(user), "telegram.json"), {"chatId": chat, "chatName": name, "linked": int(time.time())})
            tg_call("sendMessage", {"chat_id": chat, "text": f"✅ Verbunden mit dem Headroom-Konto „{user}“. Kursalarme kommen ab jetzt hier an. Trennen: /stop"})
        else:
            tg_call("sendMessage", {"chat_id": chat, "text": "Der Link ist abgelaufen oder ungültig. Bitte in Headroom unter Einstellungen → Kursalarme neu verbinden."})
    elif cmd == "/stop":
        users_dir = os.path.join(DATA, "users")
        for n in os.listdir(users_dir) if os.path.isdir(users_dir) else []:
            if USER_RE.match(n) and load_tg(n).get("chatId") == chat:
                write_json(os.path.join(user_dir(n), "telegram.json"), {})
        tg_call("sendMessage", {"chat_id": chat, "text": "Getrennt – dieser Chat bekommt keine Kursalarme mehr."})
    else:
        tg_call("sendMessage", {"chat_id": chat, "text": "Hallo! Ich melde Kursalarme aus Headroom. Verbinden: in Headroom unter Einstellungen → Kursalarme auf „Mit Telegram verbinden“ tippen."})


def tg_poll_loop():
    offset = None
    while True:
        try:
            params = {"timeout": 50, "allowed_updates": ["message"]}
            if offset is not None:
                params["offset"] = offset
            updates = tg_call("getUpdates", params, timeout=60)
            for u in updates:
                offset = u["update_id"] + 1
                if u.get("message"):
                    try:
                        tg_handle(u["message"])
                    except Exception as e:
                        print(f"Telegram-Nachricht nicht verarbeitet ({e.__class__.__name__})", flush=True)
        except Exception as e:
            print(f"Telegram getUpdates fehlgeschlagen ({e.__class__.__name__}) – neuer Versuch in 30 s", flush=True)
            time.sleep(30)


# ---------------------------------------------------------------- HTTP

MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
        ".ico": "image/x-icon", ".json": "application/json", ".webmanifest": "application/manifest+json"}

SYMBOL_RE = re.compile(r"^[A-Za-z0-9.\-=^&]{1,30}$")
PUBLIC_API = {"/api/login", "/api/logout", "/api/me"}  # ohne Anmeldung erreichbar


class Handler(BaseHTTPRequestHandler):
    server_version = "Headroom/1.0"

    def log_message(self, fmt, *args):
        if args and str(args[1]) not in ("200", "304"):
            super().log_message(fmt, *args)

    # --- Anmeldung
    def token(self):
        c = http.cookies.SimpleCookie()
        try:
            c.load(self.headers.get("Cookie", ""))
        except http.cookies.CookieError:
            return None
        return c[COOKIE].value if COOKIE in c else None

    def client_ip(self):
        # X-Forwarded-For nur glauben, wenn die Anfrage vom Proxy auf demselben Rechner kommt (Caddy). Läuft die App
        # direkt im Netz (--host 0.0.0.0), könnte sonst jeder den Header fälschen und die Login-Bremse umgehen.
        # Letzter Eintrag: den hängt der nächstgelegene Proxy an, frühere Einträge kann der Browser vorgeben.
        peer = self.client_address[0]
        fwd = self.headers.get("X-Forwarded-For") or ""
        if peer in ("127.0.0.1", "::1") and fwd.strip():
            return fwd.split(",")[-1].strip()
        return peer

    def cookie_header(self, token, max_age):
        # Ohne Path gilt das Cookie für .../api/* (Verzeichnis der Login-Anfrage) – lokal /api, online /headroom/api
        secure = "; Secure" if self.headers.get("X-Forwarded-Proto") == "https" else ""
        return f"{COOKIE}={token}; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}"

    def send_json(self, obj, status=200, headers=()):
        if isinstance(obj, dict) and self.path.startswith("/api/"):
            st = guard.status()
            if st["cooldownUntil"]:
                obj = {**obj, "cooldownUntil": st["cooldownUntil"]}  # Browser zeigt dann einen Hinweis
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        t0 = time.time()
        try:
            self.handle_get()
        except CorruptFile as e:
            self.send_json({"error": str(e)}, 500)
        finally:
            took = time.time() - t0
            path = urllib.parse.urlparse(self.path).path
            if took > SLOW_REQUEST and path.startswith("/api/"):
                print(f"Langsame Anfrage: GET {path} {took:.1f} s", flush=True)

    def handle_get(self):
        url = urllib.parse.urlparse(self.path)
        if not url.path.startswith("/api/"):
            return self.serve_static(url.path)
        qs = urllib.parse.parse_qs(url.query)
        arg = lambda k, d="": (qs.get(k) or [d])[0]
        user = session_user(self.token())
        if url.path == "/api/me":
            return self.send_json(me_payload(user)) if user else self.send_json({"error": "Nicht angemeldet"}, 401)
        if not user:
            return self.send_json({"error": "Nicht angemeldet"}, 401)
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
                return self.send_json(favorites_payload(load_favs(user)))
            if url.path == "/api/status":
                return self.send_json(guard.status())
            if url.path == "/api/live":
                sym, cur = arg("symbol"), arg("cur").upper()
                if not SYMBOL_RE.match(sym):
                    return self.send_json({"error": "Ungültiges Symbol"}, 400)
                return self.send_json(live_in(sym, cur if CCY_RE.match(cur) else ""))
            if url.path == "/api/export":
                return self.send_json(export_all(user))
            if url.path == "/api/drawings":
                sym = arg("symbol")
                if not SYMBOL_RE.match(sym):
                    return self.send_json({"error": "Ungültiges Symbol"}, 400)
                return self.send_json({"symbol": sym, "drawings": load_drawings(user).get(sym, [])})
            if url.path == "/api/me/prefs":
                return self.send_json({"prefs": load_prefs(user)})
            if url.path == "/api/alerts":
                return self.send_json({"alerts": load_alerts(user)})
            if url.path == "/api/positions":
                return self.send_json({"positions": load_positions(user)})
            if url.path == "/api/telegram":
                return self.send_json(telegram_status(user))
            if url.path == "/api/users":
                if me_payload(user)["role"] != "admin":
                    return self.send_json({"error": "Nur für Admins"}, 403)
                return self.send_json(users_list())
        except UpstreamError as e:
            return self.send_json({"error": str(e)}, 502)
        return self.send_json({"error": "Nicht gefunden"}, 404)

    def do_POST(self):
        url = urllib.parse.urlparse(self.path)
        # Nur JSON annehmen: fremde Webseiten können per Formular kein JSON schicken (Schutz vor CSRF)
        if not self.headers.get("Content-Type", "").startswith("application/json"):
            return self.send_json({"error": "Nur application/json"}, 415)
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length > (20_000_000 if url.path == "/api/import" else 500_000):
                return self.send_json({"error": "Anfrage zu groß"}, 413)
            body = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(body, dict):
                raise ValueError("Ungültige Anfrage")
            if url.path == "/api/login":
                name, token = login(body.get("username"), body.get("password"), self.client_ip())
                return self.send_json(me_payload(name), headers=[("Set-Cookie", self.cookie_header(token, SESSION_DAYS * 86400))])
            if url.path == "/api/logout":
                end_sessions(token=self.token()) if self.token() else None
                return self.send_json({"ok": True}, headers=[("Set-Cookie", self.cookie_header("", 0))])
            user = session_user(self.token())
            if not user:
                return self.send_json({"error": "Nicht angemeldet"}, 401)
            if url.path == "/api/me/password":
                return self.send_json(change_password(user, body.get("old"), body.get("new"), self.token()))
            if url.path == "/api/me/prefs":
                return self.send_json(save_prefs(user, body.get("prefs")))
            if url.path == "/api/users":
                if me_payload(user)["role"] != "admin":
                    return self.send_json({"error": "Nur für Admins"}, 403)
                return self.send_json(users_action(body, user))
            if url.path == "/api/import":
                return self.send_json(import_all(body, user))
            if url.path == "/api/drawings":
                sym = str(body.get("symbol", ""))
                if not SYMBOL_RE.match(sym):
                    raise ValueError("Ungültiges Symbol")
                return self.send_json(save_drawings(user, sym, body.get("drawings")))
            if url.path == "/api/favorites":
                return self.send_json(favorites_action(body, user))
            if url.path == "/api/alerts":
                return self.send_json(alerts_action(body, user))
            if url.path == "/api/positions":
                return self.send_json(positions_action(body, user))
            if url.path == "/api/telegram":
                return self.send_json(telegram_action(body, user))
            return self.send_json({"error": "Nicht gefunden"}, 404)
        except CorruptFile as e:
            return self.send_json({"error": str(e)}, 500)
        except PermissionError as e:
            return self.send_json({"error": str(e)}, 403 if url.path != "/api/login" else 401)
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
    ap = argparse.ArgumentParser(description="Headroom – Watchlist für Aktien, Rohstoffe und Crypto")
    ap.add_argument("--port", type=int, default=8001)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()
    load_users()  # legt beim ersten Start admin:admin an
    threading.Thread(target=alert_loop, name="alerts", daemon=True).start()
    if TG_TOKEN:
        threading.Thread(target=tg_poll_loop, name="telegram", daemon=True).start()
        print(f"Telegram-Bot: @{tg_bot_name() or '?'}", flush=True)
    else:
        print("Telegram nicht eingerichtet (TELEGRAM_BOT_TOKEN fehlt) – Alarme werden nur in der App angezeigt", flush=True)
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    url = f"http://localhost:{args.port}"
    print(f"Headroom läuft auf {url}  (Beenden mit Strg+C)")
    if not args.no_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
