"""Tests für Kursdaten ohne Netz: Währungsumrechnung, Einordnung in Gruppen, Handelszeiten, Yahoo-Schutz (429),
Cache. Yahoo-Antworten werden durch feste Daten ersetzt.
Aufruf: python3 -m unittest discover -s tests"""
import contextlib
import io
import os
import sys
import tempfile
import time
import unittest
import urllib.error
from unittest import mock

os.environ.setdefault("WATCHLIST_DATA", tempfile.mkdtemp(prefix="headroom-test-market-"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import server  # noqa: E402

UpstreamError = server.UpstreamError


def candle(t, c, vol=0):
    return [t, c * 0.98, c * 1.02, c * 0.97, c, vol]  # Eröffnung, Hoch, Tief, Schluss je aus dem Schluss abgeleitet


# Feste "Yahoo"-Daten: Titel und Wechselkurse je Zeitrahmen
CHARTS = {
    ("AAPL", None): {"currency": "USD", "time": 3000, "price": 120, "dayHigh": 125, "dayLow": 95, "high52": 130,
                     "low52": 50, "changePct": 10.0, "candles": [candle(1000, 100, 5), candle(2000, 110, 7), candle(3000, 120, 9)]},
    ("VOD.L", None): {"currency": "GBp", "time": 1000, "price": 7000, "changePct": 2.0, "candles": [candle(1000, 7000)]},
    ("USDEUR=X", "1d"): {"price": 0.5, "candles": [candle(500, 0.9), candle(1500, 0.8), candle(2500, 0.5)]},
    ("USDEUR=X", "1h"): {"price": 0.6, "candles": [candle(0, 0.7), candle(2000, 0.6)]},
    ("GBPEUR=X", "1d"): {"price": 1.2, "candles": [candle(0, 1.2)]},
    ("GBPEUR=X", "1h"): {"price": 1.2, "candles": [candle(0, 1.2)]},
    ("USDJPY=X", "1d"): {"price": None, "candles": []},  # Yahoo liefert nichts
    ("USDJPY=X", "1h"): {"price": None, "candles": []},
}


def fake_chart(symbol, tf, ext=False):
    data = CHARTS.get((symbol, tf)) or CHARTS.get((symbol, None))
    if data is None:
        raise UpstreamError("Titel nicht gefunden")
    return {**data, "candles": [list(k) for k in data["candles"]]}


class FxTest(unittest.TestCase):
    def setUp(self):
        p = mock.patch.object(server, "chart", side_effect=fake_chart)
        self.chart = p.start()
        self.addCleanup(p.stop)

    def test_each_candle_uses_rate_of_its_time(self):
        d = server.chart_in("AAPL", "1d", False, "EUR")
        # Kerze 1000 → Tageskurs ab 500 (0,9), 2000 → ab 1500 (0,8); die letzte Kerze → aktueller Stundenkurs (0,6)
        self.assertEqual(d["fx"], [0.9, 0.8, 0.6])
        self.assertEqual([round(k[4], 6) for k in d["candles"]], [90, 88, 72])
        self.assertAlmostEqual(d["candles"][0][1], 98 * 0.9)   # Eröffnung ebenso umgerechnet
        self.assertAlmostEqual(d["candles"][0][2], 102 * 0.9)  # Hoch
        self.assertEqual([k[5] for k in d["candles"]], [5, 7, 9])  # Volumen bleibt Stückzahl
        self.assertEqual((d["currency"], d["origCurrency"], d["fxNow"]), ("EUR", "USD", 0.6))

    def test_price_and_header_match_last_candle(self):
        d = server.chart_in("AAPL", "1d", False, "EUR")
        self.assertAlmostEqual(d["price"], 72)
        self.assertAlmostEqual(d["price"], d["candles"][-1][4])
        self.assertAlmostEqual(d["high52"], 78)
        self.assertAlmostEqual(d["dayLow"], 57)

    def test_day_change_includes_fx_change(self):
        # +10 % in USD, Euro-Kurs des Dollars fiel in 24 h von 0,7 auf 0,6
        d = server.chart_in("AAPL", "1d", False, "EUR")
        self.assertAlmostEqual(d["changePct"], (1.1 * 0.6 / 0.7 - 1) * 100)

    def test_same_or_no_currency_unchanged(self):
        for cur in ("USD", ""):
            d = server.chart_in("AAPL", "1d", False, cur)
            self.assertEqual((d["price"], d["currency"]), (120, "USD"))
            self.assertNotIn("fx", d)

    def test_rate_before_series_uses_first_known(self):
        fx = server.FxSeries("USD", "EUR", "1d")
        self.assertEqual(fx.rate(100), 0.9)
        self.assertEqual(fx.rate(10**10), 0.5)
        self.assertEqual(fx.current(), 0.5)

    def test_pence_to_pound_without_fx_request(self):
        d = server.chart_in("VOD.L", "1d", False, "GBP")
        self.assertAlmostEqual(d["price"], 70)
        self.assertAlmostEqual(d["candles"][0][4], 70)
        self.assertAlmostEqual(d["changePct"], 2.0)
        self.assertFalse(any(c.args[0].endswith("=X") for c in self.chart.call_args_list))

    def test_pence_to_euro(self):
        d = server.chart_in("VOD.L", "1d", False, "EUR")
        self.assertAlmostEqual(d["price"], 7000 * 0.01 * 1.2)
        self.assertEqual(d["origCurrency"], "GBp")

    def test_missing_rate_keeps_original_currency(self):
        d = server.chart_in("AAPL", "1d", False, "JPY")
        self.assertEqual((d["price"], d["currency"]), (120, "USD"))
        self.assertIn("Kein Wechselkurs USD/JPY", d["fxError"])
        d = server.chart_in("AAPL", "1d", False, "CHF")  # Wechselkurs-Abfrage scheitert ganz
        self.assertEqual(d["currency"], "USD")
        self.assertIn("fxError", d)

    def test_hourly_rate_missing_falls_back_to_chart_series(self):
        def no_hourly(symbol, tf, ext=False):
            if symbol.endswith("=X") and tf == "1h":
                raise UpstreamError("Yahoo nicht erreichbar")
            return fake_chart(symbol, tf, ext)
        self.chart.side_effect = no_hourly
        d = server.chart_in("AAPL", "1d", False, "EUR")
        self.assertAlmostEqual(d["price"], 120 * 0.5)  # Tageskurs zum Zeitpunkt 3000
        self.assertAlmostEqual(d["changePct"], (1.1 * 0.5 / 0.9 - 1) * 100)

    def test_convert_quote(self):
        q = {"symbol": "AAPL", "price": 120, "changePct": 10.0, "currency": "USD", "time": 3000,
             "spark": [100, 110, 120], "spark_t": [1000, 2000, 3000]}
        out = server.convert_quote(q, "EUR")
        self.assertEqual([round(v, 6) for v in out["spark"]], [90, 88, 72])
        self.assertAlmostEqual(out["price"], 72)
        self.assertEqual((out["fx"], out["currency"], out["origCurrency"]), (0.6, "EUR", "USD"))
        self.assertAlmostEqual(out["changePct"], (1.1 * 0.6 / 0.7 - 1) * 100)
        self.assertIs(server.convert_quote(q, "USD"), q)

    def test_list_quotes_fall_back_to_original_currency(self):
        q = {"symbol": "AAPL", "price": 120, "changePct": 1.0, "currency": "USD", "time": 3000,
             "spark": [120], "spark_t": [3000]}
        fut = {"symbol": "GC=F", "price": 2000, "changePct": 0.5, "currency": "USD", "time": 3000,
               "spark": [2000], "spark_t": [3000]}

        def fake_quote(s, ttl=60):
            if s == "GC=F":
                return fut
            raise UpstreamError("Titel nicht gefunden")

        with mock.patch.object(server, "spark", return_value={"AAPL": q}) as sp, \
                mock.patch.object(server, "quote", side_effect=fake_quote):
            got = {x["symbol"]: x for x in server.quotes(["AAPL", "GC=F", "BAD"], "JPY")["quotes"]}
        self.assertEqual(sp.call_args.args[0], ["AAPL", "BAD"])  # Futures nicht in der Sammelabfrage
        self.assertEqual((got["AAPL"]["price"], got["AAPL"]["currency"]), (120, "USD"))  # kein Kurs → Original
        self.assertEqual(got["GC=F"]["price"], 2000)
        self.assertEqual(got["BAD"], {"symbol": "BAD", "error": "Titel nicht gefunden"})


class ClassifyTest(unittest.TestCase):
    def test_groups(self):
        cases = [
            (("AAPL", "EQUITY", "Technology"), ("Aktien", "Technologie")),
            (("X", "equity", "Space Mining"), ("Aktien", "Space Mining")),
            (("X", "EQUITY", None), ("Aktien", "Ohne Sektor")),
            (("SPY", "ETF"), ("ETFs & Fonds", "")),
            (("VFIAX", "MUTUALFUND"), ("ETFs & Fonds", "")),
            (("^gdaxi", "INDEX"), ("Indizes", "Europa")),
            (("^GSPC", "INDEX"), ("Indizes", "USA")),
            (("^UNBEKANNT", "INDEX"), ("Indizes", "")),
            (("BTC-USD", "CRYPTOCURRENCY"), ("Crypto", "")),
            (("EURUSD=X", "CURRENCY"), ("Devisen", "")),
            (("GC=F", "FUTURE"), ("Rohstoffe", "Edelmetalle")),
            (("cl=f", "future"), ("Rohstoffe", "Energie")),
            (("ES=F", "FUTURE"), ("Indizes", "")),
            (("ZN=F", "FUTURE"), ("Anleihen", "")),
            (("XYZ=F", "FUTURE"), ("Futures", "")),
            (("X", None), ("Sonstige", "")),
            (("X", "WARRANT"), ("Sonstige", "")),
        ]
        for args, want in cases:
            with self.subTest(args=args):
                self.assertEqual(server.classify(*args), want)

    def test_every_group_is_known(self):
        for (cls, _), _roots in server.FUTURE_GROUPS.items():
            self.assertIn(cls, server.CLASS_ORDER)


class MarketHoursTest(unittest.TestCase):
    TP = {"pre": {"start": 500, "end": 1000}, "regular": {"start": 1000, "end": 2000}, "post": {"start": 2000, "end": 3000}}

    def state(self, now, last):
        return server.market_state({"regularMarketTime": last, "currentTradingPeriod": self.TP}, now=now)

    def test_states(self):
        self.assertEqual(self.state(1500, 1490), "open")
        self.assertEqual(self.state(700, 690), "pre")
        self.assertEqual(self.state(2500, 2490), "post")
        self.assertEqual(self.state(3500, 2990), "closed")
        self.assertEqual(self.state(400, 0), "closed")

    def test_open_but_no_new_price_for_30_min_is_closed(self):
        self.assertEqual(self.state(1999, 1999 - 1801), "closed")
        self.assertEqual(self.state(1999, 1999 - 1799), "open")

    def test_no_trading_period(self):
        self.assertEqual(server.market_state({}, now=1000), "closed")

    def test_mark_extended(self):
        meta = {"tradingPeriods": {"regular": [[{"start": 1000, "end": 2000}], [{"start": 90000, "end": 91000}]]}}
        candles = [[t, 1, 1, 1, 1, 0] for t in (900, 1000, 1999, 2000, 50000, 90500)]
        server.mark_extended(candles, meta)
        self.assertEqual([len(k) == 7 for k in candles], [True, False, False, True, True, False])

    def test_mark_extended_skips_24h_markets_and_missing_data(self):
        for meta in ({"tradingPeriods": {"regular": [[{"start": 0, "end": 86400}]]}}, {}, {"tradingPeriods": []}):
            candles = [[t, 1, 1, 1, 1, 0] for t in (100, 50000)]
            server.mark_extended(candles, meta)
            self.assertTrue(all(len(k) == 6 for k in candles), meta)

    def test_crypto_change_since_daily_close(self):
        self.assertAlmostEqual(server.crypto_change({"regularMarketPrice": 110, "previousClose": 100}), 10)
        self.assertEqual(server.crypto_change({"regularMarketPrice": 110, "regularMarketChangePercent": 3}), 3)


class RateGuardTest(unittest.TestCase):
    def setUp(self):
        self.g = server.RateGuard()
        out = contextlib.redirect_stdout(io.StringIO())
        out.__enter__()
        self.addCleanup(out.__exit__, None, None, None)

    def test_pause_after_429_and_doubling_up_to_15_min(self):
        self.g.check()
        self.g.limited()
        self.assertAlmostEqual(self.g.until - time.time(), 60, delta=2)
        with self.assertRaisesRegex(UpstreamError, "Pause bis"):
            self.g.check()
        for want in (120, 240, 480, 900, 900):
            self.g.limited()
            self.assertAlmostEqual(self.g.until - time.time(), want, delta=2)

    def test_success_resets_only_after_pause(self):
        self.g.limited()
        self.g.limited()
        self.g.ok()  # noch in der Pause: zählt nicht
        self.assertEqual(self.g.backoff, 240)
        self.g.until = 0
        self.g.ok()
        self.assertEqual(self.g.backoff, 60)
        self.g.check()

    def test_status_counts_last_hour(self):
        for _ in range(3):
            self.g.hit()
        self.g.sent[0] -= 3601
        self.assertEqual(self.g.status(), {"requestsLastHour": 2, "cooldownUntil": None})
        self.g.limited()
        self.assertIsNotNone(self.g.status()["cooldownUntil"])


class YahooTest(unittest.TestCase):
    def setUp(self):
        for p in (mock.patch.object(server, "guard", server.RateGuard()),
                  contextlib.redirect_stdout(io.StringIO())):
            p.__enter__()
            self.addCleanup(p.__exit__, None, None, None)

    def http_error(self, code):
        e = urllib.error.HTTPError("https://x", code, "x", {}, io.BytesIO(b"{}"))
        self.addCleanup(e.close)
        return e

    @staticmethod
    def response(body):
        r = mock.MagicMock()
        r.__enter__.return_value.read.return_value = body
        return r

    def test_429_pauses_and_skips_second_host(self):
        with mock.patch("urllib.request.urlopen", side_effect=self.http_error(429)) as op:
            with self.assertRaisesRegex(UpstreamError, "Yahoo-Limit"):
                server.yahoo("/v8/finance/chart/AAPL", {})
            self.assertEqual(op.call_count, 1)
            with self.assertRaisesRegex(UpstreamError, "Pause bis"):
                server.yahoo("/v8/finance/chart/AAPL", {})
            self.assertEqual(op.call_count, 1)  # während der Pause gar keine Anfrage

    def test_second_host_after_server_error(self):
        with mock.patch("urllib.request.urlopen", side_effect=[self.http_error(500), self.response(b'{"ok": 1}')]) as op:
            self.assertEqual(server.yahoo("/v8/finance/chart/AAPL", {"a": "b"}), {"ok": 1})
        hosts = [c.args[0].full_url.split("/v8")[0] for c in op.call_args_list]
        self.assertEqual(hosts, list(server.YAHOO_HOSTS))

    def test_network_error_on_both_hosts(self):
        with mock.patch("urllib.request.urlopen", side_effect=urllib.error.URLError("weg")):
            with self.assertRaisesRegex(UpstreamError, "nicht erreichbar"):
                server.yahoo("/v8/finance/chart/AAPL", {})


class CacheTest(unittest.TestCase):
    def fail(self):
        raise UpstreamError("Yahoo nicht erreichbar")

    def test_stale_value_when_yahoo_fails(self):
        key = ("test", time.time())
        self.assertEqual(server.cached(key, 60, lambda: 1), 1)
        self.assertEqual(server.cached(key, 60, self.fail), 1)  # noch frisch
        self.assertEqual(server.cached(key, 0, self.fail), 1)   # abgelaufen, aber besser als nichts
        self.assertEqual(server.cached(key, 0, lambda: 2), 2)   # wieder erreichbar → neuer Wert

    def test_no_value_at_all_raises(self):
        with self.assertRaises(UpstreamError):
            server.cached(("test-leer", time.time()), 60, self.fail)


if __name__ == "__main__":
    unittest.main()
