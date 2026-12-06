"""HTTP-Server: statische Dateien und /api-Endpunkte."""

import argparse
import gzip
import http.cookies
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .alerts import alert_loop, alerts_action, load_alerts
from .auth import (
    COOKIE,
    SESSION_DAYS,
    change_password,
    end_sessions,
    load_users,
    login,
    me_payload,
    session_user,
    users_action,
    users_list,
)
from .config import DATA, WEB
from .cryptodash import crypto_overview
from .drawings import load_drawings, save_drawings
from .fx import CCY_RE, chart_in, facts_in, live_in, quotes
from . import market
from .market import INTERVALS, SLOW_REQUEST, UpstreamError, fresh_only, guard, search
from .momentum import momentum
from .portfolio import portfolio
from .regime import regime
from .scan import scan
from .storage import SYMBOL_RE, CorruptFile, clean_text
from .telegram import (
    TG_TOKEN,
    telegram_action,
    telegram_status,
    tg_bot_name,
    tg_poll_loop,
)
from .transfer import export_all, import_all
from .userdata import (
    favorites_action,
    favorites_payload,
    load_favs,
    load_positions,
    load_prefs,
    positions_action,
    save_prefs,
)

# ---------------------------------------------------------------- HTTP

MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
        ".ico": "image/x-icon", ".json": "application/json", ".webmanifest": "application/manifest+json"}

