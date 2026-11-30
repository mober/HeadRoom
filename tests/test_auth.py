"""Tests für Anmeldung, Sessions, Passwörter, Benutzerverwaltung und die Zugangsprüfung aller /api-Endpunkte.
Aufruf: python3 -m unittest discover -s tests   (temporäres Datenverzeichnis, keine Netzzugriffe)"""
import http.client
import json
import os
import re
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

os.environ.setdefault("WATCHLIST_DATA", tempfile.mkdtemp(prefix="headroom-test-auth-"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import server  # noqa: E402


class QuietHandler(server.Handler):
    def log_message(self, *args):  # kein Zugriffslog in der Testausgabe
        pass

ADMIN, USER, PW = "authadmin", "authuser", "geheim123"
_orig = {}


def setUpModule():
    # 200.000 PBKDF2-Runden je Hash machen die Tests langsam; die Rundenzahl selbst prüft test_hash_*
    _orig["iter"], _orig["defaults"] = server.PBKDF2_ITER, server.hash_pw.__defaults__
    server.PBKDF2_ITER = 1000
    server.hash_pw.__defaults__ = (None, 1000)


def tearDownModule():
    server.PBKDF2_ITER = _orig["iter"]
    server.hash_pw.__defaults__ = _orig["defaults"]


def make_users():
    server.load_users()
    for name in (ADMIN, USER):
        try:
            server.users_action({"action": "delete", "username": name}, "admin")
        except ValueError:
            pass
    server.users_action({"action": "add", "username": ADMIN, "password": PW, "role": "admin"}, "admin")
    server.users_action({"action": "add", "username": USER, "password": PW}, "admin")


def drop_users():
    for name in (ADMIN, USER):
        try:
            server.users_action({"action": "delete", "username": name}, "admin")
        except ValueError:
            pass


class PasswordTest(unittest.TestCase):
    def test_hash_uses_salt_and_never_stores_password(self):
        s1, h1 = server.hash_pw("pw-123456", iterations=1000)
        s2, h2 = server.hash_pw("pw-123456", iterations=1000)
        self.assertNotEqual((s1, h1), (s2, h2))  # gleiches Passwort, anderes Salz → anderer Hash
        self.assertNotIn("pw-123456", h1)

    def test_hash_default_is_strong(self):
        self.assertGreaterEqual(_orig["iter"], 200_000)
        self.assertEqual(_orig["defaults"][1], _orig["iter"])

    def test_verify(self):
        salt, h = server.hash_pw("richtig1")
        u = {"salt": salt, "hash": h, "iter": server.PBKDF2_ITER}
        self.assertTrue(server.verify_pw(u, "richtig1"))
        self.assertFalse(server.verify_pw(u, "falsch12"))

    def test_new_password_rules(self):
        for bad in (None, 123, "kurz", "x" * 201):
            with self.assertRaises(ValueError):
                server.check_new_pw(bad)
        server.check_new_pw("sechs6")


class SessionTest(unittest.TestCase):
    def setUp(self):
        make_users()

    def tearDown(self):
        drop_users()

    def test_token_only_stored_as_hash(self):
        token = server.new_session(USER)
        with open(server.SESSIONS_FILE, encoding="utf-8") as f:
            raw = f.read()
        self.assertNotIn(token, raw)
        self.assertIn(server.token_key(token), raw)
        self.assertEqual(server.session_user(token), USER)

    def test_unknown_and_empty_token(self):
        self.assertIsNone(server.session_user(None))
        self.assertIsNone(server.session_user(""))
        self.assertIsNone(server.session_user("gibt-es-nicht"))

    def test_expired_session(self):
        token = server.new_session(USER)
        sessions = server.read_json(server.SESSIONS_FILE, {})
        sessions[server.token_key(token)]["exp"] = time.time() - 1
        server.write_json(server.SESSIONS_FILE, sessions)
        self.assertIsNone(server.session_user(token))

    def test_new_session_cleans_up_expired(self):
        old = server.new_session(USER)
        sessions = server.read_json(server.SESSIONS_FILE, {})
        sessions[server.token_key(old)]["exp"] = time.time() - 1
        server.write_json(server.SESSIONS_FILE, sessions)
        server.new_session(USER)
        self.assertNotIn(server.token_key(old), server.read_json(server.SESSIONS_FILE, {}))

    def test_session_of_deleted_user_is_invalid(self):
        token = server.new_session(USER)
        users = server.load_users()
        del users["users"][USER]
        server.write_json(server.USERS_FILE, users)  # ohne users_action, das die Sessions selbst beendet
        self.assertIsNone(server.session_user(token))

    def test_logout_ends_only_this_session(self):
        a, b = server.new_session(USER), server.new_session(USER)
        server.end_sessions(token=a)
        self.assertIsNone(server.session_user(a))
        self.assertEqual(server.session_user(b), USER)


class LoginTest(unittest.TestCase):
    def setUp(self):
        make_users()
        self.ip = f"10.0.0.{id(self) % 250}"
        server.throttle.ok(self.ip)

    def tearDown(self):
        drop_users()

    def test_login_ok(self):
        name, token = server.login(USER, PW, self.ip)
        self.assertEqual(name, USER)
        self.assertEqual(server.session_user(token), USER)

    def test_username_is_case_and_space_insensitive(self):
        name, _ = server.login(f"  {USER.upper()} ", PW, self.ip)
        self.assertEqual(name, USER)

    def test_wrong_password_and_unknown_user_same_message(self):
        with self.assertRaises(PermissionError) as a:
            server.login(USER, "falsch!!", self.ip)
        with self.assertRaises(PermissionError) as b:
            server.login("niemand", PW, self.ip)
        self.assertEqual(str(a.exception), str(b.exception))  # verrät nicht, ob es den Benutzer gibt

    def test_throttle_after_five_failures(self):
        for _ in range(5):
            with self.assertRaises(PermissionError):
                server.login(USER, "falsch!!", self.ip)
        with self.assertRaisesRegex(PermissionError, "Zu viele Fehlversuche"):
            server.login(USER, PW, self.ip)  # auch das richtige Passwort wird jetzt abgewiesen
        server.login(USER, PW, "10.9.9.9")  # andere IP nicht betroffen

    def test_success_resets_failures(self):
        for _ in range(4):
            with self.assertRaises(PermissionError):
                server.login(USER, "falsch!!", self.ip)
        server.login(USER, PW, self.ip)
        for _ in range(4):
            with self.assertRaises(PermissionError):
                server.login(USER, "falsch!!", self.ip)
        server.login(USER, PW, self.ip)  # Zähler stand wieder bei 0

    def test_throttle_window_expires(self):
        t = server.LoginThrottle(limit=2, window=600)
        t.fail("ip"), t.fail("ip")
        self.assertGreater(t.wait("ip"), 0)
        t.fails["ip"] = type(t.fails["ip"])(x - 601 for x in t.fails["ip"])  # 10 Min. später
        self.assertEqual(t.wait("ip"), 0)


class LoginHardeningTest(unittest.TestCase):
    def setUp(self):
        make_users()

    def tearDown(self):
        drop_users()

    def test_unknown_user_costs_a_hash_too(self):
        # gleiche Arbeit wie bei bekanntem Namen, damit die Antwortzeit keine Benutzernamen verrät
        for name in (USER, "niemand"):
            server.throttle.ok("10.7.7.7")
            with mock.patch.object(server, "verify_pw", wraps=server.verify_pw) as v:
                with self.assertRaises(PermissionError):
                    server.login(name, "falsch!!", "10.7.7.7")
            self.assertEqual(v.call_count, 1, name)
            self.assertEqual(v.call_args.args[0].get("iter"), server.PBKDF2_ITER)

    @staticmethod
    def ip(peer, fwd=None):
        h = server.Handler.__new__(server.Handler)  # ohne Verbindung, nur für client_ip()
        h.client_address = (peer, 12345)
        h.headers = {"X-Forwarded-For": fwd} if fwd is not None else {}
        return h.client_ip()

    def test_forwarded_for_only_trusted_from_local_proxy(self):
        self.assertEqual(self.ip("127.0.0.1", "203.0.113.9"), "203.0.113.9")
        self.assertEqual(self.ip("::1", "203.0.113.9"), "203.0.113.9")
        self.assertEqual(self.ip("192.168.1.50", "203.0.113.9"), "192.168.1.50")  # direkt im Netz: Header ignorieren
        self.assertEqual(self.ip("192.168.1.50"), "192.168.1.50")
        self.assertEqual(self.ip("127.0.0.1"), "127.0.0.1")
        self.assertEqual(self.ip("127.0.0.1", "  "), "127.0.0.1")

    def test_forwarded_for_uses_entry_of_nearest_proxy(self):
        # frühere Einträge kann der Browser selbst mitschicken, den letzten hängt der Proxy an
        self.assertEqual(self.ip("127.0.0.1", "1.1.1.1, 203.0.113.9"), "203.0.113.9")


class PasswordChangeTest(unittest.TestCase):
    def setUp(self):
        make_users()

    def tearDown(self):
        drop_users()

    def test_change_logs_out_other_devices(self):
        here, other = server.new_session(USER), server.new_session(USER)
        me = server.change_password(USER, PW, "neues-pw-1", here)
        self.assertFalse(me["mustChange"])
        self.assertEqual(server.session_user(here), USER)
        self.assertIsNone(server.session_user(other))
        _, token = server.login(USER, "neues-pw-1", "10.1.1.1")
        self.assertEqual(server.session_user(token), USER)
        with self.assertRaises(PermissionError):
            server.login(USER, PW, "10.1.1.2")

    def test_wrong_old_password(self):
        token = server.new_session(USER)
        with self.assertRaises(PermissionError):
            server.change_password(USER, "falsch!!", "neues-pw-1", token)
        server.login(USER, PW, "10.1.1.3")  # altes Passwort gilt weiter

    def test_new_password_too_short(self):
        with self.assertRaises(ValueError):
            server.change_password(USER, PW, "kurz", None)


class UserAdminTest(unittest.TestCase):
    def setUp(self):
        make_users()

    def tearDown(self):
        drop_users()

    def users(self):
        return {u["username"]: u for u in server.users_list()["users"]}

    def test_new_user_must_change_password(self):
        self.assertTrue(self.users()[USER]["mustChange"])
        self.assertEqual(self.users()[USER]["role"], "user")
        self.assertEqual(self.users()[ADMIN]["role"], "admin")

    def test_list_contains_no_hashes(self):
        raw = json.dumps(server.users_list())
        self.assertNotIn("hash", raw)
        self.assertNotIn("salt", raw)

    def test_invalid_names_and_duplicates(self):
        for bad in ("a", "Großbuchstabe!", "mit leerzeichen", "../etc", "x" * 33):
            with self.assertRaises(ValueError, msg=bad):
                server.users_action({"action": "add", "username": bad, "password": PW}, ADMIN)
        with self.assertRaisesRegex(ValueError, "gibt es schon"):
            server.users_action({"action": "add", "username": USER, "password": PW}, ADMIN)

    def test_role_only_admin_or_user(self):
        server.users_action({"action": "role", "username": USER, "role": "superuser"}, ADMIN)
        self.assertEqual(self.users()[USER]["role"], "user")
        server.users_action({"action": "role", "username": USER, "role": "admin"}, ADMIN)
        self.assertEqual(self.users()[USER]["role"], "admin")

    def test_admin_cannot_demote_or_delete_self(self):
        # so bleibt immer mindestens ein Admin übrig
        with self.assertRaises(ValueError):
            server.users_action({"action": "role", "username": ADMIN, "role": "user"}, ADMIN)
        with self.assertRaises(ValueError):
            server.users_action({"action": "delete", "username": ADMIN}, ADMIN)
        self.assertEqual(self.users()[ADMIN]["role"], "admin")

    def test_reset_ends_sessions_and_forces_change(self):
        token = server.new_session(USER)
        server.users_action({"action": "reset", "username": USER, "password": "reset-pw-1"}, ADMIN)
        self.assertIsNone(server.session_user(token))
        self.assertTrue(self.users()[USER]["mustChange"])
        server.login(USER, "reset-pw-1", "10.2.2.2")

    def test_delete_removes_sessions_and_data(self):
        token = server.new_session(USER)
        server.write_json(os.path.join(server.user_dir(USER), "favorites.json"), {"lists": []})
        server.users_action({"action": "delete", "username": USER}, ADMIN)
        self.assertNotIn(USER, self.users())
        self.assertIsNone(server.session_user(token))
        self.assertFalse(os.path.exists(server.user_dir(USER)))

    def test_unknown_user_and_action(self):
        with self.assertRaises(ValueError):
            server.users_action({"action": "reset", "username": "niemand", "password": PW}, ADMIN)
        with self.assertRaises(ValueError):
            server.users_action({"action": "explode", "username": USER}, ADMIN)


class HttpAccessTest(unittest.TestCase):
    """Zugangsprüfung über echtes HTTP. Die Endpunkte werden aus server.py gelesen, damit auch neue Endpunkte
    automatisch geprüft werden."""

    @classmethod
    def setUpClass(cls):
        with open(server.__file__, encoding="utf-8") as f:
            cls.paths = sorted(set(re.findall(r'url\.path == "(/api/[^"]+)"', f.read())))
        cls.srv = server.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def setUp(self):
        make_users()

    def tearDown(self):
        drop_users()

    def request(self, method, path, token=None, body=None, ctype="application/json", ip="10.3.3.3"):
        c = http.client.HTTPConnection("127.0.0.1", self.srv.server_address[1], timeout=5)
        headers = {"Content-Type": ctype, "X-Forwarded-For": ip}
        if token:
            headers["Cookie"] = f"{server.COOKIE}={token}"
        data = json.dumps(body if body is not None else {}) if method == "POST" else None
        c.request(method, path, body=data, headers=headers)
        r = c.getresponse()
        raw = r.read()
        return r.status, (json.loads(raw) if r.getheader("Content-Type", "").startswith("application/json") else raw), r

    def test_found_endpoints(self):
        self.assertGreaterEqual(len(self.paths), 15)  # Regex passt noch zum Code
        for p in ("/api/favorites", "/api/users", "/api/import", "/api/alerts"):
            self.assertIn(p, self.paths)

    def test_everything_needs_login(self):
        public = {("POST", "/api/login"), ("POST", "/api/logout")}
        for path in self.paths:
            for method in ("GET", "POST"):
                if (method, path) in public:
                    continue
                with self.subTest(method=method, path=path):
                    status, body, _ = self.request(method, path)
                    self.assertEqual(status, 401, body)

    def test_forged_cookie_rejected(self):
        status, _, _ = self.request("GET", "/api/favorites", token="erfunden")
        self.assertEqual(status, 401)

    def test_users_endpoint_admin_only(self):
        user_token = server.new_session(USER)
        self.assertEqual(self.request("GET", "/api/users", user_token)[0], 403)
        status, _, _ = self.request("POST", "/api/users", user_token, {"action": "add", "username": "hacker", "password": PW})
        self.assertEqual(status, 403)
        self.assertNotIn("hacker", server.load_users()["users"])
        admin_token = server.new_session(ADMIN)
        self.assertEqual(self.request("GET", "/api/users", admin_token)[0], 200)

    def test_login_sets_safe_cookie_and_logout_clears_it(self):
        status, body, r = self.request("POST", "/api/login", body={"username": USER, "password": PW}, ip="10.4.4.4")
        self.assertEqual((status, body["user"]), (200, USER))
        cookie = r.getheader("Set-Cookie")
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Lax", cookie)
        self.assertNotIn("Secure", cookie)  # lokal ohne HTTPS
        token = re.search(rf"{server.COOKIE}=([^;]+)", cookie).group(1)
        self.assertEqual(self.request("GET", "/api/me", token)[0], 200)
        status, _, r = self.request("POST", "/api/logout", token)
        self.assertEqual(status, 200)
        self.assertIn("Max-Age=0", r.getheader("Set-Cookie"))
        self.assertEqual(self.request("GET", "/api/me", token)[0], 401)

    def test_secure_cookie_behind_https_proxy(self):
        c = http.client.HTTPConnection("127.0.0.1", self.srv.server_address[1], timeout=5)
        c.request("POST", "/api/login", body=json.dumps({"username": USER, "password": PW}),
                  headers={"Content-Type": "application/json", "X-Forwarded-Proto": "https", "X-Forwarded-For": "10.5.5.5"})
        r = c.getresponse()
        r.read()
        self.assertIn("Secure", r.getheader("Set-Cookie"))

    def test_bad_login_is_401(self):
        status, body, _ = self.request("POST", "/api/login", body={"username": USER, "password": "falsch!!"}, ip="10.6.6.6")
        self.assertEqual(status, 401)
        self.assertNotIn("hash", json.dumps(body))

    def test_post_requires_json_content_type(self):
        # Formulare fremder Seiten können kein application/json senden (CSRF-Schutz)
        token = server.new_session(USER)
        status, _, _ = self.request("POST", "/api/favorites", token, {"action": "reset"}, ctype="text/plain")
        self.assertEqual(status, 415)
        status, _, _ = self.request("POST", "/api/favorites", token, {"action": "reset"},
                                    ctype="application/x-www-form-urlencoded")
        self.assertEqual(status, 415)

    def test_static_files_cannot_escape_web_folder(self):
        for path in ("/../server.py", "/..%2fserver.py", "/vendor/../../server.py", "//etc/passwd"):
            with self.subTest(path=path):
                status, body, _ = self.request("GET", path)
                self.assertEqual(status, 404)
        status, body, _ = self.request("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn(b"<html", body.lower())


if __name__ == "__main__":
    unittest.main()
