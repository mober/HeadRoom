"""Swing-Setups auf konstruierten Tageskerzen (ohne Netz)."""

import math
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from headroom import scan  # noqa: E402

DAY = 86400


def candles(closes, vols=None, spread=0.01):
    """Kerzen aus Schlusskursen: Eröffnung = Vortagesschluss, Hoch/Tief ± spread um die Kerze."""
    out = []
    for i, c in enumerate(closes):
        o = closes[i - 1] if i else c
        out.append([i * DAY, o, max(o, c) * (1 + spread), min(o, c) * (1 - spread), c, (vols or [1000] * len(closes))[i]])
    return out


def wave(n, base=100, amp=3, period=10):
    return [base + amp * math.sin(i * 2 * math.pi / period) for i in range(n)]


class SetupTest(unittest.TestCase):
    def test_too_few_candles(self):
        self.assertEqual(scan.setups_of(candles([100] * 30))["setups"], [])

    def test_breakout_needs_volume(self):
        closes = wave(120) + [110]
        quiet = scan.setups_of(candles(closes, [1000] * 121))
        self.assertNotIn("breakout", quiet["setups"])  # über dem Hoch, aber ohne Volumen
        loud = scan.setups_of(candles(closes, [1000] * 120 + [2000]))
        self.assertIn("breakout", loud["setups"])
        self.assertAlmostEqual(loud["volRatio"], 2.0)

    def test_breakout_without_volume_data(self):
        # Indizes/Devisen ohne Volumen: nur der Kurs zählt
        self.assertIn("breakout", scan.setups_of(candles(wave(120) + [110], [0] * 121))["setups"])

    def test_no_breakout_inside_range(self):
        self.assertNotIn("breakout", scan.setups_of(candles(wave(121), [1000] * 120 + [5000]))["setups"])

    def zigzag(self, start, step_up, step_down, n=120):
        out = [start]
        for i in range(n - 1):
            out.append(out[-1] + (step_up if i % 2 == 0 else -step_down))
        return out

    def test_pullback_in_uptrend(self):
        up = self.zigzag(100, 1.5, 0.7)                     # Aufwärtstrend mit Schwankung
        dip = [up[-1] - 2.5 * k for k in range(1, 5)]       # vier rote Tage → RSI fällt unter 40
        bounce = [dip[-1] + 3.75]                           # Schluss über dem Vortageshoch, über dem MA50
        self.assertLess(min(x for x in scan.rsi_series(up + dip) if x is not None), 40)
        self.assertIn("pullback", scan.setups_of(candles(up + dip + bounce, spread=0.002))["setups"])
        # ohne Erholung (Schluss unter dem Vortageshoch) noch kein Signal
        self.assertNotIn("pullback", scan.setups_of(candles(up + dip, spread=0.002))["setups"])

    def test_no_pullback_in_downtrend(self):
        down = self.zigzag(250, 0.7, 1.5)
        dip = [down[-1] - 2.5 * k for k in range(1, 5)]
        self.assertNotIn("pullback", scan.setups_of(candles(down + dip + [dip[-1] + 3.75], spread=0.002))["setups"])

    def test_squeeze(self):
        wide = [100 + i * 0.05 + 6 * math.sin(i) for i in range(150)]   # unruhig, leicht steigend
        tight = [110 + 0.05 * (i % 2) for i in range(25)]               # sehr ruhig, über dem MA50
        r = scan.setups_of(candles(wide + tight))
        self.assertIn("squeeze", r["setups"])
        self.assertNotIn("squeeze", scan.setups_of(candles(wide))["setups"])

    # Short: gespiegelte Kurse (M − Kurs) machen aus jedem Long-Muster das passende Short-Muster
    def test_breakdown_needs_volume(self):
        closes = [200 - c for c in wave(120) + [110]]
        self.assertNotIn("breakdown", scan.setups_of(candles(closes, [1000] * 121))["setups"])
        loud = scan.setups_of(candles(closes, [1000] * 120 + [2000]))["setups"]
        self.assertIn("breakdown", loud)
        self.assertNotIn("breakout", loud)

    def test_rally_in_downtrend(self):
        up = self.zigzag(100, 1.5, 0.7)
        dip = [up[-1] - 2.5 * k for k in range(1, 5)]
        mirror = lambda xs: [400 - x for x in xs]  # noqa: E731
        r = scan.setups_of(candles(mirror(up + dip + [dip[-1] + 3.75]), spread=0.002))["setups"]
        self.assertIn("rally", r)
        self.assertNotIn("pullback", r)
        self.assertNotIn("rally", scan.setups_of(candles(mirror(up + dip), spread=0.002))["setups"])
        # im Aufwärtstrend kein Short-Signal
        self.assertNotIn("rally", scan.setups_of(candles(up + dip + [dip[-1] + 3.75], spread=0.002))["setups"])

    def test_squeeze_short(self):
        wide = [100 - i * 0.05 + 6 * math.sin(i) for i in range(150)]   # unruhig, leicht fallend
        tight = [90 + 0.05 * (i % 2) for i in range(25)]                # sehr ruhig, unter dem MA50
        r = scan.setups_of(candles(wide + tight))["setups"]
        self.assertIn("squeezeShort", r)
        self.assertNotIn("squeeze", r)

    def test_atr(self):
        # gleichbleibende Spanne von 2 ohne Lücken → ATR 2
        self.assertAlmostEqual(scan.atr([101] * 30, [99] * 30, [100] * 30), 2.0)


if __name__ == "__main__":
    unittest.main()
