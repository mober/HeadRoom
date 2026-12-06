"""Tests für Kursalarme und die Telegram-Verbindung (ohne Netz: Kurse und Telegram werden ersetzt).
Aufruf: python3 -m unittest discover -s tests"""
import os
import shutil
import sys
import tempfile
import time
import unittest

TMP = tempfile.mkdtemp(prefix="headroom-test-alerts-")
os.environ["WATCHLIST_DATA"] = TMP
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from headroom import alerts, cache, config, drawings, fx, market, storage, telegram, transfer, userdata

U = "anna"


def act(price_now=100.0, **body):
    return alerts.alerts_action(body, U, price_of=lambda s: price_now)


class AlertsTest(unittest.TestCase):
    def setUp(self):
        shutil.rmtree(os.path.join(config.DATA, "users"), ignore_errors=True)
        os.makedirs(storage.user_dir(U))

    def test_direction_from_current_price(self):
        up = act(action="add", symbol="SAP.DE", price=120, currency="eur")["alerts"][-1]
        down = act(action="add", symbol="SAP.DE", price="80.5")["alerts"][-1]
        self.assertEqual((up["dir"], down["dir"], down["price"], up["currency"]), ("above", "below", 80.5, "EUR"))
        self.assertTrue(up["active"])

    def test_invalid_input(self):
        for bad in ({"symbol": "SAP.DE", "price": 0}, {"symbol": "SAP.DE", "price": "x"}, {"symbol": "SAP.DE", "price": float("nan")},
                    {"symbol": "bad symbol!", "price": 10}, {"symbol": "SAP.DE"}):
            with self.assertRaises(ValueError, msg=bad):
                act(action="add", **bad)
        with self.assertRaises(ValueError):  # ohne aktuellen Kurs und ohne Richtung
            alerts.alerts_action({"action": "add", "symbol": "SAP.DE", "price": 10}, U, price_of=lambda s: None)
        with self.assertRaises(ValueError):
            act(action="remove", id="nope")

    def test_check_triggers_once_and_rearm(self):
        a = act(action="add", symbol="SAP.DE", name="SAP SE", price=110, currency="EUR", note="Gewinne mitnehmen")["alerts"][0]
        b = act(action="add", symbol="BTC-USD", price=50)["alerts"][1]
        sent = []
        quotes = {"SAP.DE": 111.2, "BTC-USD": 60}
        fetch = lambda syms: [{"symbol": s, "price": quotes[s], "changePct": 1.5} for s in syms]
        n = alerts.check_alerts(fetch_quotes=fetch, send=lambda user, text: sent.append((user, text)))
        self.assertEqual(n, 1)
        self.assertEqual(sent[0][0], U)
        self.assertIn("SAP SE (SAP.DE) ist auf 110,00 EUR gestiegen", sent[0][1])
        self.assertIn("Aktuell 111,20 EUR · heute +1,50 %", sent[0][1])
        self.assertIn("Notiz: Gewinne mitnehmen", sent[0][1])
        st = {x["id"]: x for x in alerts.load_alerts(U)}
        self.assertFalse(st[a["id"]]["active"])
        self.assertEqual(st[a["id"]]["hit"], 111.2)
        self.assertTrue(st[b["id"]]["active"])
        # zweite Runde: nicht noch einmal melden
        self.assertEqual(alerts.check_alerts(fetch_quotes=fetch, send=lambda *x: sent.append(x)), 0)
        self.assertEqual(len(sent), 1)
        # wieder scharf: Richtung neu (Kurs jetzt 120 → 110 liegt darunter)
        r = act(price_now=120, action="rearm", id=a["id"])["alerts"]
        again = next(x for x in r if x["id"] == a["id"])
        self.assertEqual((again["active"], again["dir"], again["triggered"]), (True, "below", None))
        # fällt BTC auf 50 → löst aus
        quotes["BTC-USD"] = 49.9
        quotes["SAP.DE"] = 115
        self.assertEqual(alerts.check_alerts(fetch_quotes=fetch, send=lambda *x: sent.append(x)), 1)
        self.assertIn("ist auf 50,00 gefallen", sent[-1][1])

    def test_english_message_and_upstream_error(self):
        storage.write_json(os.path.join(storage.user_dir(U), "prefs.json"), {"lang": "en"})
        act(action="add", symbol="AAPL", price=1234.5, currency="USD")
        sent = []
        n = alerts.check_alerts(fetch_quotes=lambda s: [{"symbol": "AAPL", "price": 1300, "changePct": -0.25}],
                                send=lambda u, t: sent.append(t))
        self.assertEqual(n, 1)
        self.assertIn("rose to 1,234.50 USD", sent[0])
        self.assertIn("Now 1,300.00 USD · today -0.25%", sent[0])

        def boom(s):
            raise market.UpstreamError("down")
        act(action="add", symbol="MSFT", price=1)
        self.assertEqual(alerts.check_alerts(fetch_quotes=boom, send=lambda *x: None), 0)  # kein Absturz

    def test_real_quote_path(self):
        """Ohne Attrappe für quotes(): nur die Yahoo-Sammelabfrage ist ersetzt."""
        orig = fx.spark
        fx.spark = lambda syms: {s: {"symbol": s, "price": 105.0, "changePct": 0.5, "currency": "EUR"} for s in syms}
        try:
            self.assertEqual(alerts.current_price("SAP.DE"), 105.0)
            a = alerts.alerts_action({"action": "add", "symbol": "SAP.DE", "price": 104}, U)["alerts"][0]
            self.assertEqual(a["dir"], "below")  # Richtung aus dem echten Kurspfad
            b = alerts.alerts_action({"action": "add", "symbol": "SAP.DE", "price": 100}, U)["alerts"][1]
            sent = []
            self.assertEqual(alerts.check_alerts(send=lambda u, t: sent.append(t)), 0)
            fx.spark = lambda syms: {s: {"symbol": s, "price": 99.0, "changePct": -5.0, "currency": "EUR"} for s in syms}
            cache.cache.data.clear()
            self.assertEqual(alerts.check_alerts(send=lambda u, t: sent.append(t)), 2)
        finally:
            fx.spark = orig
            cache.cache.data.clear()
        del b

    def test_send_failure_keeps_alert_triggered(self):
        act(price_now=5, action="add", symbol="AAPL", price=10)  # steigt auf 10

        def fail(u, t):
            raise RuntimeError("telegram down")
        self.assertEqual(alerts.check_alerts(fetch_quotes=lambda s: [{"symbol": "AAPL", "price": 11}], send=fail), 1)
        self.assertFalse(alerts.load_alerts(U)[0]["active"])


