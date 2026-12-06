"""Depot-Übersicht: Werte in Euro, Einstand je Währung, Verlauf mit Lücken (ohne Netz, Kurse ersetzt)."""

import os
import sys
import tempfile
import unittest
from unittest import mock

os.environ.setdefault("WATCHLIST_DATA", tempfile.mkdtemp(prefix="headroom-test-"))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from headroom import portfolio, storage, userdata  # noqa: E402
from headroom.market import UpstreamError  # noqa: E402

U = "pftester"
DAY = 86400
T0 = 1_780_000_000 - 1_780_000_000 % DAY  # Mitternacht UTC, in den letzten 5 Jahren relativ zu „jetzt“ unten


def candles(closes, start=T0):
    return [[start + i * DAY + 14 * 3600, c, c, c, c, 0] for i, c in enumerate(closes)]


CHARTS = {
    # US-Aktie in USD, umgerechnet zu 0,5 € je $ (wie chart_in: Kerzen schon in Euro, fxNow = Faktor heute)
    "AAPL": {"currency": "EUR", "origCurrency": "USD", "fxNow": 0.5, "type": "EQUITY", "name": "Apple",
             "price": 60.0, "changePct": 20.0, "candles": candles([40, 50, 60])},
    # Crypto erst ab Tag 2 (Lücke davor), in Euro gehandelt
    "BTC-EUR": {"currency": "EUR", "type": "CRYPTOCURRENCY", "name": "Bitcoin", "price": 100.0, "changePct": None,
                "candles": candles([90, 100], T0 + DAY)},
}


def fake_chart(sym, tf, ext, cur):
    if sym not in CHARTS:
        raise UpstreamError("Keine Kursdaten")
    return CHARTS[sym]


def fake_quotes(syms, cur):
    # Liste kennt nur AAPL (BTC fällt auf die Kerzen zurück); Kurs und Tagesänderung wie im Chart
    return {"quotes": [{"symbol": "AAPL", "currency": "EUR", "origCurrency": "USD", "fx": 0.5, "price": 60.0, "changePct": 20.0},
                       {"symbol": "BTC-EUR", "error": "Keine Kursdaten"}]}


class PortfolioTest(unittest.TestCase):
    def setUp(self):
        import shutil
        shutil.rmtree(storage.user_dir(U), ignore_errors=True)
        userdata.positions_action({"symbol": "AAPL", "qty": 10, "price": 80, "currency": "USD"}, U)  # 80 $ = 40 €
        userdata.positions_action({"symbol": "BTC-EUR", "qty": 2, "price": 120, "currency": "EUR"}, U)
        userdata.positions_action({"symbol": "GONE", "qty": 1, "price": 1}, U)
        for name, fn in (("chart_in", fake_chart), ("quotes", fake_quotes)):
            p = mock.patch.object(portfolio, name, fn)
            p.start()
            self.addCleanup(p.stop)
        t = mock.patch.object(portfolio.time, "time", return_value=T0 + 3 * DAY)
        t.start()
        self.addCleanup(t.stop)

    def test_totals_in_euro(self):
        d = portfolio.portfolio(U)
        self.assertAlmostEqual(d["total"], 10 * 60 + 2 * 100)
        self.assertAlmostEqual(d["cost"], 10 * 40 + 2 * 120)  # USD-Einstand zum heutigen Kurs, Euro-Einstand wie er ist
        self.assertAlmostEqual(d["pnl"], 800 - 640)
        self.assertEqual([r["symbol"] for r in d["positions"]], ["AAPL", "BTC-EUR"])  # nach Wert sortiert
        self.assertAlmostEqual(sum(r["weight"] for r in d["positions"]), 100)
        self.assertEqual(d["missing"][0]["symbol"], "GONE")
        aapl = d["positions"][0]
        self.assertEqual((aapl["entry"], aapl["entryCurrency"], aapl["cost"]), (80, "USD", 40))  # wie eingetragen + in Euro

    def test_day_change_only_from_known(self):
        d = portfolio.portfolio(U)
        self.assertAlmostEqual(d["dayChange"], 600 - 600 / 1.2)  # BTC ohne Tagesänderung zählt nicht mit
        self.assertAlmostEqual(d["dayChangePct"], 20.0)

    def test_class_from_list_or_classify(self):
        userdata.favorites_action({"action": "createList", "name": "Depot"}, U)
        lst = userdata.load_favs(U)["lists"][-1]["id"]
        userdata.favorites_action({"action": "add", "list": lst, "symbol": "AAPL", "name": "Apple", "type": "EQUITY",
                                   "cls": "Aktien", "sub": "Technologie"}, U)
        rows = {r["symbol"]: r for r in portfolio.portfolio(U)["positions"]}
        self.assertEqual((rows["AAPL"]["cls"], rows["AAPL"]["sub"]), ("Aktien", "Technologie"))
        self.assertEqual(rows["BTC-EUR"]["cls"], "Crypto")

    def test_history_fills_gaps(self):
        d = portfolio.portfolio(U)
        vals = [v for _, v in d["history"]]
        # Tag 0: BTC noch ohne Kurs → zählt mit seinem ersten Kurs (90); letzter Punkt = heutiger Gesamtwert
        self.assertEqual(vals, [10 * 40 + 2 * 90, 10 * 50 + 2 * 90, 800])
        self.assertEqual(d["fullFrom"], d["history"][1][0])

    def test_period_change_per_position(self):
        # „heute“ = Tag 3; Kerzen an Tag 0–2 (AAPL 40, 50, 60) bzw. Tag 1–2 (BTC 90, 100)
        with mock.patch.object(portfolio, "period_starts", return_value={"1W": portfolio.day_of(T0 + DAY), "1M": portfolio.day_of(T0 - DAY)}):
            rows = {r["symbol"]: r for r in portfolio.portfolio(U)["positions"]}
        self.assertAlmostEqual(rows["AAPL"]["perf"]["1W"]["pct"], 20.0)  # 50 → 60
        self.assertAlmostEqual(rows["AAPL"]["perf"]["1W"]["abs"], 10 * 10)
        self.assertAlmostEqual(rows["BTC-EUR"]["perf"]["1W"]["pct"], (100 / 90 - 1) * 100)
        self.assertIsNone(rows["AAPL"]["perf"]["1M"])  # Verlauf reicht nicht so weit zurück

    def test_period_starts(self):
        self.assertEqual(portfolio.period_starts("2026-03-31"), {"1W": "2026-03-24", "1M": "2026-02-28"})
        self.assertEqual(portfolio.period_starts("2026-01-15"), {"1W": "2026-01-08", "1M": "2025-12-15"})

    def test_list_quote_wins(self):
        with mock.patch.object(portfolio, "quotes", lambda s, c: {"quotes": [
                {"symbol": "AAPL", "currency": "EUR", "origCurrency": "USD", "fx": 0.4, "price": 70.0, "changePct": -1.0}]}):
            rows = {r["symbol"]: r for r in portfolio.portfolio(U)["positions"]}
        self.assertAlmostEqual(rows["AAPL"]["value"], 700)
        self.assertAlmostEqual(rows["AAPL"]["cost"], 80 * 0.4)  # Einstand in USD zum Kurs der Liste
        self.assertEqual(rows["AAPL"]["changePct"], -1.0)

    def test_no_positions(self):
        for s in ("AAPL", "BTC-EUR", "GONE"):
            userdata.positions_action({"symbol": s, "remove": True}, U)
        d = portfolio.portfolio(U)
        self.assertEqual((d["total"], d["positions"], d["history"], d["pnlPct"]), (0, [], [], None))


if __name__ == "__main__":
    unittest.main()
