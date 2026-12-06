"""Ranking nach relativer Stärke: Renditen je Zeitraum, Score, Rang (ohne Netz, Kurse ersetzt)."""

import os
import sys
import tempfile
import unittest
from unittest import mock

os.environ.setdefault("WATCHLIST_DATA", tempfile.mkdtemp(prefix="headroom-test-"))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from headroom import momentum  # noqa: E402
from headroom.market import UpstreamError  # noqa: E402

DAY = 86400
NOW = 1_800_000_000


def series(days, start, end):
    """Täglicher Schluss, linear von start (vor days Tagen) bis end (heute)."""
    return [[NOW - (days - i) * DAY, 0, 0, 0, start + (end - start) * i / days, 0] for i in range(days + 1)]


CHARTS = {
    "UP": {"currency": "USD", "candles": series(400, 50, 100)},     # stetig steigend
    "DOWN": {"currency": "USD", "candles": series(400, 100, 50)},
    "YOUNG": {"currency": "USD", "candles": series(120, 80, 100)},  # erst 4 Monate alt: 3M ja, 6M/12M nein
    "BABY": {"currency": "USD", "candles": series(40, 90, 100)},    # nur 1M → kein Score
}


def fake_chart(sym, tf, ext, cur):
    if sym not in CHARTS:
        raise UpstreamError("Keine Kursdaten")
    return CHARTS[sym]


class MomentumTest(unittest.TestCase):
    def setUp(self):
        p = mock.patch.object(momentum, "chart_in", fake_chart)
        p.start()
        self.addCleanup(p.stop)
        t = mock.patch.object(momentum.time, "time", return_value=NOW)
        t.start()
        self.addCleanup(t.stop)

    def rows(self, syms):
        return {x["symbol"]: x for x in momentum.momentum(syms)["results"]}

    def test_returns_and_rank(self):
        rows = self.rows(["DOWN", "UP", "GONE"])
        up = rows["UP"]
        base12 = 50 + 50 * (400 - 365) / 400  # Schluss vor 365 Tagen
        self.assertAlmostEqual(up["r"]["12M"], (100 / base12 - 1) * 100)
        self.assertAlmostEqual(up["score"], sum(up["r"][k] for k in ("3M", "6M", "12M")) / 3)
        self.assertEqual((up["rank"], rows["DOWN"]["rank"]), (1, 2))
        self.assertAlmostEqual(up["fromHigh"], 0)  # heute am Hoch
        self.assertGreater(up["ma200"], 0)
        self.assertLess(rows["DOWN"]["ma200"], 0)
        self.assertEqual(rows["GONE"], {"symbol": "GONE", "error": "Keine Kursdaten"})

    def test_young_symbol_uses_available_periods(self):
        rows = self.rows(["YOUNG", "BABY"])
        y = rows["YOUNG"]
        self.assertIsNone(y["r"]["6M"])
        self.assertIsNone(y["score"])  # nur 3M bekannt – mindestens zwei Zeiträume nötig
        self.assertIsNone(rows["BABY"]["score"])
        self.assertNotIn("rank", rows["BABY"])
        self.assertIsNotNone(rows["BABY"]["r"]["1M"])


if __name__ == "__main__":
    unittest.main()
