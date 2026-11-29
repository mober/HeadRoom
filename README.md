# Watchlist

Eigene Watchlist für Aktien, Rohstoffe, Indizes, ETFs und Crypto – Titel suchen, als Favoriten speichern
(automatisch nach Assetklasse und bei Aktien nach Sektor gruppiert) und per Klick den Chart ansehen.

- **Keine API-Keys, keine Abhängigkeiten:** nur Python 3.9+ (Standardbibliothek). Kurse von Yahoo Finance.
- Chart: TradingView Lightweight Charts 4.2.0 (CDN), Kerzen/Linie/Fläche, Volumen, MA20/50/200, Bollinger Bänder 20/2 (`bollinger()` in app.js),
  Zeitrahmen 5 Min bis 1 Monat, ganze Historie bei Tag/Woche/Monat.

## Starten

```bash
./start.sh                     # → http://localhost:8001 (öffnet den Browser)
python3 server.py --port 8080 --no-browser
python3 server.py --host 0.0.0.0   # im Heimnetz erreichbar (ohne Passwort!)
```

Auf dem Mac: `start.command` per Doppelklick.

## Bedienung

Zeitraum-Knöpfe unter dem Chart (1T, 5T, 1M, 6M, YTD, 1J, 5J, Max) wählen Kerzengröße und Ausschnitt. Liste: ⇅ sortiert
(manuell, Name, Gewinner, Verlierer; mit/ohne Gruppen), bei manueller Sortierung per Drag & Drop umsortieren
(auch in andere Gruppen). Zeichnungen: ⌘Z / ⇧⌘Z (Strg+Z / Strg+Y).

Chart wie bei TradingView: Mausrad zoomt, Ziehen verschiebt, Ziehen an den Achsen staucht/streckt,
Doppelklick auf eine Achse setzt sie zurück. Knöpfe oben rechts: Auto, Log, Ansicht zurücksetzen, Vollbild.
Schalter **Vor-/Nachbörse** (nur 5 Min, 15 Min, 1 Std): zeigt den außerbörslichen Handel als blasse Kerzen;
welche Kerzen außerhalb liegen, markiert der Server anhand der Handelszeiten je Tag von Yahoo (7. Feld der Kerze = 1).

**Sprachen Deutsch/Englisch** (`web/i18n.js`, als erstes Skript): ohne Wahl die Systemsprache (Deutsch, sonst
Englisch), umschaltbar im Menü (`localStorage.lang`, lädt neu). Texte im Code als `L("deutsch", "english")`, Zahlen
und Daten über `LOCALE`, festes HTML über `STATIC_EN`. Gruppennamen bleiben deutsch gespeichert und werden nur in der
Anzeige übersetzt (`grp()`), ebenso deutsche Standardnamen (`dname()`) und Fehlermeldungen des Servers (`serverMsg()`).

**Menü ☰ (Einstellungen, je Browser gespeichert in `localStorage.settings`):** Design Hell/Dunkel/System,
Farbschema (`web/schemes.js`: 6 Presets mit Akzent und getönten Hintergründen je Hell/Dunkel, `localStorage.scheme`,
wird im `<head>` angewendet),
Kurse in Originalwährung oder Euro (jede Kerze mit dem Wechselkurs ihres Zeitpunkts; aktueller Kurs und Tagesänderung
mit Stunden-Wechselkursen, damit Liste, Kopf und Chart übereinstimmen), Chart-Ansicht beim Öffnen, drei gleitende
Durchschnitte mit eigener Periode und SMA/EMA, Export/Import (Favoriten, Zeichnungen, Einstellungen als JSON),
Tastenkürzel.

**Zeichenwerkzeuge** (Leiste links im Chart): Trendlinie, Strahl, horizontale und vertikale Linie, Rechteck,
Fibonacci-Retracement, Messen (Preis-/Zeitspanne), Text. Zeichnen per Klick – Klick oder Ziehen. Anklicken wählt aus
(Farbe, Löschen), Ziehen verschiebt, Griffe ändern einzelne Punkte. Magnet rastet an Eröffnung/Hoch/Tief/Schluss ein.
Zeichnungen gelten je Titel für alle Zeitrahmen und liegen in `data/drawings.json`.

