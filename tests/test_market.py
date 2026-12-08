"""Tests für Kursdaten ohne Netz: Währungsumrechnung, Einordnung in Gruppen, Handelszeiten, Yahoo-Schutz (429),
Cache. Yahoo-Antworten werden durch feste Daten ersetzt.
Aufruf: python3 -m unittest discover -s tests"""
import contextlib
import io
import os
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
from unittest import mock

os.environ.setdefault("WATCHLIST_DATA", tempfile.mkdtemp(prefix="headroom-test-market-"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from headroom import assets, cache, fx, market, yahoo

UpstreamError = yahoo.UpstreamError


def candle(t, c, vol=0):
    return [t, c * 0.98, c * 1.02, c * 0.97, c, vol]  # Eröffnung, Hoch, Tief, Schluss je aus dem Schluss abgeleitet


# Feste "Yahoo"-Daten: Titel und Wechselkurse je Zeitrahmen
CHARTS = {
    ("AAPL", None): {"currency": "USD", "time": 3000, "price": 120, "dayHigh": 125, "dayLow": 95, "high52": 130,
                     "low52": 50, "changePct": 10.0, "candles": [candle(1000, 100, 5), candle(2000, 110, 7), candle(3000, 120, 9)]},
    ("^VIX", None): {"currency": "USD", "time": 3000, "price": 21, "changePct": 5.0, "candles": [candle(3000, 21)]},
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
        p = mock.patch.object(fx, "chart", side_effect=fake_chart)
        self.chart = p.start()
        self.addCleanup(p.stop)

    def test_each_candle_uses_rate_of_its_time(self):
        d = fx.chart_in("AAPL", "1d", False, "EUR")
        # Kerze 1000 → Tageskurs ab 500 (0,9), 2000 → ab 1500 (0,8); die letzte Kerze → aktueller Stundenkurs (0,6)
        self.assertEqual(d["fx"], [0.9, 0.8, 0.6])
        self.assertEqual([round(k[4], 6) for k in d["candles"]], [90, 88, 72])
        self.assertAlmostEqual(d["candles"][0][1], 98 * 0.9)   # Eröffnung ebenso umgerechnet
        self.assertAlmostEqual(d["candles"][0][2], 102 * 0.9)  # Hoch
        self.assertEqual([k[5] for k in d["candles"]], [5, 7, 9])  # Volumen bleibt Stückzahl
        self.assertEqual((d["currency"], d["origCurrency"], d["fxNow"]), ("EUR", "USD", 0.6))

    def test_price_and_header_match_last_candle(self):
        d = fx.chart_in("AAPL", "1d", False, "EUR")
        self.assertAlmostEqual(d["price"], 72)
        self.assertAlmostEqual(d["price"], d["candles"][-1][4])
        self.assertAlmostEqual(d["high52"], 78)
        self.assertAlmostEqual(d["dayLow"], 57)

    def test_day_change_includes_fx_change(self):
        # +10 % in USD, Euro-Kurs des Dollars fiel in 24 h von 0,7 auf 0,6
        d = fx.chart_in("AAPL", "1d", False, "EUR")
        self.assertAlmostEqual(d["changePct"], (1.1 * 0.6 / 0.7 - 1) * 100)

    def test_same_or_no_currency_unchanged(self):
        for cur in ("USD", ""):
            d = fx.chart_in("AAPL", "1d", False, cur)
            self.assertEqual((d["price"], d["currency"]), (120, "USD"))
            self.assertNotIn("fx", d)

    def test_rate_before_series_uses_first_known(self):
        series = fx.FxSeries("USD", "EUR", "1d")
        self.assertEqual(series.rate(100), 0.9)
        self.assertEqual(series.rate(10**10), 0.5)
        self.assertEqual(series.current(), 0.5)

    def test_pence_to_pound_without_fx_request(self):
        d = fx.chart_in("VOD.L", "1d", False, "GBP")
        self.assertAlmostEqual(d["price"], 70)
        self.assertAlmostEqual(d["candles"][0][4], 70)
        self.assertAlmostEqual(d["changePct"], 2.0)
        self.assertFalse(any(c.args[0].endswith("=X") for c in self.chart.call_args_list))

    def test_pence_to_euro(self):
        d = fx.chart_in("VOD.L", "1d", False, "EUR")
        self.assertAlmostEqual(d["price"], 7000 * 0.01 * 1.2)
        self.assertEqual(d["origCurrency"], "GBp")

    def test_missing_rate_keeps_original_currency(self):
        d = fx.chart_in("AAPL", "1d", False, "JPY")
        self.assertEqual((d["price"], d["currency"]), (120, "USD"))
        self.assertIn("Kein Wechselkurs USD/JPY", d["fxError"])
        d = fx.chart_in("AAPL", "1d", False, "CHF")  # Wechselkurs-Abfrage scheitert ganz
        self.assertEqual(d["currency"], "USD")
        self.assertIn("fxError", d)

    def test_hourly_rate_missing_falls_back_to_chart_series(self):
        def no_hourly(symbol, tf, ext=False):
            if symbol.endswith("=X") and tf == "1h":
                raise UpstreamError("Yahoo nicht erreichbar")
            return fake_chart(symbol, tf, ext)
        self.chart.side_effect = no_hourly
        d = fx.chart_in("AAPL", "1d", False, "EUR")
        self.assertAlmostEqual(d["price"], 120 * 0.5)  # Tageskurs zum Zeitpunkt 3000
        self.assertAlmostEqual(d["changePct"], (1.1 * 0.5 / 0.9 - 1) * 100)

    def test_convert_quote(self):
        q = {"symbol": "AAPL", "price": 120, "changePct": 10.0, "currency": "USD", "time": 3000,
             "spark": [100, 110, 120], "spark_t": [1000, 2000, 3000]}
        out = fx.convert_quote(q, "EUR")
        self.assertEqual([round(v, 6) for v in out["spark"]], [90, 88, 72])
        self.assertAlmostEqual(out["price"], 72)
        self.assertEqual((out["fx"], out["currency"], out["origCurrency"]), (0.6, "EUR", "USD"))
        self.assertAlmostEqual(out["changePct"], (1.1 * 0.6 / 0.7 - 1) * 100)
        self.assertIs(fx.convert_quote(q, "USD"), q)

    def test_list_quotes_fall_back_to_original_currency(self):
        q = {"symbol": "AAPL", "price": 120, "changePct": 1.0, "currency": "USD", "time": 3000,
             "spark": [120], "spark_t": [3000]}
        fut = {"symbol": "GC=F", "price": 2000, "changePct": 0.5, "currency": "USD", "time": 3000,
               "spark": [2000], "spark_t": [3000]}

        def fake_quote(s, ttl=60):
            if s == "GC=F":
                return fut
            raise UpstreamError("Titel nicht gefunden")

        with mock.patch.object(fx, "spark", return_value={"AAPL": q}) as sp, \
                mock.patch.object(fx, "quote", side_effect=fake_quote):
            got = {x["symbol"]: x for x in fx.quotes(["AAPL", "GC=F", "BAD"], "JPY")["quotes"]}
        self.assertEqual(sp.call_args.args[0], ["AAPL", "BAD"])  # Futures nicht in der Sammelabfrage
        self.assertEqual((got["AAPL"]["price"], got["AAPL"]["currency"]), (120, "USD"))  # kein Kurs → Original
        self.assertEqual(got["GC=F"]["price"], 2000)
        self.assertEqual(got["BAD"], {"symbol": "BAD", "error": "Titel nicht gefunden"})


    def test_volatility_index_is_never_converted(self):
        d = fx.chart_in("^VIX", "1d", False, "EUR")  # Punkte, kein Preis: 21 bleibt 21, ohne Währungszeichen
        self.assertEqual((d["price"], d["candles"][-1][4], d["currency"]), (21, 21, ""))
        self.assertNotIn("origCurrency", d)
        q = {"symbol": "^VIX", "price": 21, "changePct": 5.0, "currency": "USD", "time": 3000, "spark": [21], "spark_t": [3000]}
        with mock.patch.object(fx, "spark", return_value={"^VIX": q}):
            got = fx.quotes(["^VIX"], "EUR")["quotes"][0]
        self.assertEqual((got["price"], got["changePct"], got["currency"]), (21, 5.0, ""))


class FourHourTest(unittest.TestCase):
    """4h-Kerzen aus Stundenkerzen: Blöcke ab der ersten Kerze des Börsentags, OHLC und Volumen zusammengefasst."""
    H = 3600

    def agg(self, candles, gmt=0):
        return market.aggregate_hours({"gmtoffset": gmt, "interval": "1h", "candles": candles}, 4)

    def test_crypto_blocks_start_at_midnight_utc(self):
        day = 20000 * 86400
        hours = [[day + i * self.H, 10 + i, 20 + i, 5 + i, 11 + i, 1] for i in range(10)]  # 00:00 … 09:00
        hours.append([day + 9 * self.H + 1260, 19, 40, 1, 21, 1])  # laufende Kerze mit krummer Zeit (09:21)
        out = self.agg(hours)["candles"]
        self.assertEqual([c[0] for c in out], [day, day + 4 * self.H, day + 8 * self.H])
        self.assertEqual(out[0], [day, 10, 23, 5, 14, 4])  # Eröffnung der ersten, Hoch/Tief über alle, Schluss der letzten
        self.assertEqual(out[2], [day + 8 * self.H, 18, 40, 1, 21, 3])

    def test_stock_blocks_follow_session_start(self):
        ny, day = -5 * self.H, 20000 * 86400
        start = day + 14 * self.H + 1800  # 9:30 New York = 14:30 UTC
        hours = [[start + i * self.H, 1, 2, 0.5, 1.5, 1] for i in range(7)]  # 9:30 … 15:30
        hours += [[start + 86400 + i * self.H, 1, 2, 0.5, 1.5, 1] for i in range(2)]  # nächster Tag
        out = self.agg(hours, ny)["candles"]
        self.assertEqual([c[0] for c in out], [start, start + 4 * self.H, start + 86400])
        self.assertEqual([c[5] for c in out], [4, 3, 2])

    def test_extended_flag_only_when_all_hours_outside(self):
        day = 20000 * 86400
        hours = [[day + i * self.H, 1, 1, 1, 1, 0, 1] for i in range(4)]
        hours += [[day + (4 + i) * self.H, 1, 1, 1, 1, 0] + ([1] if i else []) for i in range(4)]
        out = self.agg(hours)["candles"]
        self.assertEqual([len(c) for c in out], [7, 6])

    def test_chart_4h_uses_hourly_data(self):
        day = 20000 * 86400
        hourly = {"gmtoffset": 0, "interval": "1h", "intraday": True, "candles": [[day + i * self.H, 1, 1, 1, 1, 1] for i in range(8)]}
        cache.cache.data.clear()
        real = market.chart
        with mock.patch.object(market, "chart", side_effect=lambda s, tf, ext=False: hourly if tf == "1h" else real(s, tf, ext)):
            d = market.chart("BTC-USD", "4h")
        self.assertEqual((d["interval"], len(d["candles"]), d["intraday"]), ("4h", 2, True))


class FactsTest(unittest.TestCase):
    """Kennzahlen unter dem Chart: Dividendenrendite aus den Dividenden der letzten 12 Monate, KGV und
    Marktkapitalisierung aus Yahoos Zeitreihen; fehlende Werte fallen einfach weg."""
    NOW = 1_800_000_000

    def run_facts(self, chart, fund=None, cur="", fund_error=False):
        def fake_fund(sym):
            if fund_error:
                raise UpstreamError("weg")
            return fund or {}
        rates = {("GBP", "EUR"): 1.2}
        with mock.patch.object(fx, "chart", return_value={"time": self.NOW, **chart}), \
             mock.patch.object(fx, "fundamentals", side_effect=fake_fund), \
             mock.patch.object(fx, "FxSeries", side_effect=lambda s, d, tf: mock.Mock(current=lambda: rates[(s, d)])):
            return fx.facts_in("X", cur)

    def test_dividend_yield_counts_only_last_twelve_months(self):
        divs = [[self.NOW - 400 * 86400, 5.0], [self.NOW - 200 * 86400, 1.0], [self.NOW - 20 * 86400, 1.5]]
        f = self.run_facts({"type": "EQUITY", "price": 50, "currency": "USD", "dividends": divs})
        self.assertAlmostEqual(f["divYield"], 5.0)

    def test_pence_dividends_match_pence_price(self):
        f = self.run_facts({"type": "EQUITY", "price": 104.65, "currency": "GBp", "dividends": [[self.NOW - 86400, 3.9]]},
                           {"marketCap": 23.8e9, "marketCapCurrency": "GBP"})
        self.assertAlmostEqual(f["divYield"], 3.9 / 104.65 * 100)
        self.assertEqual((f["marketCap"], f["marketCapCurrency"]), (23.8e9, "GBP"))

    def test_market_cap_converted_to_view_currency(self):
        f = self.run_facts({"type": "EQUITY", "price": 1, "currency": "GBp"}, {"marketCap": 10e9, "marketCapCurrency": "GBP", "pe": 12.5}, cur="EUR")
        self.assertEqual((f["marketCap"], f["marketCapCurrency"], f["pe"]), (12e9, "EUR", 12.5))

    def test_negative_pe_and_missing_fundamentals_are_left_out(self):
        self.assertNotIn("pe", self.run_facts({"type": "EQUITY", "price": 1}, {"pe": -3}))
        f = self.run_facts({"type": "EQUITY", "price": 1}, fund_error=True)
        self.assertEqual(f, {"symbol": "X", "divYield": 0.0})

    def test_crypto_and_index_get_no_yield_or_pe(self):
        for typ in ("CRYPTOCURRENCY", "INDEX"):
            self.assertEqual(self.run_facts({"type": typ, "price": 100}, {"pe": 10, "marketCap": 1}), {"symbol": "X"})


class FundamentalsTest(unittest.TestCase):
    def test_takes_latest_value_of_each_series(self):
        raw = {"timeseries": {"result": [
            {"meta": {"type": ["trailingMarketCap"]}, "trailingMarketCap": [
                {"asOfDate": "2026-11-27", "currencyCode": "USD", "reportedValue": {"raw": 3.4e12}},
                None, {"asOfDate": "2026-11-20", "currencyCode": "USD", "reportedValue": {"raw": 3.1e12}}]},
            {"meta": {"type": ["trailingPeRatio"]}, "trailingPeRatio": [{"asOfDate": "2026-11-27", "reportedValue": {"raw": 13.85}}]},
            {"meta": {"type": ["trailingPeRatio"]}},
        ]}}
        cache.cache.data.clear()
        with mock.patch.object(market, "yahoo", return_value=raw):
            f = market.fundamentals("GOOGL")
        self.assertEqual(f, {"marketCap": 3.4e12, "marketCapCurrency": "USD", "asOf": "2026-11-27", "pe": 13.85})


class SearchTest(unittest.TestCase):
    """market.search mit fester Yahoo-Antwort: Beschriftung auf Deutsch, Gruppe, unbekannte Typen fallen weg."""

    RAW = {"quotes": [
        {"symbol": "AAPL", "quoteType": "EQUITY", "longname": "Apple Inc. ", "exchDisp": "NASDAQ",
         "sector": "Technology", "industryDisp": "Consumer Electronics"},
        {"symbol": "^GDAXI", "quoteType": "INDEX", "shortname": "DAX", "exchange": "GER"},
        {"symbol": "BTC-USD", "quoteType": "CRYPTOCURRENCY", "shortname": "Bitcoin USD"},
        {"symbol": "XYZ", "quoteType": "OPTION"},  # unbekannter Typ → nicht in der Liste
        {"quoteType": "EQUITY"},                   # ohne Symbol → nicht in der Liste
    ]}

    def search(self, q):
        cache.cache.data.clear()
        with mock.patch.object(market, "yahoo", return_value=self.RAW) as y:
            res = market.search(q)
        y.assert_called_once()
        return res

    def test_results_are_labelled_and_grouped(self):
        res = self.search("apple")
        self.assertEqual(res["query"], "apple")
        self.assertEqual([r["symbol"] for r in res["results"]], ["AAPL", "^GDAXI", "BTC-USD"])
        apple = res["results"][0]
        self.assertEqual(apple["name"], "Apple Inc.")
        self.assertEqual(apple["typeLabel"], assets.TYPE_DE["EQUITY"])
        self.assertEqual(apple["sector"], assets.SECTOR_DE["Technology"])
        self.assertEqual((apple["cls"], apple["exchange"]), ("Aktien", "NASDAQ"))
        self.assertEqual(res["results"][1]["cls"], "Indizes")
        self.assertEqual(res["results"][2]["cls"], "Crypto")

    def test_answer_is_cached_per_query(self):
        self.search("dax")
        with mock.patch.object(market, "yahoo") as y:
            market.search("DAX")
        y.assert_not_called()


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
                self.assertEqual(assets.classify(*args), want)

    def test_every_group_is_known(self):
        for (cls, _), _roots in assets.FUTURE_GROUPS.items():
            self.assertIn(cls, assets.CLASS_ORDER)


TP = {"pre": {"start": 500, "end": 1000}, "regular": {"start": 1000, "end": 2000}, "post": {"start": 2000, "end": 3000}}


class MarketHoursTest(unittest.TestCase):

    def state(self, now, last):
        return market.market_state({"regularMarketTime": last, "currentTradingPeriod": TP}, now=now)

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
        self.assertEqual(market.market_state({}, now=1000), "closed")

    def test_mark_extended(self):
        meta = {"tradingPeriods": {"regular": [[{"start": 1000, "end": 2000}], [{"start": 90000, "end": 91000}]]}}
        candles = [[t, 1, 1, 1, 1, 0] for t in (900, 1000, 1999, 2000, 50000, 90500)]
        market.mark_extended(candles, meta)
        self.assertEqual([len(k) == 7 for k in candles], [True, False, False, True, True, False])

    def test_mark_extended_skips_24h_markets_and_missing_data(self):
        for meta in ({"tradingPeriods": {"regular": [[{"start": 0, "end": 86400}]]}}, {}, {"tradingPeriods": []}):
            candles = [[t, 1, 1, 1, 1, 0] for t in (100, 50000)]
            market.mark_extended(candles, meta)
            self.assertTrue(all(len(k) == 6 for k in candles), meta)

    def test_crypto_change_since_daily_close(self):
        self.assertAlmostEqual(market.crypto_change({"regularMarketPrice": 110, "previousClose": 100}), 10)
        self.assertEqual(market.crypto_change({"regularMarketPrice": 110, "regularMarketChangePercent": 3}), 3)


class RateGuardTest(unittest.TestCase):
    def setUp(self):
        self.g = yahoo.RateGuard()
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
        for p in (mock.patch.object(yahoo, "guard", yahoo.RateGuard()),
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
                yahoo.yahoo("/v8/finance/chart/AAPL", {})
            self.assertEqual(op.call_count, 1)
            with self.assertRaisesRegex(UpstreamError, "Pause bis"):
                yahoo.yahoo("/v8/finance/chart/AAPL", {})
            self.assertEqual(op.call_count, 1)  # während der Pause gar keine Anfrage

    def test_second_host_after_server_error(self):
        with mock.patch("urllib.request.urlopen", side_effect=[self.http_error(500), self.response(b'{"ok": 1}')]) as op:
            self.assertEqual(yahoo.yahoo("/v8/finance/chart/AAPL", {"a": "b"}), {"ok": 1})
        hosts = [c.args[0].full_url.split("/v8")[0] for c in op.call_args_list]
        self.assertEqual(hosts, list(yahoo.YAHOO_HOSTS))

    def test_network_error_on_both_hosts(self):
        with mock.patch("urllib.request.urlopen", side_effect=urllib.error.URLError("weg")), self.assertRaisesRegex(UpstreamError, "nicht erreichbar"):
            yahoo.yahoo("/v8/finance/chart/AAPL", {})


class CacheTest(unittest.TestCase):
    def fail(self):
        raise UpstreamError("Yahoo nicht erreichbar")

    def test_stale_value_when_yahoo_fails(self):
        key = ("test", time.time())
        self.assertEqual(cache.cached(key, 60, lambda: 1), 1)
        self.assertEqual(cache.cached(key, 60, self.fail), 1)  # noch frisch
        self.assertEqual(cache.cached(key, 0, self.fail), 1)   # abgelaufen, aber besser als nichts
        self.assertEqual(cache.cached(key, 0, lambda: 2), 2)   # wieder erreichbar → neuer Wert

    def test_no_value_at_all_raises(self):
        with self.assertRaises(UpstreamError):
            cache.cached(("test-leer", time.time()), 60, self.fail)


class PersistentCacheTest(unittest.TestCase):
    """SQLite-Zwischenspeicher und stale-while-revalidate."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "cache.sqlite")

    def tearDown(self):
        cache.SWR = False
        self.dir.cleanup()

    def test_survives_restart(self):
        c = cache.TTLCache()
        c.open_db(self.path)
        c.set(("chart", "AAPL", "1d", False), {"candles": [[1, 2.5]], "currency": "USD"})
        c2 = cache.TTLCache()  # „Neustart“: leerer Arbeitsspeicher, gleiche Datei
        c2.open_db(self.path)
        self.assertEqual(c2.stale(("chart", "AAPL", "1d", False)), {"candles": [[1, 2.5]], "currency": "USD"})
        self.assertIsNotNone(c2.get(("chart", "AAPL", "1d", False), 60))

    def test_old_rows_are_dropped(self):
        c = cache.TTLCache()
        c.open_db(self.path)
        c.set(("quote", "X"), {"price": 1})
        c.db.execute("UPDATE cache SET t = t - 8 * 86400")
        c2 = cache.TTLCache()
        c2.open_db(self.path)
        self.assertIsNone(c2.stale(("quote", "X")))

    def test_stale_while_revalidate(self):
        cache.enable_swr(workers=1)
        key = ("test-swr", time.time())
        cache.cached(key, 60, lambda: 1)
        done = threading.Event()

        def slow():
            done.wait(2)
            return 2
        self.assertEqual(cache.cached(key, 0, slow), 1)  # sofort der alte Wert, Yahoo im Hintergrund
        done.set()
        for _ in range(100):
            if cache.cache.stale(key) == 2:
                break
            time.sleep(0.01)
        self.assertEqual(cache.cache.stale(key), 2)

    def test_fresh_only_waits_for_yahoo(self):
        cache.enable_swr(workers=1)
        key = ("test-fresh", time.time())
        cache.cached(key, 60, lambda: 1)
        with cache.fresh_only():
            self.assertEqual(cache.cached(key, 0, lambda: 2), 2)
        self.assertEqual(cache.cached(key, 0, lambda: 3, swr=False), 3)


if __name__ == "__main__":
    unittest.main()
