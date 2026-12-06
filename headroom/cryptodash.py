"""Daten aus dem Crypto-Dashboard (eigene App auf demselben Server, /opt/crypto-dashboard, Port 8000).

Headroom fragt dessen API nur lokal ab und reicht eine gekürzte Fassung an den Browser weiter:
  /api/sentiment            Fear & Greed, BTC-Dominanz, je Coin (BTC, ETH, SOL) Score −100…+100, Lage und Signale
  /api/liq-overview?window=24h  Liquidationen der letzten 24 h von Binance, Bybit und OKX, gesamt und je Coin
Adresse über CRYPTO_DASHBOARD_URL (Standard http://127.0.0.1:8000). Läuft das Dashboard nicht (z. B. lokal), liefert
/api/crypto {"available": false} und die App blendet die Crypto-Daten aus. Zwischenspeicher 2 Min., Fehler 1 Min.
"""

import json
import os
import re
import threading
import time
import urllib.request

DASH_URL = os.environ.get("CRYPTO_DASHBOARD_URL", "http://127.0.0.1:8000").rstrip("/")
TTL, FAIL_TTL, TIMEOUT = 120, 60, 8
LIQ_COINS = 100  # so viele Coins mit den meisten Liquidationen reichen für jede Watchlist
DATA_KEYS = ("funding", "open_interest", "long_short", "price_ma200", "rsi", "dvol", "mvrv")
SITUATION_KEYS = ("mood", "trend", "title", "text", "summary", "pro", "contra", "action", "action_tone", "action_text")

_lock = threading.Lock()
_cache = {"t": 0.0, "ttl": 0, "data": None}


def fetch(path):
    req = urllib.request.Request(DASH_URL + path, headers={"User-Agent": "headroom"})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        return json.loads(r.read().decode())


def coin_of(symbol):
    """Yahoo-Symbol → Kürzel im Dashboard: BTC-USD → BTC, HYPE32196-USD → HYPE (Yahoo hängt teils eine Nummer an)."""
    base = symbol.split("-")[0].upper()
    return re.sub(r"(?<=[A-Z])\d{3,}$", "", base)


def sentiment_part(d):
    g = d.get("global") or {}
    coins = {}
    for c in d.get("coins") or []:
        data = c.get("data") or {}
        coins[c.get("symbol")] = {
            "score": c.get("score"), "verdict": c.get("verdict"),
            "situation": {k: (c.get("situation") or {}).get(k) for k in SITUATION_KEYS},
            "signals": c.get("signals") or [],
            "data": {k: data.get(k) for k in DATA_KEYS},
        }
    return {"fearGreed": g.get("fear_greed"), "btcDominance": (g.get("btc_dominance") or {}).get("btc"),
            "coins": coins, "updated": d.get("updated")}


def liq_part(d):
    return {"totals": d.get("totals") or {},
            "coins": {c["coin"]: {k: c.get(k) for k in ("total", "long", "short", "count")} for c in (d.get("coins") or [])[:LIQ_COINS]},
            "coinCount": d.get("coin_count"), "exchanges": d.get("exchanges") or [], "largest": d.get("largest"),
            "hours": d.get("hours") or [], "coverageHours": (d.get("status") or {}).get("coverage_hours"),
            "updated": d.get("updated")}


def load():
    out, errors = {"available": False, "source": "crypto-dashboard"}, []
    for key, path, part in (("sentiment", "/api/sentiment", sentiment_part), ("liq", "/api/liq-overview?window=24h", liq_part)):
        try:
            out[key] = part(fetch(path))
            out["available"] = True
        except Exception as e:  # noqa: BLE001 – Dashboard aus, langsam oder anderes Format: Teil fehlt
            errors.append(f"{path}: {type(e).__name__}")
    if errors:
        out["errors"] = errors
    out["fetched_at"] = time.time()
    return out


def crypto_overview():
    with _lock:
        if _cache["data"] is not None and time.time() - _cache["t"] < _cache["ttl"]:
            return _cache["data"]
        data = load()
        _cache.update(t=time.time(), ttl=TTL if data["available"] else FAIL_TTL, data=data)
        return data
