"""Ranking nach relativer Stärke (Momentum): Wer ist in den letzten Monaten am stärksten gelaufen?

Je Titel die Rendite über 1, 3, 6 und 12 Monate (heutiger Kurs gegen den letzten Schluss bis zu diesem Tag), dazu der
Abstand zur 200-Tage-Linie und zum 52-Wochen-Hoch. Score = Mittel aus 3, 6 und 12 Monaten (der eine Monat bleibt
außen vor: kurzfristig drehen Gewinner oft wieder – klassischer Momentum-Ansatz). Fehlt der 12-Monats-Wert (Titel
jünger), zählen 3 und 6 Monate; ohne 3 Monate gibt es keinen Score.
Kurse wie im Chart (chart_in): in der angezeigten Währung, jede Kerze zum Wechselkurs ihres Tages.
"""

import time

from .fx import chart_in, pool
from .market import UpstreamError
from .scan import sma

PERIODS = {"1M": 30, "3M": 91, "6M": 182, "12M": 365}  # Kalendertage
SCORE_FROM = ("3M", "6M", "12M")


def ret_since(candles, px, days, now):
    """Rendite in % seit dem letzten Schluss bis vor days Tagen; None, wenn der Verlauf so weit nicht reicht."""
    cut = now - days * 86400
    base = None
    for k in candles:
        if k[0] > cut:
            break
        if k[4] is not None:
            base = k[4]
    return (px / base - 1) * 100 if base else None


def momentum_one(symbol, cur):
    try:
        d = chart_in(symbol, "1d", False, cur)
    except UpstreamError as e:
        return {"symbol": symbol, "error": str(e)}
    candles = [k for k in d.get("candles") or [] if k[4] is not None]
    if not candles:
        return {"symbol": symbol, "error": "Keine Kursdaten"}
    now = time.time()
    px = d.get("price") if d.get("price") is not None else candles[-1][4]
    r = {k: ret_since(candles, px, days, now) for k, days in PERIODS.items()}
    parts = [r[k] for k in SCORE_FROM if r[k] is not None]
    score = sum(parts) / len(parts) if r["3M"] is not None and len(parts) >= 2 else None
    closes = [k[4] for k in candles]
    ma = sma(closes, 200)
    year = [k[4] for k in candles if k[0] >= now - 365 * 86400] or closes
    high = max(year + [px])
    return {"symbol": symbol, "currency": d.get("currency") or "", "price": px, "r": r, "score": score,
            "ma200": (px / ma - 1) * 100 if ma else None, "fromHigh": (px / high - 1) * 100 if high else None}


def momentum(symbols, cur=""):
    rows = list(pool.map(lambda s: momentum_one(s, cur), symbols))
    ranked = sorted((x for x in rows if x.get("score") is not None), key=lambda x: -x["score"])
    for i, x in enumerate(ranked):
        x["rank"] = i + 1
    return {"results": rows, "ranked": len(ranked), "fetched_at": time.time()}
