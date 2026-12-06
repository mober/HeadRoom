"""HTTP-Server: statische Dateien, Anmelden/Abmelden (Cookies) und die /api-Endpunkte aus routes.py."""

import argparse
import gzip
import http.cookies
import json
import os
import threading
import time
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .alerts import alert_loop
from .auth import COOKIE, SESSION_DAYS, end_sessions, load_users, login, me_payload, session_user
from .cache import cache, enable_swr, fresh_only
from .config import DATA, WEB
from .routes import BODY_LIMIT, DEFAULT_BODY_LIMIT, NotFound, Request, dispatch
from .storage import CorruptFile
from .telegram import TG_TOKEN, tg_bot_name, tg_poll_loop
from .yahoo import UpstreamError, guard

# ---------------------------------------------------------------- HTTP

SLOW_REQUEST = 1.5  # Sekunden: langsamere /api/-Anfragen landen im Log (journalctl -u watchlist)

MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
        ".ico": "image/x-icon", ".json": "application/json", ".webmanifest": "application/manifest+json"}


class Handler(BaseHTTPRequestHandler):
    server_version = "Headroom/1.0"

    def log_message(self, fmt, *args):
        if args and str(args[1]) not in ("200", "304"):
            super().log_message(fmt, *args)

    # --- Anmeldung
    def token(self):
        c = http.cookies.SimpleCookie()
        try:
            c.load(self.headers.get("Cookie", ""))
        except http.cookies.CookieError:
            return None
        return c[COOKIE].value if COOKIE in c else None

    def client_ip(self):
        # X-Forwarded-For nur glauben, wenn die Anfrage vom Proxy auf demselben Rechner kommt (Caddy). Läuft die App
        # direkt im Netz (--host 0.0.0.0), könnte sonst jeder den Header fälschen und die Login-Bremse umgehen.
        # Letzter Eintrag: den hängt der nächstgelegene Proxy an, frühere Einträge kann der Browser vorgeben.
        peer = self.client_address[0]
        fwd = self.headers.get("X-Forwarded-For") or ""
        if peer in ("127.0.0.1", "::1") and fwd.strip():
            return fwd.split(",")[-1].strip()
        return peer

    def cookie_header(self, token, max_age):
        # Ohne Path gilt das Cookie für .../api/* (Verzeichnis der Login-Anfrage) – lokal /api, online /headroom/api
        secure = "; Secure" if self.headers.get("X-Forwarded-Proto") == "https" else ""
        return f"{COOKIE}={token}; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}"

    def send_json(self, obj, status=200, headers=()):
        if isinstance(obj, dict) and self.path.startswith("/api/"):
            st = guard.status()
            if st["cooldownUntil"]:
                obj = {**obj, "cooldownUntil": st["cooldownUntil"]}  # Browser zeigt dann einen Hinweis
        body = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        # Charts sind bis zu 1,5 MB groß – komprimiert ein Bruchteil davon (wichtig unterwegs am Handy)
        zipped = len(body) > 2048 and "gzip" in (self.headers.get("Accept-Encoding") or "")
        if zipped:
            body = gzip.compress(body, compresslevel=5)
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        if zipped:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        t0 = time.time()
        url = urllib.parse.urlparse(self.path)
        try:
            if not url.path.startswith("/api/"):
                return self.serve_static(url.path)
            user = session_user(self.token())
            if url.path == "/api/me":
                return self.send_json(me_payload(user)) if user else self.send_json({"error": "Nicht angemeldet"}, 401)
            req = Request(user, urllib.parse.parse_qs(url.query), token=self.token())
            # fresh=1: Abfrage im Hintergrund (Takt im Browser) – lieber auf Yahoo warten als einen alten Stand liefern
            with fresh_only(req.arg("fresh") == "1"):
                self.answer("GET", url.path, req)
        except CorruptFile as e:  # Benutzer- oder Sitzungsdatei beschädigt
            self.send_json({"error": str(e)}, 500)
        finally:
            took = time.time() - t0
            if took > SLOW_REQUEST and url.path.startswith("/api/"):
                print(f"Langsame Anfrage: GET {url.path} {took:.1f} s", flush=True)

    def do_POST(self):
        url = urllib.parse.urlparse(self.path)
        # Nur JSON annehmen: fremde Webseiten können per Formular kein JSON schicken (Schutz vor CSRF)
        if not self.headers.get("Content-Type", "").startswith("application/json"):
            return self.send_json({"error": "Nur application/json"}, 415)
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return self.send_json({"error": "Ungültige Länge"}, 400)
        if length > BODY_LIMIT.get(url.path, DEFAULT_BODY_LIMIT):
            return self.send_json({"error": "Anfrage zu groß"}, 413)
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            return self.send_json({"error": "Ungültiges JSON"}, 400)
        if not isinstance(body, dict):
            return self.send_json({"error": "Ungültige Anfrage"}, 400)
        if url.path == "/api/login":
            try:
                name, token = login(body.get("username"), body.get("password"), self.client_ip())
            except CorruptFile as e:
                return self.send_json({"error": str(e)}, 500)
            except PermissionError as e:
                return self.send_json({"error": str(e)}, 401)
            except (ValueError, TypeError) as e:
                return self.send_json({"error": str(e)}, 400)
            return self.send_json(me_payload(name), headers=[("Set-Cookie", self.cookie_header(token, SESSION_DAYS * 86400))])
        if url.path == "/api/logout":
            if self.token():
                end_sessions(token=self.token())
            return self.send_json({"ok": True}, headers=[("Set-Cookie", self.cookie_header("", 0))])
        try:
            user = session_user(self.token())
        except CorruptFile as e:
            return self.send_json({"error": str(e)}, 500)
        self.answer("POST", url.path, Request(user, body=body, token=self.token()))

    def answer(self, method, path, req):
        """Endpunkt aus routes.py aufrufen und Fehler in HTTP-Status übersetzen."""
        if not req.user:
            return self.send_json({"error": "Nicht angemeldet"}, 401)
        try:
            return self.send_json(dispatch(method, path, req))
        except NotFound:
            return self.send_json({"error": "Nicht gefunden"}, 404)
        except CorruptFile as e:
            return self.send_json({"error": str(e)}, 500)
        except UpstreamError as e:
            return self.send_json({"error": str(e)}, 502)
        except PermissionError as e:
            return self.send_json({"error": str(e)}, 403)
        except (ValueError, KeyError, TypeError) as e:
            return self.send_json({"error": str(e)}, 400)

    def serve_static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        full = os.path.realpath(os.path.join(WEB, path.lstrip("/")))
        if not full.startswith(WEB + os.sep) or not os.path.isfile(full):
            return self.send_json({"error": "Nicht gefunden"}, 404)
        with open(full, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(os.path.splitext(full)[1], "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)


def main():
    ap = argparse.ArgumentParser(description="Headroom – Watchlist für Aktien, Rohstoffe und Crypto")
    ap.add_argument("--port", type=int, default=8001)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()
    load_users()  # legt beim ersten Start admin:admin an
    # Yahoo-Antworten überleben Neustarts; abgelaufene gibt es sofort, aktualisiert wird im Hintergrund
    os.makedirs(DATA, exist_ok=True)
    cache.open_db(os.path.join(DATA, "cache.sqlite"))
    enable_swr()
    threading.Thread(target=alert_loop, name="alerts", daemon=True).start()
    if TG_TOKEN:
        threading.Thread(target=tg_poll_loop, name="telegram", daemon=True).start()
        print(f"Telegram-Bot: @{tg_bot_name() or '?'}", flush=True)
    else:
        print("Telegram nicht eingerichtet (TELEGRAM_BOT_TOKEN fehlt) – Alarme werden nur in der App angezeigt", flush=True)
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    url = f"http://localhost:{args.port}"
    print(f"Headroom läuft auf {url}  (Beenden mit Strg+C)")
    if not args.no_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
