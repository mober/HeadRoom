"""Datendateien: atomar schreiben, beschädigte Dateien nie still überschreiben; Hilfen für Eingaben."""

import json
import os
import re
import tempfile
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


def clean_text(v, limit=80):
    return re.sub(r"\s+", " ", str(v or "")).strip()[:limit]


def user_dir(user):
    return os.path.join(DATA, "users", user)

SYMBOL_RE = re.compile(r"^[A-Za-z0-9.\-=^&]{1,30}$")