PUBLIC_API = {"/api/login", "/api/logout", "/api/me"}  # ohne Anmeldung erreichbar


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
        try:
            # fresh=1: Abfrage im Hintergrund (Takt im Browser) – lieber auf Yahoo warten als einen alten Stand liefern
            with fresh_only("fresh=1" in urllib.parse.urlparse(self.path).query.split("&")):
                self.handle_get()
        except CorruptFile as e:
            self.send_json({"error": str(e)}, 500)
        finally:
            took = time.time() - t0
            path = urllib.parse.urlparse(self.path).path
            if took > SLOW_REQUEST and path.startswith("/api/"):
                print(f"Langsame Anfrage: GET {path} {took:.1f} s", flush=True)

    def handle_get(self):
        url = urllib.parse.urlparse(self.path)
        if not url.path.startswith("/api/"):
            return self.serve_static(url.path)
        qs = urllib.parse.parse_qs(url.query)
        arg = lambda k, d="": (qs.get(k) or [d])[0]
        user = session_user(self.token())
        if url.path == "/api/me":
            return self.send_json(me_payload(user)) if user else self.send_json({"error": "Nicht angemeldet"}, 401)
        if not user:
            return self.send_json({"error": "Nicht angemeldet"}, 401)
        try:
            if url.path == "/api/search":
                q = clean_text(arg("q"), 60)
                return self.send_json(search(q) if q else {"query": "", "results": []})
            if url.path == "/api/chart":
                sym, tf = arg("symbol"), arg("interval", "1d")
                if not SYMBOL_RE.match(sym) or tf not in INTERVALS:
                    return self.send_json({"error": "Ungültiges Symbol oder Intervall"}, 400)
                cur = arg("cur").upper()
                return self.send_json(chart_in(sym, tf, arg("ext") == "1", cur if CCY_RE.match(cur) else ""))
            if url.path == "/api/facts":
                sym, cur = arg("symbol"), arg("cur").upper()
                if not SYMBOL_RE.match(sym):
                    return self.send_json({"error": "Ungültiges Symbol"}, 400)
                return self.send_json(facts_in(sym, cur if CCY_RE.match(cur) else ""))
            if url.path == "/api/quotes":
                syms = [s for s in arg("symbols").split(",") if SYMBOL_RE.match(s)][:100]
                cur = arg("cur").upper()
                return self.send_json(quotes(syms, cur if CCY_RE.match(cur) else ""))
            if url.path == "/api/crypto":  # Daten aus dem Crypto-Dashboard (headroom/cryptodash.py)
                return self.send_json(crypto_overview())
            if url.path == "/api/momentum":  # Ranking nach relativer Stärke (headroom/momentum.py)
                syms = [s for s in arg("symbols").split(",") if SYMBOL_RE.match(s)][:100]
                cur = arg("cur").upper()
                return self.send_json(momentum(syms, cur if CCY_RE.match(cur) else ""))
            if url.path == "/api/regime":  # Marktampel (headroom/regime.py)
                return self.send_json(regime())
            if url.path == "/api/scan":  # Swing-Setups (headroom/scan.py)
                syms = [s for s in arg("symbols").split(",") if SYMBOL_RE.match(s)][:100]
                return self.send_json(scan(syms))
            if url.path == "/api/favorites":
                return self.send_json(favorites_payload(load_favs(user)))
            if url.path == "/api/status":
                return self.send_json(guard.status())
            if url.path == "/api/live":
                sym, cur = arg("symbol"), arg("cur").upper()
                if not SYMBOL_RE.match(sym):
                    return self.send_json({"error": "Ungültiges Symbol"}, 400)
                return self.send_json(live_in(sym, cur if CCY_RE.match(cur) else ""))
            if url.path == "/api/export":
                return self.send_json(export_all(user))
            if url.path == "/api/drawings":
                sym = arg("symbol")
                if not SYMBOL_RE.match(sym):
                    return self.send_json({"error": "Ungültiges Symbol"}, 400)
                return self.send_json({"symbol": sym, "drawings": load_drawings(user).get(sym, [])})
            if url.path == "/api/me/prefs":
                return self.send_json({"prefs": load_prefs(user)})
            if url.path == "/api/alerts":
                return self.send_json({"alerts": load_alerts(user)})
            if url.path == "/api/positions":
                return self.send_json({"positions": load_positions(user)})
            if url.path == "/api/portfolio":  # Depot-Übersicht in Euro (headroom/portfolio.py)
                return self.send_json(portfolio(user))
            if url.path == "/api/telegram":
                return self.send_json(telegram_status(user))
            if url.path == "/api/users":
                if me_payload(user)["role"] != "admin":
                    return self.send_json({"error": "Nur für Admins"}, 403)
                return self.send_json(users_list())
        except UpstreamError as e:
            return self.send_json({"error": str(e)}, 502)
        return self.send_json({"error": "Nicht gefunden"}, 404)

    def do_POST(self):
        url = urllib.parse.urlparse(self.path)
        # Nur JSON annehmen: fremde Webseiten können per Formular kein JSON schicken (Schutz vor CSRF)
        if not self.headers.get("Content-Type", "").startswith("application/json"):
            return self.send_json({"error": "Nur application/json"}, 415)
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length > (20_000_000 if url.path == "/api/import" else 500_000):
                return self.send_json({"error": "Anfrage zu groß"}, 413)
            body = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(body, dict):
                raise ValueError("Ungültige Anfrage")
            if url.path == "/api/login":
                name, token = login(body.get("username"), body.get("password"), self.client_ip())
                return self.send_json(me_payload(name), headers=[("Set-Cookie", self.cookie_header(token, SESSION_DAYS * 86400))])
            if url.path == "/api/logout":
                end_sessions(token=self.token()) if self.token() else None
                return self.send_json({"ok": True}, headers=[("Set-Cookie", self.cookie_header("", 0))])
            user = session_user(self.token())
            if not user:
                return self.send_json({"error": "Nicht angemeldet"}, 401)
            if url.path == "/api/me/password":
                return self.send_json(change_password(user, body.get("old"), body.get("new"), self.token()))
            if url.path == "/api/me/prefs":
                return self.send_json(save_prefs(user, body.get("prefs")))
            if url.path == "/api/users":
                if me_payload(user)["role"] != "admin":
                    return self.send_json({"error": "Nur für Admins"}, 403)
                return self.send_json(users_action(body, user))
            if url.path == "/api/import":
                return self.send_json(import_all(body, user))
            if url.path == "/api/drawings":
                sym = str(body.get("symbol", ""))
                if not SYMBOL_RE.match(sym):
                    raise ValueError("Ungültiges Symbol")
                return self.send_json(save_drawings(user, sym, body.get("drawings")))
            if url.path == "/api/favorites":
                return self.send_json(favorites_action(body, user))
            if url.path == "/api/alerts":
                return self.send_json(alerts_action(body, user))
            if url.path == "/api/positions":
                return self.send_json(positions_action(body, user))
            if url.path == "/api/telegram":
                return self.send_json(telegram_action(body, user))
            return self.send_json({"error": "Nicht gefunden"}, 404)
        except CorruptFile as e:
            return self.send_json({"error": str(e)}, 500)
        except PermissionError as e:
            return self.send_json({"error": str(e)}, 403 if url.path != "/api/login" else 401)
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
    market.cache.open_db(os.path.join(DATA, "cache.sqlite"))
    market.enable_swr()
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
