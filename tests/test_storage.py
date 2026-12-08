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
from http.server import ThreadingHTTPServer

os.environ.setdefault("WATCHLIST_DATA", tempfile.mkdtemp(prefix="headroom-test-storage-"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from headroom import alerts, api, auth, config, drawings, storage, userdata


class QuietHandler(api.Handler):
    def log_message(self, *args):  # kein Zugriffslog in der Testausgabe
        pass

TMP = config.DATA  # bei discover gilt das Verzeichnis der zuerst importierten Testdatei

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
        shutil.rmtree(storage.user_dir(U), ignore_errors=True)
        self.fav = os.path.join(storage.user_dir(U), "favorites.json")

    def test_missing_file_gives_default(self):
        self.assertEqual(storage.read_json(os.path.join(TMP, "gibtsnicht.json"), {"x": 1}), {"x": 1})

    def test_corrupt_file_raises_and_stays_untouched(self):
        write_raw(self.fav, BROKEN)
        with self.assertRaises(storage.CorruptFile):
            storage.read_json(self.fav, None)
        self.assertEqual(read_raw(self.fav), BROKEN)

    def test_invalid_utf8_counts_as_corrupt(self):
        os.makedirs(os.path.dirname(self.fav), exist_ok=True)
        with open(self.fav, "wb") as f:
            f.write(b'{"a": "\xff\xfe"}')
        with self.assertRaises(storage.CorruptFile):
            storage.read_json(self.fav, None)

    def test_corrupt_favorites_not_replaced_by_template(self):
        write_raw(self.fav, BROKEN)
        with self.assertRaises(storage.CorruptFile):
            userdata.load_favs(U)
        with self.assertRaises(storage.CorruptFile):
            userdata.favorites_action({"action": "add", "symbol": "AAPL"}, U)
        self.assertEqual(read_raw(self.fav), BROKEN)

    def test_corrupt_drawings_not_overwritten_on_save(self):
        path = os.path.join(storage.user_dir(U), "drawings.json")
        write_raw(path, BROKEN)
        with self.assertRaises(storage.CorruptFile):
            drawings.save_drawings(U, "AAPL", [])
        self.assertEqual(read_raw(path), BROKEN)

    def test_write_json_leaves_no_temp_files(self):
        storage.write_json(self.fav, {"ok": True})
        self.assertEqual(storage.read_json(self.fav, None), {"ok": True})
        self.assertEqual([n for n in os.listdir(storage.user_dir(U)) if n.endswith(".tmp")], [])

    def test_write_json_cleans_up_on_error(self):
        with self.assertRaises(TypeError):
            storage.write_json(self.fav, {"bad": object()})
        self.assertFalse(os.path.exists(self.fav))
        self.assertEqual([n for n in os.listdir(storage.user_dir(U)) if n.endswith(".tmp")], [])


class DocTest(unittest.TestCase):
    """read_doc / edit_doc / write_doc: eine Sperre je Datei, schreiben nur bei Änderung, nie nach einem Fehler."""

    def setUp(self):
        self.dir = tempfile.mkdtemp(dir=TMP)
        self.path = os.path.join(self.dir, "doc.json")

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_read_default_is_a_copy_and_checks_type(self):
        d = storage.read_doc(self.path, {"a": []}, dict)
        d["a"].append(1)
        self.assertEqual(storage.read_doc(self.path, {"a": []}, dict), {"a": []})
        storage.write_doc(self.path, [1, 2])
        self.assertEqual(storage.read_doc(self.path, {}, dict), {})  # falscher Typ → Standard
        self.assertEqual(storage.read_doc(self.path, {}, list), [1, 2])

    def test_edit_writes_changes_and_replacements(self):
        with storage.edit_doc(self.path, {}, dict) as doc:
            doc.data["x"] = 1
        self.assertEqual(storage.read_doc(self.path, {}), {"x": 1})
        with storage.edit_doc(self.path, {}, dict) as doc:
            doc.data = {"y": 2}
        self.assertEqual(storage.read_doc(self.path, {}), {"y": 2})

    def test_edit_without_change_does_not_write(self):
        with storage.edit_doc(self.path, {}, dict):
            pass
        self.assertFalse(os.path.exists(self.path))  # fehlende Datei bleibt fehlend
        storage.write_doc(self.path, {"x": 1})
        before = os.stat(self.path).st_mtime_ns
        with storage.edit_doc(self.path, {}, dict) as doc:
            doc.data["x"] = 1
        self.assertEqual(os.stat(self.path).st_mtime_ns, before)

    def test_edit_error_leaves_file_untouched(self):
        storage.write_doc(self.path, {"x": 1})
        with self.assertRaises(ValueError), storage.edit_doc(self.path, {}, dict) as doc:
            doc.data["x"] = 2
            raise ValueError("ungültig")
        self.assertEqual(storage.read_doc(self.path, {}), {"x": 1})

    def test_edit_corrupt_file_raises_and_stays(self):
        write_raw(self.path, BROKEN)
        with self.assertRaises(storage.CorruptFile), storage.edit_doc(self.path, {}, dict) as doc:
            doc.data["x"] = 1
        with open(self.path, encoding="utf-8") as f:
            self.assertEqual(f.read(), BROKEN)

    def test_concurrent_edits_lose_nothing(self):
        def add(i):
            for k in range(10):
                with storage.edit_doc(self.path, {}, dict) as doc:
                    n = dict(doc.data)  # bewusst langsam: lesen, kurz warten, schreiben
                    threading.Event().wait(0.0005)
                    n[f"{i}-{k}"] = True
                    doc.data = n
        threads = [threading.Thread(target=add, args=(i,)) for i in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(len(storage.read_doc(self.path, {})), 80)

    def test_lock_is_per_file_and_reentrant(self):
        other = os.path.join(self.dir, "other.json")
        self.assertIs(storage.lock_for(self.path), storage.lock_for(os.path.join(self.dir, ".", "doc.json")))
        self.assertIsNot(storage.lock_for(self.path), storage.lock_for(other))
        with storage.edit_doc(self.path, {}, dict) as doc:
            done = threading.Event()
            t = threading.Thread(target=lambda: (storage.write_doc(other, {"o": 1}), done.set()))
            t.start()
            self.assertTrue(done.wait(2), "andere Datei darf nicht warten")
            t.join()
            doc.data["inner"] = storage.read_doc(self.path, {}).get("x", 0)  # gleiche Datei im Block lesen: kein Deadlock
        self.assertEqual(storage.read_doc(self.path, {}), {"inner": 0})

    def test_concurrent_positions_from_two_devices(self):
        user = "doctester"
        def put(sym):
            userdata.positions_action({"symbol": sym, "qty": 1, "price": 10, "currency": "USD"}, user)
        threads = [threading.Thread(target=put, args=(f"S{i}",)) for i in range(30)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(len(userdata.load_positions(user)), 30)
        shutil.rmtree(storage.user_dir(user), ignore_errors=True)


class DrawingInputTest(unittest.TestCase):
    def test_rejects_nan_and_infinite_points(self):
        for bad in (float("nan"), float("inf"), 1e16):
            with self.assertRaises(ValueError, msg=bad):
                drawings.clean_drawing({"type": "hline", "color": "#2962ff", "points": [{"t": 1000, "p": bad}]})
        for typ in ("channel", "position"):  # drei Punkte, nicht weniger
            pts = [{"t": 1000 + i, "p": 10 + i} for i in range(3)]
            self.assertEqual(len(drawings.clean_drawing({"type": typ, "points": pts})["points"]), 3)
            with self.assertRaises(ValueError):
                drawings.clean_drawing({"type": typ, "points": pts[:2]})
        ok = drawings.clean_drawing({"type": "hline", "color": "#2962ff", "points": [{"t": 1000, "p": 12.5}]})
        self.assertEqual(ok["points"], [{"t": 1000, "p": 12.5}])


class AuthFilesTest(unittest.TestCase):
    def setUp(self):
        self.saved = {p: read_raw(p) if os.path.exists(p) else None for p in (auth.USERS_FILE, auth.SESSIONS_FILE)}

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
        write_raw(auth.USERS_FILE, BROKEN)
        with self.assertRaises(storage.CorruptFile):
            auth.load_users()
        self.assertEqual(read_raw(auth.USERS_FILE), BROKEN)

    def test_wrongly_shaped_users_file_never_recreates_admin(self):
        write_raw(auth.USERS_FILE, "[]")
        with self.assertRaises(storage.CorruptFile):
            auth.load_users()
        self.assertEqual(read_raw(auth.USERS_FILE), "[]")

    def test_missing_users_file_creates_admin(self):
        if os.path.exists(auth.USERS_FILE):
            os.remove(auth.USERS_FILE)
        self.assertIn("admin", auth.load_users()["users"])

    def test_corrupt_sessions_are_set_aside(self):
        auth.load_users()
        write_raw(auth.SESSIONS_FILE, BROKEN)
        self.assertIsNone(auth.session_user("irgendein-token"))
        self.assertFalse(os.path.exists(auth.SESSIONS_FILE))
        aside = [n for n in os.listdir(TMP) if n.startswith("sessions.json.corrupt-")]
        self.assertEqual(len(aside), 1)
        token = auth.new_session("admin")  # danach geht es normal weiter
        self.assertEqual(auth.session_user(token), "admin")


class AlertsTest(unittest.TestCase):
    def setUp(self):
        for n in ("alertgood", "alertbroken"):
            shutil.rmtree(storage.user_dir(n), ignore_errors=True)

    def test_one_corrupt_user_does_not_stop_the_others(self):
        alerts.alerts_action({"action": "add", "symbol": "ZZTEST", "price": 10}, "alertgood", price_of=lambda s: 9)
        write_raw(os.path.join(storage.user_dir("alertbroken"), "alerts.json"), BROKEN)
        sent = []
        alerts.check_alerts(fetch_quotes=lambda syms: [{"symbol": "ZZTEST", "price": 11, "changePct": 1}],
                            send=lambda user, text: sent.append(user))
        self.assertIn("alertgood", sent)
        self.assertEqual(read_raw(os.path.join(storage.user_dir("alertbroken"), "alerts.json")), BROKEN)


class HttpTest(unittest.TestCase):
    """Über HTTP: beschädigte Datei → 500 mit Klartext, kein Verbindungsabbruch."""

    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def request(self, method, path, token, body=None):
        c = http.client.HTTPConnection("127.0.0.1", self.srv.server_address[1], timeout=5)
        headers = {"Cookie": f"{auth.COOKIE}={token}", "Content-Type": "application/json"}
        c.request(method, path, body=json.dumps(body) if body is not None else None, headers=headers)
        r = c.getresponse()
        return r.status, json.loads(r.read())

    def test_corrupt_favorites_gives_500(self):
        auth.load_users()
        token = auth.new_session("admin")
        fav = os.path.join(storage.user_dir("admin"), "favorites.json")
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
