"""Zugriff auf Yahoo Finance: eine JSON-Abfrage mit Ausweich-Host, Protokoll langsamer Antworten und Schutz vor dem
Anfrage-Limit (HTTP 429 → Pause für alle Anfragen, RateGuard). Fehler → UpstreamError."""

import collections
import json
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

YAHOO_HOSTS = ("https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com")
USER_AGENT = "Mozilla/5.0"  # Yahoo antwortet mit langen Browser-Kennungen öfter mit 429
TIMEOUT = 15
SLOW_YAHOO = 1.0     # Sekunden: langsamere Yahoo-Antworten landen im Log (journalctl -u watchlist)


class UpstreamError(Exception):
    pass


class RateGuard:
    """Zählt Anfragen an Yahoo und pausiert nach einem 429 (Limit) alle Anfragen.

    Pause erst 60 s, bei erneutem 429 direkt danach doppelt so lang (höchstens 15 Min.); ein Erfolg setzt zurück.
    Während der Pause liefern die Caches ihre letzten Werte (cached() mit stale-Rückfall).
    """

    def __init__(self):
        self.lock = threading.Lock()
        self.until = 0.0
        self.backoff = 60
        self.sent = collections.deque()

    def check(self):
        if time.time() < self.until:
            raise UpstreamError(f"Yahoo-Limit erreicht – Pause bis {time.strftime('%H:%M:%S', time.localtime(self.until))}")

    def hit(self):
        with self.lock:
            now = time.time()
            self.sent.append(now)
            while self.sent and self.sent[0] < now - 3600:
                self.sent.popleft()

    def limited(self):
        with self.lock:
            self.until = time.time() + self.backoff
            self.backoff = min(self.backoff * 2, 900)
            print(f"Yahoo meldet 429 – Pause {int(self.until - time.time())} s", flush=True)

    def ok(self):
        if time.time() >= self.until:
            self.backoff = 60

    def status(self):
        with self.lock:
            now = time.time()
            while self.sent and self.sent[0] < now - 3600:
                self.sent.popleft()
            return {"requestsLastHour": len(self.sent), "cooldownUntil": self.until if self.until > now else None}


guard = RateGuard()
def slow_log(host, path, t0, result, always=False):
    """Langsame oder gescheiterte Yahoo-Anfragen protokollieren. Nur Host und Pfad-Art, keine Suchbegriffe."""
    took = time.time() - t0
    if always or took > SLOW_YAHOO:
        kind = "/".join(path.split("/")[:4])  # z. B. /v8/finance/chart – ohne Symbol
        print(f"Yahoo {'langsam' if result == 'ok' else 'Fehler'}: {host.split('//')[1]} {kind} {took:.1f} s ({result})", flush=True)


def yahoo(path, params):
    guard.check()
    query = urllib.parse.urlencode(params)
    last = None
    for host in YAHOO_HOSTS:
        req = urllib.request.Request(f"{host}{path}?{query}", headers={"User-Agent": USER_AGENT})
        guard.hit()
        t0 = time.time()
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                data = json.loads(r.read().decode("utf-8"))
            slow_log(host, path, t0, "ok")
            guard.ok()
            return data
        except urllib.error.HTTPError as e:
            slow_log(host, path, t0, f"HTTP {e.code}")
            if e.code == 429:  # Limit: sofort pausieren, nicht noch den zweiten Host anfragen
                guard.limited()
                raise UpstreamError("Yahoo-Limit erreicht – kurze Pause") from None
            if e.code == 404:
                try:
                    return json.loads(e.read().decode("utf-8"))
                except Exception:
                    raise UpstreamError("Titel nicht gefunden") from None
            last = f"Yahoo antwortet mit HTTP {e.code}"
        except Exception as e:  # Netzwerk, Zeitüberschreitung, kaputtes JSON
            slow_log(host, path, t0, e.__class__.__name__, always=True)
            last = f"Yahoo nicht erreichbar ({e.__class__.__name__})"
    raise UpstreamError(last or "Yahoo nicht erreichbar")
