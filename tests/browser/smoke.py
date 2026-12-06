"""Rauchtest im Browser: startet einen Testserver mit leerem Datenordner, meldet einen Admin an und lässt Chrome
(ohne Fenster) die App am Desktop und in Handy-Breite durchklicken (smoke.js). Prüft Ansichten, Knöpfe, Adressen,
Design/Währung und dass in der Konsole kein Fehler auftaucht.

    python3 tests/browser/smoke.py            # Chrome wird gesucht; ohne Chrome: übersprungen (Exit 0)
    python3 tests/browser/smoke.py --require  # ohne Chrome: Fehler
    CHROME=/pfad/zu/chrome python3 tests/browser/smoke.py

Braucht Netz (Kurse von Yahoo) und dauert gut eine Minute. Läuft auch vor jedem Deploy (deploy/deploy.sh).
"""

import html
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
HERE = os.path.dirname(os.path.abspath(__file__))
CHROME_PATHS = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "google-chrome", "google-chrome-stable", "chromium", "chromium-browser",
]
VIEWPORTS = [("Desktop", "1400,900"), ("Handy", "500,900")]  # Chrome ohne Fenster rendert mindestens 500 px breit


def find_chrome():
    if os.environ.get("CHROME"):
        return os.environ["CHROME"]
    for p in CHROME_PATHS:
        found = p if os.path.isabs(p) and os.path.exists(p) else shutil.which(p)
        if found:
            return found
    return None


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def prepare_data(data):
    """Admin mit Sitzung und einer Position, in einem eigenen Prozess (DATA wird beim Import festgelegt)."""
    code = (
        "from headroom import auth, userdata\n"
        "auth.load_users()\n"
        "userdata.positions_action({'symbol': 'AAPL', 'qty': 10, 'price': 150, 'currency': 'USD'}, 'admin')\n"
        "print(auth.new_session('admin'))\n"
    )
    out = subprocess.run([sys.executable, "-c", code], cwd=ROOT, env={**os.environ, "WATCHLIST_DATA": data},
                         capture_output=True, text=True, check=True)
    return out.stdout.strip().splitlines()[-1]


def proxy(app_port, token, script):
    """Vor den Testserver: setzt das Sitzungs-Cookie und hängt smoke.js an index.html."""
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def forward(self, body=None):
            req = urllib.request.Request(f"http://127.0.0.1:{app_port}{self.path}", data=body, method=self.command)
            if self.headers.get("Content-Type"):
                req.add_header("Content-Type", self.headers["Content-Type"])
            req.add_header("Cookie", f"wl_session={token}")
            try:
                r = urllib.request.urlopen(req, timeout=120)
                code = r.status
            except urllib.error.HTTPError as e:
                r, code = e, e.code
            data = r.read()
            ctype = r.headers.get("Content-Type", "text/plain")
            if r.headers.get("Content-Encoding") == "gzip":
                import gzip
                data = gzip.decompress(data)
            if self.path.split("?")[0] in ("/", "/index.html"):
                data = data.replace(b"</body>", b"<script>" + script + b"</script></body>", 1)
            try:
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass  # Chrome hat die Seite schon fertig ausgegeben und die Verbindung geschlossen

        def do_GET(self):
            self.forward()

        def do_POST(self):
            self.forward(self.rfile.read(int(self.headers.get("Content-Length") or 0)))

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def run_chrome(chrome, url, size, profile):
    out = subprocess.run([chrome, "--headless=new", f"--user-data-dir={profile}", "--hide-scrollbars", "--no-first-run",
                          f"--window-size={size}", "--virtual-time-budget=120000", "--dump-dom", url],
                         capture_output=True, text=True, timeout=300)
    found = re.findall(r'<pre id="smoke-result">(.*?)</pre>', out.stdout, re.S)
    if not found:
        return {"checks": [], "errors": [], "crash": "kein Ergebnis von smoke.js (Seite nicht geladen oder zu langsam?)"}
    return json.loads(html.unescape(found[-1]))


def main():
    chrome = find_chrome()
    if not chrome:
        print("Rauchtest übersprungen: kein Chrome gefunden (CHROME=… setzen)")
        return 1 if "--require" in sys.argv else 0
    tmp = tempfile.mkdtemp(prefix="headroom-smoke-")
    data = os.path.join(tmp, "data")
    os.makedirs(data)
    token = prepare_data(data)
    port = free_port()
    server = subprocess.Popen([sys.executable, "server.py", "--no-browser", "--port", str(port)], cwd=ROOT,
                              env={**os.environ, "WATCHLIST_DATA": data}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    failed = 0
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/api/me", timeout=1)
            except urllib.error.HTTPError:
                break  # 401 = Server läuft
            except OSError:
                time.sleep(0.2)
        with open(os.path.join(HERE, "smoke.js"), "rb") as f:
            front = proxy(port, token, f.read())
        url = f"http://127.0.0.1:{front.server_port}/"
        for label, size in VIEWPORTS:
            t0 = time.time()
            res = run_chrome(chrome, url, size, os.path.join(tmp, "chrome-" + label))
            bad = [c for c in res["checks"] if not c["ok"]]
            print(f"{label}: {len(res['checks']) - len(bad)}/{len(res['checks'])} Prüfungen ok ({time.time() - t0:.0f} s)")
            for c in bad:
                print(f"  ✗ {c['name']}" + (f" – {c['detail']}" if c["detail"] else ""))
            if res.get("crash"):
                print(f"  ✗ Abbruch: {res['crash']}")
            failed += len(bad) + (1 if res.get("crash") or not res["checks"] else 0)
        front.shutdown()
    finally:
        server.terminate()
        server.wait(timeout=10)
        shutil.rmtree(tmp, ignore_errors=True)
    print("Rauchtest " + ("bestanden" if not failed else f"fehlgeschlagen ({failed})"))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