class TelegramTest(unittest.TestCase):
    def setUp(self):
        shutil.rmtree(os.path.join(config.DATA, "users"), ignore_errors=True)
        os.makedirs(storage.user_dir(U))
        self.sent = []
        self._orig = (telegram.TG_TOKEN, telegram.tg_call, dict(telegram.tg_bot), telegram.load_users)
        telegram.TG_TOKEN = "123:TEST"
        telegram.tg_bot["username"] = "HeadroomTestBot"
        telegram.tg_call = lambda method, params=None, timeout=15: self.sent.append((method, params))
        telegram.load_users = lambda: {"users": {U: {}}}

    def tearDown(self):
        telegram.TG_TOKEN, telegram.tg_call, bot, telegram.load_users = self._orig
        telegram.tg_bot.clear()
        telegram.tg_bot.update(bot)
        telegram.tg_codes.clear()

    def msg(self, text, chat=4711):
        telegram.tg_handle({"chat": {"id": chat}, "from": {"username": "anna_k"}, "text": text})

    def test_link_flow(self):
        st = telegram.telegram_action({"action": "link"}, U)
        self.assertTrue(st["url"].startswith("https://t.me/HeadroomTestBot?start="))
        self.assertFalse(st["linked"])
        code = st["url"].rsplit("=", 1)[1]
        self.msg("/start " + code)
        st = telegram.telegram_status(U)
        self.assertEqual((st["linked"], st["chatName"]), (True, "@anna_k"))
        self.assertIn("Verbunden", self.sent[-1][1]["text"])
        # Code ist einmalig
        self.msg("/start " + code, chat=999)
        self.assertEqual(telegram.load_tg(U)["chatId"], 4711)
        self.assertIn("abgelaufen oder ungültig", self.sent[-1][1]["text"])
        # Test und Alarm gehen an den Chat
        telegram.telegram_action({"action": "test"}, U)
        self.assertEqual((self.sent[-1][0], self.sent[-1][1]["chat_id"]), ("sendMessage", 4711))
        # /stop trennt
        self.msg("/stop")
        self.assertFalse(telegram.telegram_status(U)["linked"])

    def test_expired_code_and_unlink(self):
        code = telegram.telegram_action({"action": "link"}, U)["url"].rsplit("=", 1)[1]
        telegram.tg_codes[code] = (U, time.time() - 1)
        self.msg("/start " + code)
        self.assertFalse(telegram.telegram_status(U)["linked"])
        with self.assertRaises(ValueError):
            telegram.telegram_action({"action": "test"}, U)
        self.msg("hallo")  # nur Kommandos beantworten
        self.msg("/help")
        self.assertIn("Verbinden", self.sent[-1][1]["text"])

    def test_not_configured(self):
        telegram.TG_TOKEN = ""
        telegram.tg_bot["username"] = None
        self.assertFalse(telegram.telegram_status(U)["configured"])
        with self.assertRaises(ValueError):
            telegram.telegram_action({"action": "link"}, U)


