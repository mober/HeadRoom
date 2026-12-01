"""Headroom – Watchlist für Aktien, Rohstoffe und Crypto mit Charts (nur Python-Standardbibliothek).

Module, von unten nach oben (jedes importiert nur aus den darüber genannten):
    config     Pfade (Programm, web/, Datenordner)
    storage    Datendateien lesen/schreiben, Eingaben bereinigen
    market     Yahoo Finance: Suche, Kerzen, Kurse, Cache, Schutz vor HTTP 429
    fx         Währungsumrechnung, Kurse der Watchlist
    scan       Swing-Setups (Ausbruch, Pullback, Squeeze) auf Tageskerzen
    auth       Benutzer, Passwörter, Sessions, Login-Bremse
    userdata   Watchlisten, Einstellungen, Positionen je Benutzer
    telegram   Telegram-Bot
    drawings   Zeichnungen (Ausnahme: importiert alerts erst beim Speichern, wegen sync_line_alerts)
    alerts     Kursalarme und ihre Prüfung
    transfer   Export/Import
    api        HTTP-Server und Endpunkte, main()
"""
