"""Marktampel: Risk-on, neutral oder Risk-off aus wenigen, bewährten Signalen.

Trend: S&P 500, Nasdaq 100, DAX und Bitcoin über oder unter ihrer 200-Tage-Linie (über = Aufwärtstrend).
Angst: VIX unter 20 ruhig, 20–30 erhöht, ab 30 Stress.
Je Signal +1 (gut), 0 (Vorsicht) oder −1 (schlecht); Summe ab +2 Risk-on, ab −2 Risk-off, dazwischen neutral.
Grundlage sind dieselben Tageskerzen wie im Chart (Originalwährung, letzte Kerze = aktueller Kurs).
"""

import time

from .fx import pool
from .market import chart
from .scan import sma
from .yahoo import UpstreamError

MA_DAYS = 200
TREND = [  # (Symbol, Name)
    ("^GSPC", "S&P 500"),
    ("^NDX", "Nasdaq 100"),
    ("^GDAXI", "DAX"),
    ("BTC-USD", "Bitcoin"),
]
VIX = "^VIX"
VIX_CALM, VIX_STRESS = 20, 30
ON_AT, OFF_AT = 2, -2
POINTS = {"good": 1, "warn": 0, "bad": -1}


def trend_signal(symbol, name):
    closes = [k[4] for k in chart(symbol, "1d").get("candles") or [] if k[4] is not None]
    ma = sma(closes, MA_DAYS)
    if ma is None:
        raise UpstreamError("Zu wenige Kurse für die 200-Tage-Linie")
    c = closes[-1]
    return {"kind": "trend", "symbol": symbol, "name": name, "value": c, "ref": ma,
            "dist": (c / ma - 1) * 100, "state": "good" if c > ma else "bad"}


def vix_signal():
    candles = chart(VIX, "1d").get("candles") or []
    if not candles:
        raise UpstreamError("Kein VIX-Kurs")
    v = candles[-1][4]
    state = "good" if v < VIX_CALM else "warn" if v < VIX_STRESS else "bad"
    return {"kind": "vix", "symbol": VIX, "name": "VIX", "value": v, "ref": None, "dist": None, "state": state}


def one(job):
    try:
        return job[0](*job[1:])
    except (UpstreamError, KeyError, TypeError, ValueError, IndexError) as e:
        sym, name = (job[1], job[2]) if len(job) > 2 else (VIX, "VIX")
        return {"symbol": sym, "name": name, "state": None, "error": str(e)}


def regime():
    jobs = [(trend_signal, s, n) for s, n in TREND] + [(vix_signal,)]
    signals = list(pool.map(one, jobs))
    known = [s for s in signals if s.get("state")]
    score = sum(POINTS[s["state"]] for s in known)
    state = None if not known else "on" if score >= ON_AT else "off" if score <= OFF_AT else "neutral"
    return {"state": state, "score": score, "max": len(signals), "signals": signals,
            "maDays": MA_DAYS, "vixCalm": VIX_CALM, "vixStress": VIX_STRESS, "fetched_at": time.time()}
