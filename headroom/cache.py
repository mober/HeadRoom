"""Zwischenspeicher für Yahoo-Antworten (Arbeitsspeicher + SQLite) und cached(): frisch → aus dem Speicher,
abgelaufen → im laufenden Server sofort der alte Wert und Neuladen im Hintergrund (stale-while-revalidate),
Yahoo nicht erreichbar → letzter bekannter Wert."""

import contextlib
import json
import sqlite3
import threading
import time

from .yahoo import UpstreamError


class TTLCache:
    """Zwischenspeicher für Yahoo-Antworten: im Arbeitsspeicher und – nach open_db() – zusätzlich in SQLite, damit
    nach einem Neustart (Deploy) sofort der letzte Stand da ist statt erst nach den Yahoo-Abfragen."""

    def __init__(self):
        self.data = {}
        self.lock = threading.Lock()
        self.db = None

    def open_db(self, path, keep_days=7):
        db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)  # autocommit
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=NORMAL")
        db.execute("CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, t REAL NOT NULL, value TEXT NOT NULL)")
        db.execute("DELETE FROM cache WHERE t < ?", (time.time() - keep_days * 86400,))
        self.db, self.keep_days, self.writes = db, keep_days, 0

    @staticmethod
    def dbkey(key):
        try:
            return json.dumps(key, separators=(",", ":"))
        except (TypeError, ValueError):
            return None

    def entry(self, key):
        """(Zeitpunkt, Wert) oder None – erst Arbeitsspeicher, dann SQLite."""
        with self.lock:
            hit = self.data.get(key)
            if hit or not self.db:
                return hit
            k = self.dbkey(key)
            row = k and self.db.execute("SELECT t, value FROM cache WHERE key = ?", (k,)).fetchone()
            if not row:
                return None
            try:
                hit = (row[0], json.loads(row[1]))
            except ValueError:
                return None
            self.data[key] = hit
            return hit

    def get(self, key, ttl):
        hit = self.entry(key)
        if hit and time.time() - hit[0] < ttl:
            return hit[1]
        return None

    def stale(self, key):
        hit = self.entry(key)
        return hit[1] if hit else None

    def set(self, key, value):
        now = time.time()
        with self.lock:
            self.data[key] = (now, value)
            if len(self.data) > 2000:  # grob aufräumen
                for k in sorted(self.data, key=lambda k: self.data[k][0])[:500]:
                    del self.data[k]
            k = self.db and self.dbkey(key)
            if k:
                try:
                    self.db.execute("INSERT OR REPLACE INTO cache (key, t, value) VALUES (?, ?, ?)",
                                    (k, now, json.dumps(value, separators=(",", ":"))))
                    self.writes += 1
                    if self.writes % 1000 == 0:
                        self.db.execute("DELETE FROM cache WHERE t < ?", (now - self.keep_days * 86400,))
                except (TypeError, ValueError, sqlite3.Error) as e:
                    print(f"Cache-DB: {key[0]} nicht gespeichert ({e.__class__.__name__}: {e})", flush=True)
        return value


cache = TTLCache()


# Stale-while-revalidate: Ist ein Eintrag abgelaufen, gibt es sofort den alten Wert und Yahoo wird im Hintergrund
# gefragt – der Browser fragt kurz darauf noch einmal nach (app.js). Nur im laufenden Server (main), nicht in Tests,
# und nie für Abfragen, die frische Werte brauchen (Preisalarme: fresh_only()).
SWR = False
refresh_pool = None  # ThreadPoolExecutor, von enable_swr() angelegt
refreshing = set()
refreshing_lock = threading.Lock()
_tl = threading.local()


def enable_swr(workers=4):
    global SWR, refresh_pool
    from concurrent.futures import ThreadPoolExecutor
    refresh_pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="refresh")
    SWR = True


@contextlib.contextmanager
def fresh_only(on=True):
    """Innerhalb dieses Blocks liefert cached() keine abgelaufenen Werte (außer Yahoo ist nicht erreichbar)."""
    old = getattr(_tl, "fresh", False)
    _tl.fresh = on
    try:
        yield
    finally:
        _tl.fresh = old


def wants_fresh():
    return getattr(_tl, "fresh", False)


def refresh_later(key, fn):
    with refreshing_lock:
        if key in refreshing:
            return
        refreshing.add(key)

    def run():
        try:
            cache.set(key, fn())
        except Exception:  # Yahoo-Fehler: der alte Wert bleibt, nächster Versuch bei der nächsten Anfrage
            pass
        finally:
            with refreshing_lock:
                refreshing.discard(key)

    refresh_pool.submit(run)


def cached(key, ttl, fn, swr=True):
    hit = cache.entry(key)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    if hit and swr and SWR and not wants_fresh():
        refresh_later(key, fn)
        return hit[1]
    try:
        return cache.set(key, fn())
    except UpstreamError:
        old = cache.stale(key)
        if old is not None:
            return old
        raise
