"""Marktampel: Trend über/unter der 200-Tage-Linie, VIX-Stufen, Gesamturteil (ohne Netz, Kurse ersetzt)."""

import os
import sys
import tempfile
import unittest
from unittest import mock

os.environ.setdefault("WATCHLIST_DATA", tempfile.mkdtemp(prefix="headroom-test-"))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from headroom import regime  # noqa: E402
from headroom.market import UpstreamError  # noqa: E402


def candles(closes):
    return [[i * 86400, c, c, c, c, 0] for i, c in enumerate(closes)]


def fake(prices):
    """prices: Symbol → (Kurs der letzten 199 Tage, heutiger Kurs) bzw. VIX-Wert; fehlt das Symbol → Fehler."""
    def chart(sym, tf, ext=False):
        if sym not in prices:
            raise UpstreamError("Keine Kursdaten")
        p = prices[sym]
        return {"candles": candles([p] if sym == regime.VIX else [p[0]] * 199 + [p[1]])}
    return chart


UP, DOWN = (100, 110), (100, 90)


class RegimeTest(unittest.TestCase):
    def run_with(self, prices):
        with mock.patch.object(regime, "chart", fake(prices)):
            return regime.regime()

    def test_all_good_is_risk_on(self):
        d = self.run_with({"^GSPC": UP, "^NDX": UP, "^GDAXI": UP, "BTC-USD": UP, "^VIX": 14})
        self.assertEqual((d["state"], d["score"], d["max"]), ("on", 5, 5))
        self.assertAlmostEqual(d["signals"][0]["dist"], (110 / 100.05 - 1) * 100)  # MA200 enthält den heutigen Kurs

    def test_downtrend_and_stress_is_risk_off(self):
        d = self.run_with({"^GSPC": DOWN, "^NDX": DOWN, "^GDAXI": UP, "BTC-USD": DOWN, "^VIX": 35})
        self.assertEqual((d["state"], d["score"]), ("off", -3))
        self.assertEqual(d["signals"][-1]["state"], "bad")

    def test_vix_levels_and_neutral(self):
        d = self.run_with({"^GSPC": UP, "^NDX": DOWN, "^GDAXI": UP, "BTC-USD": DOWN, "^VIX": 25})
        self.assertEqual((d["state"], d["score"], d["signals"][-1]["state"]), ("neutral", 0, "warn"))

    def test_missing_data_is_skipped(self):
        d = self.run_with({"^GSPC": UP, "^NDX": UP, "^VIX": 15})
        self.assertEqual((d["state"], d["score"]), ("on", 3))
        btc = next(s for s in d["signals"] if s["symbol"] == "BTC-USD")
        self.assertEqual((btc["state"], btc["error"]), (None, "Keine Kursdaten"))

    def test_too_short_history(self):
        with mock.patch.object(regime, "chart", lambda s, tf, ext=False: {"candles": candles([1, 2, 3])}):
            d = regime.regime()
        self.assertEqual(d["state"], "neutral")  # nur der VIX ist bekannt: +1 reicht nicht für Risk-on
        self.assertEqual([s["state"] for s in d["signals"]], [None, None, None, None, "good"])


if __name__ == "__main__":
    unittest.main()
