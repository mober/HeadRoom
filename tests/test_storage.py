"""Tests für das Lesen/Schreiben der Datendateien: beschädigte Dateien dürfen nie still überschrieben werden.
Aufruf: python3 -m unittest discover -s tests   (temporäres Datenverzeichnis, keine Netzzugriffe)"""
import http.client
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest

os.environ.setdefault("WATCHLIST_DATA", tempfile.mkdtemp(prefix="headroom-test-storage-"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import server  # noqa: E402


class QuietHandler(server.Handler):
    def log_message(self, *args):  # kein Zugriffslog in der Testausgabe
        pass

TMP = server.DATA  # bei discover gilt das Verzeichnis der zuerst importierten Testdatei

U = "storagetester"
BROKEN = '{"lists": [{"id": "a", "na'  # abgeschnitten wie nach einem Absturz


def write_raw(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def read_raw(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


class ReadJsonTest(unittest.TestCase):
    def setUp(self):
        shutil.rmtree(server.user_dir(U), ignore_errors=True)
        self.fav = os.path.join(server.user_dir(U), "favorites.json")

    def test_missing_file_gives_default(self):
        self.assertEqual(server.read_json(os.path.join(TMP, "gibtsnicht.json"), {"x": 1}), {"x": 1})

    def test_corrupt_file_raises_and_stays_untouched(self):
        write_raw(self.fav, BROKEN)
        with self.assertRaises(server.CorruptFile):
            server.read_json(self.fav, None)
        self.assertEqual(read_raw(self.fav), BROKEN)

    def test_invalid_utf8_counts_as_corrupt(self):
        os.makedirs(os.path.dirname(self.fav), exist_ok=True)
        with open(self.fav, "wb") as f:
            f.write(b'{"a": "\xff\xfe"}')
        with self.assertRaises(server.CorruptFile):
            server.read_json(self.fav, None)

    def test_corrupt_favorites_not_replaced_by_template(self):
        write_raw(self.fav, BROKEN)
        with self.assertRaises(server.CorruptFile):
            server.load_favs(U)
        with self.assertRaises(server.CorruptFile):
            server.favorites_action({"action": "add", "symbol": "AAPL"}, U)
        self.assertEqual(read_raw(self.fav), BROKEN)

    def test_corrupt_drawings_not_overwritten_on_save(self):
        path = os.path.join(server.user_dir(U), "drawings.json")
        write_raw(path, BROKEN)
        with self.assertRaises(server.CorruptFile):
            server.save_drawings(U, "AAPL", [])
        self.assertEqual(read_raw(path), BROKEN)

    def test_write_json_leaves_no_temp_files(self):
        server.write_json(self.fav, {"ok": True})
        self.assertEqual(server.read_json(self.fav, None), {"ok": True})
        self.assertEqual([n for n in os.listdir(server.user_dir(U)) if n.endswith(".tmp")], [])

    def test_write_json_cleans_up_on_error(self):
        with self.assertRaises(TypeError):
            server.write_json(self.fav, {"bad": object()})
        self.assertFalse(os.path.exists(self.fav))
        self.assertEqual([n for n in os.listdir(server.user_dir(U)) if n.endswith(".tmp")], [])


class AuthFilesTest(unittest.TestCase):
    def setUp(self):
        self.saved = {p: read_raw(p) if os.path.exists(p) else None for p in (server.USERS_FILE, server.SESSIONS_FILE)}

    def tearDown(self):
        for p, text in self.saved.items():
            if text is None:
                if os.path.exists(p):
                    os.remove(p)
            else:
                write_raw(p, text)
        for n in os.listdir(TMP):
            if ".corrupt-" in n:
                os.remove(os.path.join(TMP, n))

    def test_corrupt_users_file_never_recreates_admin(self):
        write_raw(server.USERS_FILE, BROKEN)
        with self.assertRaises(server.CorruptFile):
            server.load_users()
        self.assertEqual(read_raw(server.USERS_FILE), BROKEN)

    def test_wrongly_shaped_users_file_never_recreates_admin(self):
        write_raw(server.USERS_FILE, "[]")
        with self.assertRaises(server.CorruptFile):
            server.load_users()
        self.assertEqual(read_raw(server.USERS_FILE), "[]")

    def test_missing_users_file_creates_admin(self):
        if os.path.exists(server.USERS_FILE):
            os.remove(server.USERS_FILE)
        self.assertIn("admin", server.load_users()["users"])

    def test_corrupt_sessions_are_set_aside(self):
        server.load_users()
        write_raw(server.SESSIONS_FILE, BROKEN)
        self.assertIsNone(server.session_user("irgendein-token"))
        self.assertFalse(os.path.exists(server.SESSIONS_FILE))
        aside = [n for n in os.listdir(TMP) if n.startswith("sessions.json.corrupt-")]
        self.assertEqual(len(aside), 1)
        token = server.new_session("admin")  # danach geht es normal weiter
        self.assertEqual(server.session_user(token), "admin")


class AlertsTest(unittest.TestCase):
    def setUp(self):
        for n in ("alertgood", "alertbroken"):
            shutil.rmtree(server.user_dir(n), ignore_errors=True)

    def test_one_corrupt_user_does_not_stop_the_others(self):
        server.alerts_action({"action": "add", "symbol": "ZZTEST", "price": 10}, "alertgood", price_of=lambda s: 9)
        write_raw(os.path.join(server.user_dir("alertbroken"), "alerts.json"), BROKEN)
        sent = []
        server.check_alerts(fetch_quotes=lambda syms: [{"symbol": "ZZTEST", "price": 11, "changePct": 1}],
                            send=lambda user, text: sent.append(user))
        self.assertIn("alertgood", sent)
        self.assertEqual(read_raw(os.path.join(server.user_dir("alertbroken"), "alerts.json")), BROKEN)


class HttpTest(unittest.TestCase):
    """Über HTTP: beschädigte Datei → 500 mit Klartext, kein Verbindungsabbruch."""

    @classmethod
    def setUpClass(cls):
        cls.srv = server.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def request(self, method, path, token, body=None):
        c = http.client.HTTPConnection("127.0.0.1", self.srv.server_address[1], timeout=5)
        headers = {"Cookie": f"{server.COOKIE}={token}", "Content-Type": "application/json"}
        c.request(method, path, body=json.dumps(body) if body is not None else None, headers=headers)
        r = c.getresponse()
        return r.status, json.loads(r.read())

    def test_corrupt_favorites_gives_500(self):
        server.load_users()
        token = server.new_session("admin")
        fav = os.path.join(server.user_dir("admin"), "favorites.json")
        write_raw(fav, BROKEN)
        try:
            self.assertEqual(self.request("GET", "/api/favorites", token),
                             (500, {"error": "Datei beschädigt: favorites.json"}))
            status, _ = self.request("POST", "/api/favorites", token, {"action": "add", "symbol": "AAPL"})
            self.assertEqual(status, 500)
            self.assertEqual(read_raw(fav), BROKEN)
        finally:
            os.remove(fav)


if __name__ == "__main__":
    unittest.main()