DAY = 86400
# Kerzen an Werktagen (Wochenenden fehlen wie an der Börse): Mo 5.1.2026 … – Linienwerte zählen Kerzen, nicht Kalendertage
MON = 1767571200  # 2026-01-05 00:00 UTC (Montag)
DAYS = [MON + (w * 7 + d) * DAY for w in range(4) for d in range(5)]  # 20 Kerzen
AXIS = {"times": DAYS, "gmt": 0}


def line_body(p1, p2, i1=0, i2=10, kind="trend", log=False, drawing="ln1"):
    return {"drawing": drawing, "type": kind, "tf": "1d", "log": log,
            "points": [{"t": DAYS[i1], "p": p1}, {"t": DAYS[i2], "p": p2}]}


class LineAndMoveAlertsTest(unittest.TestCase):
    def setUp(self):
        shutil.rmtree(os.path.join(config.DATA, "users"), ignore_errors=True)
        os.makedirs(storage.user_dir(U))

    def add_line(self, price_now, **line):
        return alerts.alerts_action({"action": "add", "kind": "line", "symbol": "SAP.DE", "name": "SAP SE", "currency": "EUR",
                                     "line": line_body(**line)}, U, price_of=lambda s: price_now, axis_of=lambda s, tf: AXIS)["alerts"][-1]

    def test_level_counts_bars_not_calendar_days(self):
        # 100 → 110 über 10 Kerzen = +1 je Kerze; letzte Kerze ist Nr. 19 → 119
        self.assertAlmostEqual(alerts.line_level(line_body(100, 110), AXIS), 119)
        # logarithmisch: 100 → 200 über 10 Kerzen, Kerze 19 → 100 · 2^1,9
        self.assertAlmostEqual(alerts.line_level(line_body(100, 200, log=True), AXIS), 100 * 2 ** 1.9)
        # Zeitpunkt zwischen zwei Kerzen (Freitag → Montag zählt als eine Kerze)
        self.assertAlmostEqual(alerts.to_logical(DAYS, DAYS[4] + DAY), 4 + 1 / 3)
        with self.assertRaises(ValueError):  # Strahl nach links
            alerts.line_level(line_body(100, 110, i1=10, i2=0, kind="ray"), AXIS)
        with self.assertRaises(ValueError):  # senkrecht
            alerts.line_level(line_body(100, 110, i1=3, i2=3), AXIS)

    def test_line_alert_triggers_on_break(self):
        a = self.add_line(115, p1=100, p2=110)  # Linie bei 119, Kurs 115 → Ausbruch nach oben
        self.assertEqual((a["kind"], a["dir"], round(a["price"], 6)), ("line", "above", 119))
        sent = []
        quotes = {"SAP.DE": 118}
        fetch = lambda syms: [{"symbol": s, "price": quotes[s], "changePct": 2.0} for s in syms]
        check = lambda: alerts.check_alerts(fetch_quotes=fetch, send=lambda u, t: sent.append(t), axis_of=lambda s, tf: AXIS)
        self.assertEqual(check(), 0)
        quotes["SAP.DE"] = 119.5
        self.assertEqual(check(), 1)
        self.assertIn("SAP SE (SAP.DE) hat die Trendlinie bei 119,00 EUR nach oben durchbrochen", sent[0])
        self.assertFalse(alerts.load_alerts(U)[0]["active"])

    def test_moving_the_line_resyncs_without_firing(self):
        a = self.add_line(115, p1=100, p2=110)  # über dem Kurs
        # Linie unter den Kurs verschoben: nicht sofort auslösen, sondern Seite neu bestimmen
        drawings.save_drawings(U, "SAP.DE", [{"id": "ln1", "type": "trend", "color": "#2962ff",
                                            "points": [{"t": DAYS[0], "p": 90}, {"t": DAYS[10], "p": 100}]}])
        st = alerts.load_alerts(U)[0]
        self.assertTrue(st["resync"])
        self.assertEqual(st["line"]["points"][1]["p"], 100)
        fetch = lambda syms: [{"symbol": s, "price": 115} for s in syms]
        sent = []
        self.assertEqual(alerts.check_alerts(fetch_quotes=fetch, send=lambda u, t: sent.append(t), axis_of=lambda s, tf: AXIS), 0)
        st = alerts.load_alerts(U)[0]
        self.assertEqual((st["dir"], round(st["price"], 6), "resync" in st), ("below", 109, False))
        fetch = lambda syms: [{"symbol": s, "price": 108} for s in syms]
        self.assertEqual(alerts.check_alerts(fetch_quotes=fetch, send=lambda u, t: sent.append(t), axis_of=lambda s, tf: AXIS), 1)
        self.assertIn("nach unten durchbrochen", sent[0])
        # gelöschte Linie: Alarm bleibt mit den letzten Punkten
        drawings.save_drawings(U, "SAP.DE", [])
        self.assertEqual(alerts.load_alerts(U)[0]["id"], a["id"])

    def test_invalid_line(self):
        for bad in ({"type": "hline"}, {"tf": "2d"}, {"points": [{"t": 1, "p": 1}]}):
            line = {**line_body(100, 110), **bad}
            with self.assertRaises(ValueError, msg=bad):
                alerts.alerts_action({"action": "add", "kind": "line", "symbol": "SAP.DE", "line": line}, U,
                                     price_of=lambda s: 100, axis_of=lambda s, tf: AXIS)

    def test_move_alert(self):
        up = act(action="add", kind="move", symbol="NVDA", name="NVIDIA", pct=5, dir="above", currency="USD")["alerts"][-1]
        act(action="add", kind="move", symbol="NVDA", pct="3", dir="below")
        self.assertEqual((up["pct"], up["price"]), (5, None))
        for bad in ({"pct": 0, "dir": "above"}, {"pct": "x", "dir": "above"}, {"pct": 5}):
            with self.assertRaises(ValueError, msg=bad):
                act(action="add", kind="move", symbol="NVDA", **bad)
        sent = []
        ch = {"v": 4.9}
        fetch = lambda syms: [{"symbol": s, "price": 150, "changePct": ch["v"]} for s in syms]
        run = lambda: alerts.check_alerts(fetch_quotes=fetch, send=lambda u, t: sent.append(t))
        self.assertEqual(run(), 0)
        ch["v"] = 5.2
        self.assertEqual(run(), 1)
        self.assertIn("NVIDIA (NVDA) ist heute um +5,20 % gestiegen (Alarm ab 5 %)", sent[0])
        ch["v"] = -3.1
        self.assertEqual(run(), 1)
        self.assertIn("um -3,10 % gefallen (Alarm ab 3 %)", sent[1])
        # wieder scharf: Richtung bleibt
        r = act(action="rearm", id=up["id"])["alerts"]
        self.assertEqual(next(x for x in r if x["id"] == up["id"])["dir"], "above")


