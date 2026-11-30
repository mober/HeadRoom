"""Benutzerkonten, Passwörter, Sessions, Login-Bremse und Benutzerverwaltung."""

import collections
import hashlib
import hmac
import os
import re
import secrets
import threading
import time

from .config import DATA
from .storage import CorruptFile, clean_text, read_json, user_dir, write_json

# ---------------------------------------------------------------- Benutzer & Sessions
# users.json: Benutzer mit PBKDF2-Hash (nie das Passwort selbst), Rolle admin/user.
# sessions.json: SHA-256 des Session-Tokens (das Token selbst steht nur im Cookie des Browsers).

USERS_FILE = os.path.join(DATA, "users.json")
SESSIONS_FILE = os.path.join(DATA, "sessions.json")
USER_RE = re.compile(r"^[a-z0-9._-]{2,32}$")
PBKDF2_ITER = 200_000
SESSION_DAYS = 90
MIN_PW = 6
COOKIE = "wl_session"
auth_lock = threading.Lock()


def hash_pw(pw, salt=None, iterations=PBKDF2_ITER):
    salt = salt or secrets.token_hex(16)
    return salt, hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), bytes.fromhex(salt), iterations).hex()


def load_users():
    """Benutzerliste; fehlt sie, wird der Start-Admin admin:admin angelegt (muss Passwort ändern)."""
    users = read_json(USERS_FILE, None)
    if users is not None and not (isinstance(users, dict) and isinstance(users.get("users"), dict)):
        # Nie admin:admin über eine vorhandene (falsch aufgebaute) Benutzerliste legen
        raise CorruptFile(f"Datei beschädigt: {os.path.basename(USERS_FILE)}")
    if users is None:
        salt, h = hash_pw("admin")
        users = {"users": {"admin": {"salt": salt, "hash": h, "iter": PBKDF2_ITER, "role": "admin",
                                     "created": int(time.time()), "mustChange": True}}}
        write_json(USERS_FILE, users)
        print("Benutzer admin:admin angelegt – Passwort bitte im Menü ändern", flush=True)
    return users


def verify_pw(u, pw):
    _, h = hash_pw(pw, u["salt"], u.get("iter", PBKDF2_ITER))
    return hmac.compare_digest(h, u["hash"])


def check_new_pw(pw):
    if not isinstance(pw, str) or len(pw) < MIN_PW:
        raise ValueError(f"Passwort zu kurz (mindestens {MIN_PW} Zeichen)")
    if len(pw) > 200:
        raise ValueError("Passwort zu lang")


def token_key(token):
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def new_session(user):
    token = secrets.token_urlsafe(32)
    with auth_lock:
        sessions = read_json(SESSIONS_FILE, {}, reset=True)
        now = time.time()
        sessions = {k: v for k, v in sessions.items() if v.get("exp", 0) > now}  # abgelaufene aufräumen
        sessions[token_key(token)] = {"user": user, "exp": now + SESSION_DAYS * 86400, "created": int(now)}
        write_json(SESSIONS_FILE, sessions)
    return token


def session_user(token):
    if not token:
        return None
    with auth_lock:
        s = read_json(SESSIONS_FILE, {}, reset=True).get(token_key(token))
        if not s or s.get("exp", 0) < time.time():
            return None
        return s["user"] if s["user"] in load_users()["users"] else None


def end_sessions(token=None, user=None, keep=None):
    """Eine Session (token) oder alle eines Benutzers beenden (außer keep)."""
    with auth_lock:
        sessions = read_json(SESSIONS_FILE, {}, reset=True)
        keep_key = token_key(keep) if keep else None
        if token:
            sessions.pop(token_key(token), None)
        if user:
            sessions = {k: v for k, v in sessions.items() if v.get("user") != user or k == keep_key}
        write_json(SESSIONS_FILE, sessions)


