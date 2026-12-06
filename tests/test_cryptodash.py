"""Crypto-Dashboard: Kürzel-Zuordnung, gekürzte Daten, ausgeblendet ohne Dashboard (ohne Netz, Antworten ersetzt)."""

import os
import sys
import tempfile
import unittest
from unittest import mock

os.environ.setdefault("WATCHLIST_DATA", tempfile.mkdtemp(prefix="headroom-test-"))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from headroom import cryptodash  # noqa: E402

SENTIMENT = {
    "updated": "2026-12-06T17:00:00+01:00",
    "global": {"fear_greed": {"value": 8, "label": "Extreme Fear"}, "btc_dominance": {"btc": 54.6}, "trending": [1, 2]},
    "coins": [{"symbol": "BTC", "score": -67, "verdict": "EXTREME ANGST", "signals": [{"name": "RSI (14)", "points": -100}],
               "situation": {"title": "Angst im Abwärtstrend", "pro": ["a"], "internal": "x"},
               "data": {"rsi": {"value": 23}, "market_stats": {"ath": 1}, "name": "Bitcoin"}}],
}
LIQ = {"updated": 1, "totals": {"24h": {"total": 300, "long": 100, "short": 200, "count": 9}},
       "coins": [{"coin": f"C{i}", "total": 1000 - i, "long": 1, "short": 2, "count": 3, "extra": 0} for i in range(150)],
       "coin_count": 700, "status": {"coverage_hours": 24.0}}


def fake_fetch(path):
    return SENTIMENT if path == "/api/sentiment" else LIQ


class CryptoDashTest(unittest.TestCase):
    def setUp(self):
        cryptodash._cache.update(t=0.0, ttl=0, data=None)

    def test_coin_of(self):
        self.assertEqual([cryptodash.coin_of(s) for s in ("BTC-USD", "HYPE32196-USD", "1INCH-USD", "eth-eur")],
                         ["BTC", "HYPE", "1INCH", "ETH"])

    def test_trimmed_payload(self):
        with mock.patch.object(cryptodash, "fetch", fake_fetch):
            d = cryptodash.crypto_overview()
        self.assertTrue(d["available"])
        btc = d["sentiment"]["coins"]["BTC"]
        self.assertEqual((btc["score"], btc["situation"]["title"], btc["data"]["rsi"]), (-67, "Angst im Abwärtstrend", {"value": 23}))
        self.assertNotIn("internal", btc["situation"])
        self.assertNotIn("market_stats", btc["data"])
        self.assertEqual(d["sentiment"]["btcDominance"], 54.6)
        self.assertEqual(len(d["liq"]["coins"]), cryptodash.LIQ_COINS)
        self.assertEqual(d["liq"]["coins"]["C0"], {"total": 1000, "long": 1, "short": 2, "count": 3})
        self.assertEqual(d["liq"]["coverageHours"], 24.0)

    def test_unavailable_and_cached(self):
        calls = []

        def down(path):
            calls.append(path)
            raise OSError("Connection refused")
        with mock.patch.object(cryptodash, "fetch", down):
            d = cryptodash.crypto_overview()
            cryptodash.crypto_overview()  # Fehler 1 Min. gemerkt: keine zweite Abfrage
        self.assertFalse(d["available"])
        self.assertEqual(len(d["errors"]), 2)
        self.assertEqual(len(calls), 2)

    def test_partial(self):
        def half(path):
            if path == "/api/sentiment":
                raise ValueError("kaputt")
            return LIQ
        with mock.patch.object(cryptodash, "fetch", half):
            d = cryptodash.crypto_overview()
        self.assertTrue(d["available"])
        self.assertNotIn("sentiment", d)
        self.assertIn("liq", d)


if __name__ == "__main__":
    unittest.main()
