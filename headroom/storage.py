"""Datendateien: atomar schreiben, beschädigte Dateien nie still überschreiben, je Datei eine Sperre für
Lesen → Ändern → Schreiben (edit_doc); Hilfen für Eingaben."""

import contextlib
import copy
import json
import os
import re
import tempfile
import threading
import time

from .config import DATA

# ---------------------------------------------------------------- Dateien

class CorruptFile(Exception):
    """Eine Datendatei ist kein gültiges JSON. Bewusst kein ValueError, damit sie nicht als 400 durchrutscht."""


def read_json(path, default, reset=False):
    """Fehlende Datei → default. Kaputte Datei → CorruptFile; die Datei bleibt unangetastet, damit sie niemand
    mit dem Standardwert überschreibt (früher: still default → beim nächsten Speichern waren die Daten weg).
    reset=True nur für entbehrliche Daten (Sessions): kaputte Datei als <name>.corrupt-<zeit> beiseitelegen, default."""
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default
    except ValueError as e:  # auch UnicodeDecodeError
        if reset:
            aside = f"{path}.corrupt-{int(time.time())}"
            os.replace(path, aside)
            print(f"Beschädigte Datei {path} beiseitegelegt als {aside} ({e})", flush=True)
            return default
        print(f"Beschädigte Datei {path}: {e} – bitte prüfen oder aus der Sicherung holen", flush=True)
        raise CorruptFile(f"Datei beschädigt: {os.path.basename(path)}") from None


def write_json(path, data):
    """Atomar schreiben (Temp-Datei, fsync, umbenennen), damit auch nach Absturz/Stromausfall nie eine halbe
    oder leere Datei entsteht."""
    folder = os.path.dirname(path)
    os.makedirs(folder, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=folder, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise


# ---------------------------------------------------------------- Dokumente: eine Sperre je Datei
# Alle Benutzerdaten gehen über read_doc / edit_doc / write_doc. Die Sperre gilt je Datei (also je Benutzer und Art),
# ist wiedereintrittsfähig (edit_doc darf Funktionen aufrufen, die dieselbe Datei lesen) und hält über Lesen, Ändern und
# Schreiben, damit sich zwei gleichzeitige Änderungen (zwei Geräte, Alarm-Prüfung) nie gegenseitig überschreiben.

_locks = {}
_locks_guard = threading.Lock()


def lock_for(path):
    with _locks_guard:
        return _locks.setdefault(os.path.abspath(path), threading.RLock())


def user_file(user, name):
    return os.path.join(user_dir(user), name)


def read_doc(path, default, kind=None):
    """Datei lesen; fehlt sie oder hat sie nicht den Typ kind (dict/list), eine Kopie von default."""
    with lock_for(path):
        data = read_json(path, None)
    if data is None or (kind is not None and not isinstance(data, kind)):
        return copy.deepcopy(default)
    return data


class Doc:
    """Inhalt einer Datei in edit_doc: doc.data lesen, ändern oder ganz ersetzen."""

    def __init__(self, data):
        self.data = data


def _dump(data):
    return json.dumps(data, sort_keys=True, ensure_ascii=False)


@contextlib.contextmanager
def edit_doc(path, default, kind=None):
    """with edit_doc(pfad, {}) as doc: doc.data[...] = ... – gesperrt lesen, ändern, schreiben. Geschrieben wird nur,
    wenn sich etwas geändert hat, und nicht, wenn im Block ein Fehler auftritt (dann bleibt die Datei wie sie war)."""
    with lock_for(path):
        doc = Doc(read_doc(path, default, kind))
        before = _dump(doc.data)
        yield doc
        if _dump(doc.data) != before:
            write_json(path, doc.data)


def write_doc(path, data):
    """Datei ganz ersetzen (gesperrt, atomar)."""
    with lock_for(path):
        write_json(path, data)


# ---------------------------------------------------------------- Eingaben

def clean_text(v, limit=80):
    return re.sub(r"\s+", " ", str(v or "")).strip()[:limit]


def user_dir(user):
    return os.path.join(DATA, "users", user)

SYMBOL_RE = re.compile(r"^[A-Za-z0-9.\-=^&]{1,30}$")
