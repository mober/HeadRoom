#!/usr/bin/env python3
"""Headroom – Watchlist für Aktien, Rohstoffe und Crypto mit Charts.

Nur Python-Standardbibliothek. Kurse und Suche kommen von Yahoo Finance (ohne API-Key).
Der Code liegt im Paket headroom/ (Übersicht in headroom/__init__.py); diese Datei startet nur den Server.

    python3 server.py                  → http://localhost:8001
    python3 server.py --port 8080 --no-browser
    python3 server.py --host 0.0.0.0   → im Heimnetz erreichbar
"""

from headroom.api import main

if __name__ == "__main__":
    main()