| Taste | Wirkung |
|---|---|
| `Alt+T` / `Alt+H` / `Alt+V` / `Alt+F` | Trendlinie / Horizontale / Vertikale / Fibonacci |
| `Esc` | Zeichnen abbrechen, Auswahl aufheben |
| `Entf` / `⌫` | gewählte Zeichnung löschen |
| `←` / `→` | Chart verschieben |
| `Alt+R`, `L`, `A`, `F` | Ansicht zurücksetzen, Log-Skala, Auto-Skala, Vollbild |

- `/` springt in die Suche, Pfeiltasten + Enter wählen einen Treffer, ☆ speichert ihn.
- Pfeiltasten ↑/↓ (außerhalb der Suche) wandern durch die Favoriten.
- ⋯ an jeder Zeile: verschieben, Gruppe ändern (eigene Gruppen möglich), entfernen.
- Kurse in der Liste alle 60 s (Sammelabfrage `spark` à 20 Titel, Futures einzeln alle 2 Min.), Chart alle 60 s neu.
- Live-Kurs des geöffneten Titels (`/api/live`): alle 5 s bei offenem Markt, 15 s vor-/nachbörslich, 5 Min. bei
  geschlossener Börse; Status „Handel läuft / Börse geschlossen · Stand …“ unter dem Kurs.
- Schutz vor dem Yahoo-Limit: nach HTTP 429 pausiert der Server alle Anfragen (60 s, verdoppelt bis 15 Min.) und
  liefert die letzten bekannten Werte; Hinweis in der Seitenleiste. Anfragen der letzten Stunde: Menü ☰ → Über bzw. `/api/status`.

## Aufbau

- `server.py` – HTTP-Server mit Cache; Endpoints `/api/search?q=`, `/api/chart?symbol=&interval=5m|15m|1h|1d|1wk|1mo&ext=1`,
  `/api/quotes?symbols=a,b` (Kurs, Tagesänderung, 1-Monats-Sparkline), `GET /api/favorites` (nur noch die **Vorlage**
  für den ersten Besuch). `&cur=EUR` an `/api/chart` und `/api/quotes` rechnet um (`chart_in`, `quote_in`, Wechselkurse
  `<SRC><DST>=X`, Pence/Cent über `MINOR_CCY`). Einordnung in Gruppen: `classify()`. **POST ist abgeschaltet** (405):
  Der Server speichert nichts; die alten Aktionen (`/api/favorites`, `/api/drawings`, `/api/import`) gehen nur mit
  `ALLOW_SERVER_WRITES=1`.
- **Favoriten und Zeichnungen liegen im Browser jedes Besuchers** (`localStorage.favorites`, `localStorage.drawings`
  je Symbol). Beim ersten Besuch kopiert `loadFavs()` die Vorlage des Servers; die Aktionen add/remove/regroup/move/reorder
  macht `favApi()` in app.js. Export/Import (Menü ☰ → Daten) arbeiten nur mit dem Browser, „Startliste wiederherstellen“
  lädt die Vorlage neu. `start()` läuft erst nach `DOMContentLoaded`, sonst öffnet die App einen Titel, bevor draw.js da ist.
- `data/favorites.json` – Vorlage/Startliste für neue Besucher (lokal angelegt aus `DEFAULT_FAVS`, nicht im Git).
- `web/index.html`, `web/app.js`, `web/style.css` – Oberfläche ohne Build-Schritt; `web/osc.js` – RSI 14 und MACD 12/26/9
  als eigene, synchronisierte Fenster unter dem Chart (je ein eigenes Lightweight-Chart, Reihen mit Leerpunkten für gleiche Indizes); `web/draw.js` – Zeichenwerkzeuge (SVG über dem Chart); `web/settings.js` – Menü ☰.

Kurse je nach Börse bis zu 15 Min. verzögert. Kein Anlagerat.
