"""Pfade: Programmordner, Oberfläche (web/) und Datenordner."""

import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # Ordner über headroom/
WEB = os.path.join(ROOT, "web")
# Datenordner: auf dem Server von systemd (StateDirectory) bzw. per WATCHLIST_DATA vorgegeben, lokal ./data
DATA = os.environ.get("WATCHLIST_DATA") or os.environ.get("STATE_DIRECTORY") or os.path.join(ROOT, "data")
