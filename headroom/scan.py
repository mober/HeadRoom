"""Swing-Setups auf Tageskerzen, Long und Short.

Long: Ausbruch, Pullback im Aufwärtstrend, enge Bollinger-Bänder über dem MA50 (Squeeze).
Short (gespiegelt): Breakdown, Erholung im Abwärtstrend (Rally), enge Bollinger-Bänder unter dem MA50.

Grundlage sind dieselben Tageskerzen wie im Chart (chart(symbol, "1d"), Originalwährung). Ausgewertet wird die letzte
Kerze; solange die Börse offen ist, ist sie noch nicht fertig – das Ergebnis heißt dann „vorläufig“.
"""

import math
import time

from .fx import pool
from .market import chart
from .yahoo import UpstreamError

LOOKBACK = 300        # Kerzen, die für die Rechnung reichen (MA50, RSI, 125 Tage Bandbreite)
BREAKOUT_DAYS = 20    # Ausbruch über das Hoch der letzten 20 Tage …
VOLUME_FACTOR = 1.5   # … bei mindestens 1,5-fachem Durchschnittsvolumen (20 Tage), wenn es Volumen gibt
PULLBACK_RSI = 40     # Pullback: RSI(14) war in den letzten 4 Tagen unter 40 …
PULLBACK_DAYS = 4     # … und der Schluss liegt wieder über dem Vortageshoch
RALLY_RSI = 60        # Rally (Short): RSI(14) war in den letzten 4 Tagen über 60, Schluss wieder unter dem Vortagestief
SQUEEZE_DAYS = 125    # Squeeze: Bandbreite unter den engsten 5 % des letzten halben Jahres
SQUEEZE_PCT = 0.05
MIN_CANDLES = 60


def sma(vals, n):
    return sum(vals[-n:]) / n if len(vals) >= n else None


def rsi_series(closes, n=14):
    """RSI nach Wilder (wie calcRsi in osc.js); None, solange es zu wenige Kerzen gibt."""
    out = [None] * len(closes)
    ag = al = 0.0
    for i in range(1, len(closes)):
        d = closes[i] - closes[i - 1]
        g, l = max(d, 0.0), max(-d, 0.0)
        if i <= n:
            ag += g
            al += l
            if i < n:
                continue
            ag /= n
            al /= n
        else:
            ag = (ag * (n - 1) + g) / n
            al = (al * (n - 1) + l) / n
        out[i] = 100.0 if al == 0 else 100 - 100 / (1 + ag / al)
    return out


def atr(highs, lows, closes, n=14):
    """Average True Range nach Wilder – die typische Tagesschwankung."""
    trs = [highs[0] - lows[0]] + [max(h - l, abs(h - pc), abs(l - pc))
                                  for h, l, pc in zip(highs[1:], lows[1:], closes[:-1])]
    if len(trs) < n:
        return None
    a = sum(trs[:n]) / n
    for tr in trs[n:]:
        a = (a * (n - 1) + tr) / n
    return a


def bb_width(closes, n=20, k=2):
    """Breite der Bollinger-Bänder relativ zum Durchschnitt, für jede Kerze ab n-1."""
    out = []
    for i in range(n - 1, len(closes)):
        w = closes[i - n + 1:i + 1]
        m = sum(w) / n
        sd = math.sqrt(max(0.0, sum(c * c for c in w) / n - m * m))
        out.append(2 * k * sd / m if m else None)
    return out


def setups_of(candles):
    """Setups der letzten Kerze. candles: [[t, o, h, l, c, v, …], …] aufsteigend.

    Long: breakout, pullback, squeeze. Short: breakdown, rally, squeezeShort.
    """
    cs = candles[-LOOKBACK:]
    if len(cs) < MIN_CANDLES:
        return {"setups": [], "reason": "zu wenige Kerzen"}
    highs, lows, closes, vols = [k[2] for k in cs], [k[3] for k in cs], [k[4] for k in cs], [k[5] or 0 for k in cs]
    c = closes[-1]
    ma50, ma50_before = sma(closes, 50), sma(closes[:-10], 50)
    rsi = rsi_series(closes)
    out = {"setups": [], "close": c, "ma50": ma50, "rsi": rsi[-1], "atr": atr(highs, lows, closes)}

    # Ausbruch: Schluss über dem Hoch der 20 Tage davor, bei kräftigem Volumen (ohne Volumendaten nur der Kurs)
    prior_high = max(highs[-BREAKOUT_DAYS - 1:-1])
    avg_vol = sum(vols[-BREAKOUT_DAYS - 1:-1]) / BREAKOUT_DAYS
    vol_ratio = vols[-1] / avg_vol if avg_vol > 0 and vols[-1] > 0 else None
    prior_low = min(lows[-BREAKOUT_DAYS - 1:-1])
    out.update(breakoutLevel=prior_high, breakdownLevel=prior_low, volRatio=vol_ratio)
    loud = vol_ratio is None or vol_ratio >= VOLUME_FACTOR
    if c > prior_high and loud:
        out["setups"].append("breakout")
    # Breakdown (Short): Schluss unter dem Tief der 20 Tage davor, ebenfalls bei kräftigem Volumen
    if c < prior_low and loud:
        out["setups"].append("breakdown")

    # Pullback im Aufwärtstrend: über steigendem MA50, RSI kurz überverkauft, Schluss wieder über dem Vortageshoch
    recent_rsi = [r for r in rsi[-PULLBACK_DAYS:] if r is not None]
    if (ma50 and ma50_before and c > ma50 and ma50 > ma50_before and recent_rsi
            and min(recent_rsi) < PULLBACK_RSI and c > highs[-2]):
        out["setups"].append("pullback")
    # Rally im Abwärtstrend (Short): unter fallendem MA50, RSI kurz überkauft, Schluss wieder unter dem Vortagestief
    if (ma50 and ma50_before and c < ma50 and ma50 < ma50_before and recent_rsi
            and max(recent_rsi) > RALLY_RSI and c < lows[-2]):
        out["setups"].append("rally")

    # Squeeze: Bänder so eng wie selten im letzten halben Jahr; über dem MA50 Long, darunter Short
    widths = [w for w in bb_width(closes)[-SQUEEZE_DAYS:] if w is not None]
    if len(widths) >= SQUEEZE_DAYS // 2 and ma50 and c != ma50:
        rank = sum(1 for w in widths if w <= widths[-1]) / len(widths)
        out["bbRank"] = rank
        if rank <= SQUEEZE_PCT:
            out["setups"].append("squeeze" if c > ma50 else "squeezeShort")
    return out


def scan_one(symbol):
    try:
        d = chart(symbol, "1d")
    except UpstreamError as e:
        return {"symbol": symbol, "setups": [], "error": str(e)}
    out = setups_of(d.get("candles") or [])
    last = (d.get("candles") or [[None]])[-1][0]
    return {"symbol": symbol, **out, "currency": d.get("currency") or "", "time": last,
            "provisional": d.get("state") == "open"}  # vor- und nachbörslich ist die Tageskerze fertig


def scan(symbols):
    return {"results": list(pool.map(scan_one, symbols)), "fetched_at": time.time()}