class PositionsTest(unittest.TestCase):
    def setUp(self):
        shutil.rmtree(os.path.join(config.DATA, "users"), ignore_errors=True)
        os.makedirs(storage.user_dir(U))

    def test_save_remove_and_validate(self):
        r = userdata.positions_action({"symbol": "AAPL", "qty": "10", "price": 150.5, "currency": "usd"}, U)["positions"]
        self.assertEqual((r["AAPL"]["qty"], r["AAPL"]["price"], r["AAPL"]["currency"]), (10, 150.5, "USD"))
        for bad in ({"qty": 0, "price": 1}, {"qty": 1, "price": -1}, {"qty": "x", "price": 1}, {"price": 1}):
            with self.assertRaises(ValueError, msg=bad):
                userdata.positions_action({"symbol": "AAPL", **bad}, U)
        with self.assertRaises(ValueError):
            userdata.positions_action({"symbol": "bad sym!", "qty": 1, "price": 1}, U)
        self.assertEqual(userdata.positions_action({"symbol": "AAPL", "remove": True}, U)["positions"], {})

    def test_export_import(self):
        userdata.positions_action({"symbol": "SAP.DE", "qty": 3, "price": 200}, U)
        exp = transfer.export_all(U)
        self.assertIn("SAP.DE", exp["positions"])
        userdata.positions_action({"symbol": "SAP.DE", "remove": True}, U)
        r = transfer.import_all({"lists": exp["lists"], "drawings": {}, "positions": {**exp["positions"], "x y": {"qty": 1, "price": 1},
                                                                                    "BAD": {"qty": -1}}}, U)
        self.assertEqual(r["positions"], 1)
        self.assertEqual(userdata.load_positions(U)["SAP.DE"]["qty"], 3)
        transfer.import_all({"lists": exp["lists"], "drawings": {}}, U)  # alte Sicherung ohne Positionen
        self.assertIn("SAP.DE", userdata.load_positions(U))


def tearDownModule():
    shutil.rmtree(TMP, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
