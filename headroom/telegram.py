"""Telegram-Bot: Konto verbinden, Nachrichten senden, Befehle empfangen (Long-Polling)."""

import json
import os
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from .auth import USER_RE, load_users
from .config import DATA
from .storage import read_json, user_dir, write_json

# telegram.json je Benutzer: {chatId, chatName, linked}. Verbinden: Die App holt einen Einmal-Code, der Link
# t.me/<bot>?start=<code> öffnet Telegram, der Bot bekommt "/start <code>" (Long-Polling, kein Webhook nötig).
# Bot-Token nur aus der Umgebung (TELEGRAM_BOT_TOKEN, auf dem Server /etc/watchlist/telegram.env) – nie im Repo.

TG_TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
TG_API = os.environ.get("TELEGRAM_API", "https://api.telegram.org").rstrip("/")  # für Tests umstellbar
APP_URL = os.environ.get("HEADROOM_URL", "").strip()  # Link in Nachrichten, z. B. https://maxheadroom23.org/headroom/
TG_LINK_TTL = 900           # Sekunden, die ein Verbindungs-Code gilt
tg_lock = threading.Lock()
tg_codes = {}               # Code → (Benutzer, gültig bis)
tg_bot = {"username": None}

def tg_call(method, params=None, timeout=15):
    if not TG_TOKEN:
        raise RuntimeError("Telegram ist nicht eingerichtet")
    req = urllib.request.Request(f"{TG_API}/bot{TG_TOKEN}/{method}", data=json.dumps(params or {}).encode("utf-8"),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = json.loads(r.read().decode("utf-8"))
    if not data.get("ok"):
        raise RuntimeError(data.get("description") or "Telegram-Fehler")
    return data.get("result")


def load_tg(user):
    data = read_json(os.path.join(user_dir(user), "telegram.json"), {})
    return data if isinstance(data, dict) else {}


def tg_notify(user, text):
    """Nachricht an den verbundenen Telegram-Chat des Benutzers (ohne Verbindung: nichts tun)."""
    chat = load_tg(user).get("chatId")
    if chat and TG_TOKEN:
        tg_call("sendMessage", {"chat_id": chat, "text": text, "disable_web_page_preview": True})


def tg_bot_name():
    if TG_TOKEN and not tg_bot["username"]:
        try:
            tg_bot["username"] = tg_call("getMe").get("username")
        except Exception as e:
            print(f"Telegram getMe fehlgeschlagen ({e.__class__.__name__})", flush=True)
    return tg_bot["username"]


def telegram_status(user):
    tg = load_tg(user)
    return {"configured": bool(TG_TOKEN), "bot": tg_bot_name(), "linked": bool(tg.get("chatId")), "chatName": tg.get("chatName", "")}


def telegram_action(body, user):
    action = body.get("action")
    if action == "link":
        bot = tg_bot_name()
        if not bot:
            raise ValueError("Telegram ist auf dem Server nicht eingerichtet")
        code = secrets.token_urlsafe(12)
        with tg_lock:
            now = time.time()
            for c in [c for c, (_, exp) in tg_codes.items() if exp < now]:
                del tg_codes[c]
            tg_codes[code] = (user, now + TG_LINK_TTL)
        return {**telegram_status(user), "url": f"https://t.me/{bot}?start={code}", "expires": int(now + TG_LINK_TTL)}
    if action == "unlink":
        write_json(os.path.join(user_dir(user), "telegram.json"), {})
        return telegram_status(user)
    if action == "test":
        if not load_tg(user).get("chatId"):
            raise ValueError("Noch nicht mit Telegram verbunden")
        try:
            tg_notify(user, "✅ Testnachricht von Headroom – Kursalarme kommen hier an.")
        except Exception as e:
            raise ValueError(f"Telegram: {e}") from e
        return telegram_status(user)
    raise ValueError("Unbekannte Aktion")


def tg_handle(msg):
    """Eine eingehende Nachricht an den Bot: /start <code> verbindet, /stop trennt."""
    chat = (msg.get("chat") or {}).get("id")
    text = (msg.get("text") or "").strip()
    if not chat or not text.startswith("/"):
        return
    cmd, _, arg = text.partition(" ")
    cmd = cmd.split("@")[0]
    if cmd == "/start" and arg:
        with tg_lock:
            user, exp = tg_codes.pop(arg.strip(), (None, 0))
        if user and exp >= time.time() and user in load_users()["users"]:
            frm = msg.get("from") or {}
            name = (frm.get("username") and "@" + frm["username"]) or frm.get("first_name") or ""
            write_json(os.path.join(user_dir(user), "telegram.json"), {"chatId": chat, "chatName": name, "linked": int(time.time())})
            tg_call("sendMessage", {"chat_id": chat,
                                     "text": f"✅ Verbunden mit dem Headroom-Konto „{user}“. Kursalarme kommen ab jetzt hier an. Trennen: /stop"})
        else:
            tg_call("sendMessage", {"chat_id": chat,
                                     "text": "Der Link ist abgelaufen oder ungültig. Bitte in Headroom unter Einstellungen → Kursalarme neu verbinden."})
    elif cmd == "/stop":
        users_dir = os.path.join(DATA, "users")
        for n in os.listdir(users_dir) if os.path.isdir(users_dir) else []:
            if USER_RE.match(n) and load_tg(n).get("chatId") == chat:
                write_json(os.path.join(user_dir(n), "telegram.json"), {})
        tg_call("sendMessage", {"chat_id": chat, "text": "Getrennt – dieser Chat bekommt keine Kursalarme mehr."})
    else:
        tg_call("sendMessage", {"chat_id": chat, "text": "Hallo! Ich melde Kursalarme aus Headroom. Verbinden: in Headroom unter "
                                                          "Einstellungen → Kursalarme auf „Mit Telegram verbinden“ tippen."})


def tg_poll_loop():
    offset = None
    while True:
        try:
            params = {"timeout": 50, "allowed_updates": ["message"]}
            if offset is not None:
                params["offset"] = offset
            updates = tg_call("getUpdates", params, timeout=60)
            for u in updates:
                offset = u["update_id"] + 1
                if u.get("message"):
                    try:
                        tg_handle(u["message"])
                    except Exception as e:
                        print(f"Telegram-Nachricht nicht verarbeitet ({e.__class__.__name__})", flush=True)
        except Exception as e:
            print(f"Telegram getUpdates fehlgeschlagen ({e.__class__.__name__}) – neuer Versuch in 30 s", flush=True)
            time.sleep(30)