class LoginThrottle:
    """Höchstens 5 Fehlversuche je IP in 10 Minuten, danach warten (gegen Durchprobieren von Passwörtern)."""

    def __init__(self, limit=5, window=600):
        self.limit, self.window = limit, window
        self.fails = collections.defaultdict(collections.deque)
        self.lock = threading.Lock()

    def wait(self, ip):
        with self.lock:
            q, now = self.fails[ip], time.time()
            while q and q[0] < now - self.window:
                q.popleft()
            return int(q[0] + self.window - now) + 1 if len(q) >= self.limit else 0

    def fail(self, ip):
        with self.lock:
            self.fails[ip].append(time.time())

    def ok(self, ip):
        with self.lock:
            self.fails.pop(ip, None)


throttle = LoginThrottle()


def login(username, password, ip):
    wait = throttle.wait(ip)
    if wait:
        raise PermissionError(f"Zu viele Fehlversuche – bitte in {max(1, wait // 60)} Min. erneut versuchen")
    name = clean_text(username, 40).lower()
    u = load_users()["users"].get(name)
    # Unbekannter Name: trotzdem einen Hash rechnen, sonst verriete die kürzere Antwortzeit, welche Namen es gibt
    if not verify_pw(u or {"salt": "00" * 16, "hash": "", "iter": PBKDF2_ITER}, str(password or "")) or not u:
        throttle.fail(ip)
        raise PermissionError("Benutzername oder Passwort falsch")
    throttle.ok(ip)
    return name, new_session(name)


def me_payload(user):
    u = load_users()["users"][user]
    return {"user": user, "role": u.get("role", "user"), "mustChange": bool(u.get("mustChange"))}


def change_password(user, old, new, keep_token):
    with auth_lock:
        users = load_users()
        u = users["users"][user]
        if not verify_pw(u, str(old or "")):
            raise PermissionError("Bisheriges Passwort falsch")
        check_new_pw(new)
        u["salt"], u["hash"] = hash_pw(new)
        u["iter"], u["mustChange"] = PBKDF2_ITER, False
        write_json(USERS_FILE, users)
    end_sessions(user=user, keep=keep_token)  # andere Geräte abmelden
    return me_payload(user)


def users_list():
    return {"users": [{"username": n, "role": u.get("role", "user"), "created": u.get("created"),
                       "mustChange": bool(u.get("mustChange"))} for n, u in sorted(load_users()["users"].items())]}


def users_action(body, admin):
    """Benutzerverwaltung für Admins: add, reset (Passwort), role, delete."""
    action = body.get("action")
    name = clean_text(body.get("username"), 40).lower()
    with auth_lock:
        users = load_users()
        all_users = users["users"]
        if action == "add":
            if not USER_RE.match(name):
                raise ValueError("Benutzername: 2–32 Zeichen, nur a–z, 0–9, Punkt, Strich, Unterstrich")
            if name in all_users:
                raise ValueError("Benutzer gibt es schon")
            check_new_pw(body.get("password"))
            salt, h = hash_pw(body["password"])
            all_users[name] = {"salt": salt, "hash": h, "iter": PBKDF2_ITER, "role": "admin" if body.get("role") == "admin" else "user",
                               "created": int(time.time()), "mustChange": True}
        elif name not in all_users:
            raise ValueError("Benutzer nicht gefunden")
        elif action == "reset":
            check_new_pw(body.get("password"))
            u = all_users[name]
            u["salt"], u["hash"] = hash_pw(body["password"])
            u["iter"], u["mustChange"] = PBKDF2_ITER, True
        elif action == "role":
            if name == admin:
                raise ValueError("Die eigene Rolle kann man nicht ändern")
            all_users[name]["role"] = "admin" if body.get("role") == "admin" else "user"
        elif action == "delete":
            if name == admin:
                raise ValueError("Den eigenen Benutzer kann man nicht löschen")
            del all_users[name]
        else:
            raise ValueError("Unbekannte Aktion")
        write_json(USERS_FILE, users)
    if action in ("reset", "delete"):
        end_sessions(user=name)
    if action == "delete":
        import shutil
        shutil.rmtree(user_dir(name), ignore_errors=True)
    return users_list()
