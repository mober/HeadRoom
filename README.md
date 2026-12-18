# Headroom

Eigene Watchlist für Aktien, Rohstoffe, Indizes, ETFs und Crypto – Titel suchen, als Favoriten speichern
(automatisch nach Assetklasse und bei Aktien nach Sektor gruppiert) und per Klick den Chart ansehen.

- **Keine API-Keys, keine Abhängigkeiten:** nur Python 3.9+ (Standardbibliothek). Kurse von Yahoo Finance.
- Chart: TradingView Lightweight Charts 4.2.0 (lokal in `web/vendor/`, unverändert aus dem npm-Paket, Apache-2.0), Kerzen/Linie/Fläche, Volumen, MA20/50/200, Bollinger Bänder 20/2 (`bollinger()` in indicators.js),
  Zeitrahmen 5 Min, 15 Min, 1 Std, 4 Std (aus Stundenkerzen zusammengesetzt, `aggregate_hours()`), Tag, Woche, Monat;
  ganze Historie bei Tag/Woche/Monat. Unter dem Chart Kacheln mit Spannen, ATH, Performance und **Kennzahlen**
  (Volumen gegenüber dem 30-Tage-Schnitt, bei Aktien Marktkapitalisierung und KGV aus Yahoos Kennzahlen-Zeitreihen,
  Dividendenrendite aus den Dividenden der letzten 12 Monate; `/api/facts`, `facts_in()` in headroom/fx.py). Yahoo führt
  die Kennzahlen nicht für jede Börse (z. B. fehlen sie bei .DE) – dann entfallen die Felder.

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
Schalter **Vor-/Nachbörse** (nur 5 Min bis 4 Std): zeigt den außerbörslichen Handel als blasse Kerzen;
welche Kerzen außerhalb liegen, markiert der Server anhand der Handelszeiten je Tag von Yahoo (7. Feld der Kerze = 1).

**Sprachen Deutsch/Englisch** (`web/i18n.js`, als erstes Skript): ohne Wahl die Systemsprache (Deutsch, sonst
Englisch), umschaltbar im Menü (`localStorage.lang`, lädt neu). Texte im Code als `L("deutsch", "english")`, Zahlen
und Daten über `LOCALE`, festes HTML über `STATIC_EN`. Gruppennamen bleiben deutsch gespeichert und werden nur in der
Anzeige übersetzt (`grp()`), ebenso deutsche Standardnamen (`dname()`) und Fehlermeldungen des Servers (`serverMsg()`).

**Menü ☰ (Einstellungen, je Browser gespeichert in `localStorage.settings`):** Design Hell/Dunkel/System,
Farbschema (`web/schemes.js`: 6 Presets mit Akzent und getönten Hintergründen je Hell/Dunkel, `localStorage.scheme`,
wird im `<head>` angewendet),
Kurse in Originalwährung oder Euro (jede Kerze mit dem Wechselkurs ihres Zeitpunkts; aktueller Kurs und Tagesänderung
mit Stunden-Wechselkursen, damit Liste, Kopf und Chart übereinstimmen). Das Umschalten ist sofort da: Kurse, Charts
und Kennzahlen liegen je Währung im Zwischenspeicher des Browsers, fehlende rechnet die App mit dem zuletzt bekannten
Wechselkurs je Titel (`fxHint` im localStorage) vor, bis die genauen Daten nachgeladen sind. Chart-Ansicht beim Öffnen, drei gleitende
Durchschnitte mit eigener Periode und SMA/EMA, Export/Import (Favoriten, Zeichnungen, Einstellungen als JSON),
Tastenkürzel.

**Zeichenwerkzeuge** (Leiste links im Chart): Trendlinie, Strahl, paralleler Kanal, horizontale und vertikale Linie,
Rechteck, Fibonacci-Retracement, Messen (Preis-/Zeitspanne), Long/Short-Position, Text. Zeichnen per Klick – Klick oder Ziehen;
Kanal: dritter Klick setzt die Breite; Position: Einstieg, Ziel, Stop klicken (Long/Short ergibt sich aus der Lage des
Ziels, angezeigt werden Ziel/Stop in % und das Chance-Risiko-Verhältnis). Anklicken wählt aus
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
- ⋯ an jeder Zeile: verschieben, Gruppe ändern (eigene Gruppen möglich), in eine andere Liste kopieren/verschieben, entfernen.
- **Mehrere Listen:** Der Name über der Liste („Watchlist ▾“) wählt die Liste und legt neue an, benennt um, sortiert
  und löscht (bis 50 Listen, je 1.000 Titel; die letzte Liste bleibt). Ein Titel darf in mehreren Listen stehen,
  Zeichnungen gelten je Titel in allen Listen. ☆ bezieht sich auf die aktive Liste; welche aktiv ist, merkt sich jedes
  Gerät (`localStorage.activeList`). Kurse werden nur für die aktive Liste geladen.
- Kurse in der Liste alle 60 s (Sammelabfrage `spark` à 20 Titel, Futures einzeln alle 2 Min.), Chart alle 60 s neu.
- Live-Kurs des geöffneten Titels (`/api/live`): alle 5 s bei offenem Markt, 15 s vor-/nachbörslich, 5 Min. bei
  geschlossener Börse; Status „Handel läuft / Börse geschlossen · Stand …“ unter dem Kurs.
- Schutz vor dem Yahoo-Limit: nach HTTP 429 pausiert der Server alle Anfragen (60 s, verdoppelt bis 15 Min.) und
  liefert die letzten bekannten Werte; Hinweis in der Seitenleiste. Anfragen der letzten Stunde: Menü ☰ → Über bzw. `/api/status`.

## Telegram-Bot für Kursalarme anlegen

Einmalig nötig, damit ausgelöste Alarme per Telegram ankommen. Ohne Bot funktionieren die Alarme auch, sie erscheinen
dann nur in der App.

1. **Bot erstellen:** In Telegram den offiziellen **@BotFather** öffnen (blauer Haken – auf den genauen Namen achten)
   und `/newbot` senden.
   - **Name:** frei wählbar, wird im Chat angezeigt, z. B. `Headroom Alarme`.
   - **Benutzername:** eindeutig, muss auf `bot` enden, z. B. `headroom_alarm_bot`. Darüber findet man den Bot
     (`t.me/<benutzername>`).
2. **Token sichern:** BotFather antwortet mit einem Token der Form `123456789:AA…`. Das Token ist der Schlüssel zum
   Bot – wer es hat, kann in seinem Namen Nachrichten senden. Nicht ins Repo, nicht in Chats oder Tickets kopieren.
3. **Optional, aber hilfreich** (alles bei @BotFather):
   - `/setdescription` – Text, den man vor dem ersten „Starten“ sieht, z. B. „Kursalarme aus Headroom. Verbinden in
     der App unter ☰ → Kursalarme.“
   - `/setuserpic` – Bild, z. B. `web/icons/icon-512.png`.
   - `/setcommands` – Befehlsliste für das Menü im Chat:
     ```
     start - Mit Headroom verbinden (Link aus der App nutzen)
     stop - Keine Kursalarme mehr an diesen Chat
     ```
   - `/setjoingroups` → **Disable**: Der Bot ist nur für Einzelchats gedacht.
4. **Token auf dem Server ablegen** (Details in `deploy/README.md`, Abschnitt „Telegram“):
   ```
   ssh maxheadroom
   install -d -m 700 /etc/watchlist
   read -rsp "Bot-Token: " T && printf 'TELEGRAM_BOT_TOKEN=%s\n' "$T" > /etc/watchlist/telegram.env && unset T
   chmod 600 /etc/watchlist/telegram.env && systemctl restart watchlist
   journalctl -u watchlist -n 5      # muss "Telegram-Bot: @<benutzername>" zeigen
   ```
   Lokal genügt `TELEGRAM_BOT_TOKEN=… ./start.sh` (dann aber nicht gleichzeitig mit dem Server: Telegram liefert
   die Nachrichten an den Bot nur an einen Abrufer aus).
5. **Konto verbinden:** In Headroom ☰ → Kursalarme → „Mit Telegram verbinden“ → „Telegram öffnen“ → im Chat mit dem
   Bot „Starten“ tippen. Die App zeigt danach „Telegram verbunden“; „Testnachricht“ prüft den Weg. Jeder Benutzer
   verbindet sein eigenes Konto; `/stop` im Chat oder „Trennen“ in der App hebt die Verbindung auf.

**Token austauschen** (z. B. wenn es versehentlich weitergegeben wurde): bei @BotFather `/revoke` → Bot wählen → neues
Token wie in Schritt 4 ablegen. Bestehende Verbindungen bleiben erhalten, weil sie an der Chat-ID hängen, nicht am Token.

## Tests

```bash
python3 -m unittest discover -s tests     # Listen, Export/Import, Alarme, Positionen, Depot-Übersicht, Marktampel, Ranking, Crypto-Dashboard, Telegram, Datendateien, Anmeldung/Rechte, Währungen, Kursdaten, Suche, Endpunkt-Tabelle, fehlende Namen/Importe – ohne Netz
python3 tests/browser/smoke.py            # Rauchtest im Browser (Chrome ohne Fenster, braucht Netz, ~15 s)
```

Der Rauchtest startet einen Testserver mit leerem Datenordner und angemeldetem Admin und klickt die App am Desktop und
in Handy-Breite durch (`tests/browser/smoke.js`): Depot, Heatmap, Ranking, Chart, Suche, Zeichnen mit Rückgängig, Menüs, Takte,
Design und Währung. Geprüft wird je Schritt, dass genau die richtige Ansicht sichtbar ist (Knopf, Adresse, auf dem Handy
vorn) und am Ende, dass die Konsole keinen Fehler zeigt. `deploy/deploy.sh` führt ihn am committeten Stand aus
(`SKIP_SMOKE=1` überspringt ihn). Ohne Chrome wird er übersprungen (`--require` macht daraus einen Fehler).

Linter (Regeln in `ruff.toml`, muss ohne Meldung durchlaufen):

```bash
ruff check .                  # Installation z. B. per „pipx install ruff“, ohne Installation: uvx ruff check .
ruff check --fix .            # Import-Reihenfolge u. Ä. automatisch richten
```

## Aufbau

- `server.py` startet nur den Server; der Code liegt im Paket `headroom/` (jedes Modul importiert nur aus den davor genannten; einzige Ausnahme: `drawings` ruft beim Speichern `alerts` auf):
  `config` (Pfade), `storage` (Datendateien, Eingaben bereinigen; Benutzerdaten nur über `read_doc`/`edit_doc`/`write_doc` – eine
  Sperre je Datei über Lesen, Ändern und Schreiben, geschrieben wird nur bei Änderung und nie nach einem Fehler), `assets` (Einordnung in Gruppen), `yahoo` (Abfrage mit
  Ausweich-Host, Schutz vor 429), `cache` (Zwischenspeicher, `cached()`), `market` (Suche, Kerzen, Kurse, Live-Kurs),
  `fx` (Währungsumrechnung, Kurse der Liste), `auth` (Benutzer, Sessions, Login-Bremse), `userdata` (Listen, Einstellungen,
  Positionen), `portfolio` (Depot-Übersicht), `scan` (Swing-Setups), `regime` (Marktampel), `momentum` (Ranking), `cryptodash` (Daten des Crypto-Dashboards), `telegram`, `drawings`, `alerts`, `transfer` (Export/Import), `routes` (Endpunkte als Tabelle `GET`/`POST`, Prüfung der Eingaben, `ADMIN_ONLY`),
  `api` (HTTP: Cookies, Anmelden/Abmelden, JSON/gzip, Fehler → Statuscode, statische Dateien, `main()`).
  Neuer Endpunkt: Funktion in `routes.py` schreiben und in `GET` oder `POST` eintragen – die Zugangsprüfung in
  `tests/test_auth.py` erfasst ihn automatisch.
- Zwischenspeicher (`cache.TTLCache`): Yahoo-Antworten im Arbeitsspeicher und in `data/cache.sqlite`, damit nach einem
  Neustart sofort der letzte Stand da ist. Abgelaufene Einträge liefert `cached()` sofort und fragt Yahoo im Hintergrund
  (stale-while-revalidate); der Browser lädt 5 s später mit `&fresh=1` nach, ebenso sein 60-s-Takt. `fresh=1`,
  `fresh_only()` (Preisalarme) und der Live-Kurs warten dagegen immer auf frische Werte. Antworten ab 2 KB gehen
  gzip-komprimiert raus. Im Browser liegen die letzten Kurse je Währung im localStorage (`quoteSnap`).
- Endpoints `/api/search?q=`, `/api/chart?symbol=&interval=5m|15m|1h|4h|1d|1wk|1mo&ext=1`, `/api/facts?symbol=`,
  `/api/quotes?symbols=a,b` (Kurs, Tagesänderung, 1-Monats-Sparkline), `/api/live`, `GET/POST /api/favorites`
  (Listen: createList, renameList, deleteList, moveList; Titel mit `list`: add, remove, regroup, move, reorder,
  copyTo, moveTo, reset), `GET/POST /api/drawings`, `GET /api/export`, `POST /api/import`.
  `&cur=EUR` an `/api/chart` und `/api/quotes` rechnet um (`chart_in`, `convert_quote` in `headroom/fx.py`, Wechselkurse `<SRC><DST>=X`,
  Pence/Cent über `MINOR_CCY`). Einordnung in Gruppen: `classify()`.
- **Benutzerkonten:** Alle `/api/*` außer `/api/login`, `/api/logout`, `/api/me` verlangen eine Anmeldung (Cookie
  `wl_session`, HttpOnly, SameSite=Lax, 90 Tage; auf dem Server per `X-Forwarded-Proto` auch Secure). Benutzer in
  `data/users.json` (PBKDF2-SHA256, 200.000 Runden, nie Klartext), Sessions in `data/sessions.json` (nur SHA-256 des Tokens).
  Beim ersten Start legt der Server **`admin:admin`** an (`mustChange`, Hinweis in der App). Login-Bremse: 5 Fehlversuche
  je IP in 10 Min. Admins verwalten Benutzer im Menü ☰ (`/api/users`: add, reset, role, delete); jeder ändert sein
  Passwort selbst (`/api/me/password`, meldet andere Geräte ab).
- **Daten je Benutzer:** `data/users/<name>/favorites.json` (`{"lists": [{id, name, items}]}`; das alte Format mit nur
  `items` wird beim ersten Laden zur Liste „Watchlist“, Kopie in `favorites.v1.json`), `drawings.json`, `prefs.json`.
  Neue Benutzer starten mit einer Liste „Watchlist“ aus der Startliste `data/favorites.json` (aus `DEFAULT_FAVS`). Einstellungen (Sprache, Design, Farbschema, Währung,
  Chart-Standard, Sortierung …) liegen weiter im localStorage, `web/account.js` gleicht sie nach dem Login mit
  `/api/me/prefs` ab (Server gewinnt, Änderungen alle 2 s zurück) und löscht sie beim Abmelden vom Gerät. Alle Schlüssel im
  localStorage stehen mit Zuordnung in `STORAGE_KEYS` (`web/util.js`): `sync` (Einstellung des Kontos, abgeglichen),
  `account` (Zwischenstand mit Daten des Kontos, z. B. Kurse der Liste, Depotwerte), `device`, `legacy`. Beim Abmelden
  und wenn sich auf dem Gerät ein anderes Konto anmeldet (Schlüssel `owner`, etwa nach abgelaufener Sitzung) löscht
  `clearAccountData()` alles mit `sync` und `account`. Neuer Schlüssel → dort eintragen, sonst schlägt der Rauchtest an.
- `web/index.html`, `web/style.css` – Oberfläche ohne Build-Schritt. Skripte (klassisch, teilen sich den globalen Bereich, Reihenfolge in `index.html`):
  `util.js` (Hilfen, api, Menü, Ereignisse `on`/`emit` zwischen den Skripten – Liste der Ereignisse dort, Takte
  `poll({every, run, when})` für alles, was regelmäßig nachlädt: nur bei sichtbarem Tab, zurück im Tab sofort wenn fällig,
  nie doppelt), `state.js` (Einstellungen, Zustand), `views.js` (Ansichten im Hauptbereich: Chart, Depot, Heatmap, Ranking – genau eine
  sichtbar; neue Ansicht = Element in `index.html` + `registerView(name, {el, hash, btn, onShow, onHide})`, öffnen mit
  `showView(name)`, Adresse beim Laden über `routeFromHash()`), `lists.js` (Favoriten laden/ändern, mehrere Listen), `list.js` (Anzeige, Gruppen, Sortieren, Drag & Drop),
  `list-menu.js` (Menü je Zeile), `quotes.js` (Kurse alle 60 s), `search.js` (Suche, Tasten),
  `indicators.js` (MA, Bollinger), `chart.js` (Chart, Legende), `detail.js` (Kopf, Kacheln, openSymbol), `live.js` (Live-Kurs), `app.js` (Theme, Start); `web/osc.js` – RSI 14 und MACD 12/26/9
  als eigene, synchronisierte Fenster unter dem Chart (je ein eigenes Lightweight-Chart, Reihen mit Leerpunkten für gleiche Indizes); `web/draw.js` – Zeichenwerkzeuge (SVG über dem Chart: Zustand, Umrechnung, Rückgängig, Speichern; `draw-shapes.js` – SVG je Zeichnung; `draw-input.js` – Werkzeugleiste, Maus/Touch); `web/portfolio.js` – Depot-Übersicht; `web/regime.js` – Marktampel; `web/heatmap.js` – Heatmap; `web/ranking.js` – Ranking nach relativer Stärke; `web/cryptodash.js` – Crypto-Lage; `web/settings.js` – Menü ☰; `web/account.js` – Login, Abgleich der Einstellungen, Passwort, Benutzerverwaltung.

**Kursalarme (Telegram):** Glocke 🔔 neben dem Stern → Ziel-Kurs (vorbelegt mit dem aktuellen Kurs; darüber =
„steigt auf“, darunter = „fällt auf“) und optional eine Notiz. Auch an einer gewählten horizontalen Linie im Chart
(🔔 in der Leiste der Zeichnung). Aktive Alarme erscheinen als gestrichelte Linie im Chart. Der Server prüft jede
Minute (`check_alerts`, gleiche Sammelabfragen/Caches wie die Liste), ein Alarm löst einmal aus und lässt sich unter
☰ → Kursalarme wieder scharf schalten (↻). Ausgelöste Alarme schickt der Bot per Telegram; verbunden wird unter
☰ → Kursalarme („Mit Telegram verbinden“ → Link → in Telegram „Starten“; `/stop` im Chat trennt). Kurse der Alarme sind
in Originalwährung (in der Euro-Ansicht wird die Linie umgerechnet). Ohne `TELEGRAM_BOT_TOKEN` laufen Alarme nur in
der App. Daten: `data/users/<name>/alerts.json`, `telegram.json`.

Weitere Alarmarten (`kind` im Alarm, ohne = `price`):
- **Tagesbewegung** (`move`): im Formular „Alarm bei → Tagesbewegung in %“, z. B. „steigt heute um mindestens 5 %“.
- **Trendlinie/Strahl** (`line`): 🔔 in der Leiste einer gewählten Trendlinie oder eines Strahls. Löst aus, wenn der Kurs
  die nach rechts verlängerte Linie durchbricht (im Chart gestrichelt verlängert, 🔔 am rechten Rand). Der Server
  rechnet wie das Chart in Kerzen, nicht in Kalendertagen (`bar_axis`, `line_level`): Wert der Linie an der letzten
  Kerze des Zeitrahmens, in dem der Alarm angelegt wurde, logarithmisch, wenn die Log-Skala an war. Verschieben der
  Linie zieht den Alarm mit (`sync_line_alerts`); danach bestimmt die nächste Prüfung nur die Seite neu, ohne
  auszulösen (`resync`). Wird die Linie gelöscht, bleibt der Alarm mit den letzten Punkten stehen.

**Positionen:** Aktentasche 💼 neben der Glocke → Stückzahl und Einstandskurs je Stück, wahlweise in der
Handelswährung des Titels oder in Euro (wie im Depot-Auszug; gespeichert mit `currency`). Einstand als gepunktete Linie
im Chart, unter dem Titel Wert und Gewinn/Verlust, in der Watchlist der Gewinn/Verlust in % neben dem Symbol.
Einstand in Handelswährung: in der Euro-Ansicht zum heutigen Kurs umgerechnet (`fx` in den Kursen), ohne Währungseffekt.
Einstand in Euro: in der Euro-Ansicht unverändert, der Gewinn/Verlust enthält also den Währungseffekt; in der
Originalansicht zum heutigen Kurs in die Handelswährung umgerechnet. Daten: `data/users/<name>/positions.json`, auch in
Export/Import.

**Depot-Übersicht:** Knopf „💼 Depot“ über der Liste (sobald es Positionen gibt, mit Gesamtwert und Tagesänderung)
bzw. `#depot`. Zeigt alle Positionen aus allen Listen zusammen, immer in Euro: Gesamtwert, Einstand,
Gewinn/Verlust, heute; Performance über 1 Woche, 1/3/6 Monate, seit 1.1., 1/3/5 Jahre (Klick wählt den Ausschnitt im
Chart des Depotwerts); Aufteilung nach Assetklasse, Aktien nach Sektor (Einordnung aus der Watchlist) und
Handelswährung; Tabelle aller Positionen mit Einstand, sortierbar nach Kategorie (mit Zwischensummen), Wert, Name,
Änderung und Gewinn/Verlust (Wahl gemerkt in `localStorage.pfSort`; Klick auf eine Zeile öffnet den Chart). Die Spalte
Änderung zeigt wahlweise heute, 7 Tage oder 1 Monat in % und € (`localStorage.pfChg`; je Position `perf` vom Server:
heutiger Kurs gegen den letzten Schluss vor 7 Tagen bzw. 1 Monat, Zwischensummen auf den Wert zu Beginn). **Export (CSV)** lädt die Positionen in
dieser Reihenfolge mit Summenzeile herunter (`depot-JJJJ-MM-TT.csv`; Deutsch mit Semikolon und Dezimalkomma für Excel,
Englisch mit Komma und Punkt; UTF-8 mit BOM). Server: `/api/portfolio` (`headroom/portfolio.py`):
Kurs und Tagesänderung wie in der Liste (`quotes`), Verlauf aus den Tageskerzen in Euro (`chart_in`, 5 Jahre), Tage
ohne Kurs mit dem letzten Schluss aufgefüllt. Der Verlauf rechnet mit den **heutigen Stückzahlen** – Käufe und
Verkäufe kennt die App nicht; vor dem ersten Kurs eines jüngeren Titels zählt dessen erster Kurs (`fullFrom`, in der
App mit * markiert). Letzter Stand im Browser (`pfSnap`, wird beim Abmelden gelöscht).

**Heatmap:** Knopf ▦ über der Liste bzw. `#heatmap` – eine Kachel je Titel der aktiven Liste, gruppiert nach
Assetklasse (Squarified Treemap). Farbe = Änderung **heute**, über **7 Tage** oder **1 Monat** in 7 Stufen (volle Farbe ab
±3 / ±8 / ±15 %, um 0 grau), Zahl auf jeder Kachel; Größe **gleich** oder **nach Depotwert** (nur Positionen, Euro aus
`/api/portfolio`). Daten wie in der Liste (`state.quotes`: Tagesänderung bzw. 1-Monats-Verlauf), keine eigene Abfrage.
Hover zeigt alle drei Zeiträume, Klick öffnet den Chart; Wahl gemerkt in `hmPeriod` / `hmSize`.

**Relative Stärke (Ranking):** Knopf 🏆 über der Liste bzw. `#ranking` – Titel der aktiven Liste nach
Momentum-Score = Mittel der Renditen über 3, 6 und 12 Monate (der letzte Monat zählt nicht mit; ohne 6 bzw. 12 Monate
Verlauf reichen zwei Zeiträume, ohne 3 Monate kein Score). Spalten: Score, 1/3/6/12 Monate, Abstand zur 200-Tage-Linie
und zum 52-Wochen-Hoch; Klick auf eine Überschrift sortiert (`rkSort`), Filter nach Assetklasse, Rang innerhalb der
gezeigten Titel (oberes/unteres Viertel markiert). Die Liste sortiert über ⇅ ebenfalls nach „Momentum“. Server:
`/api/momentum?symbols=&cur=` (`headroom/momentum.py`, Tageskerzen wie im Chart, in der angezeigten Währung); Browser
alle 30 Min., letzter Stand in `rankSnap` (wird beim Abmelden gelöscht).

**Crypto-Dashboard:** Läuft auf demselben Server das Crypto-Dashboard (`/opt/crypto-dashboard`, Port 8000), zeigt
Headroom dessen Daten: in der Detailansicht eines Coins den Bereich **Crypto-Lage** – Stimmungs-Score (−100 Angst bis
+100 Gier) mit Lage, Empfehlung und Signalen (nur BTC, ETH, SOL), Liquidationen der letzten 24 h für den Coin und gesamt
(Long/Short-Anteil, Binance/Bybit/OKX), Fear & Greed und BTC-Dominanz – und in der Marktampel eine Zeile mit Fear & Greed
und den Liquidationen. Server: `/api/crypto` (`headroom/cryptodash.py`) fragt `/api/sentiment` und
`/api/liq-overview?window=24h` des Dashboards ab (Adresse `CRYPTO_DASHBOARD_URL`, Standard `http://127.0.0.1:8000`;
Zwischenspeicher 2 Min., Fehler 1 Min.). Ohne Dashboard (z. B. lokal) bleibt alles ausgeblendet; zum Testen lokal:
`ssh -N -L 8000:127.0.0.1:8000 maxheadroom`. Browser alle 5 Min., letzter Stand in `cryptoSnap`.

**Marktampel:** Knopf oben neben dem Konto – **Risk-on**, **Neutral** oder **Risk-off** mit Punktzahl. Je Signal +1, 0
oder −1: S&P 500, Nasdaq 100, DAX und Bitcoin über (+1) oder unter (−1) ihrer 200-Tage-Linie, VIX unter 20 (+1), 20–30
(0), ab 30 (−1); Summe ab +2 Risk-on, ab −2 Risk-off. Klick zeigt die Signale, Klick auf ein Signal dessen Chart.
Server: `/api/regime` (`headroom/regime.py`, Tageskerzen in Originalwährung), Browser alle 5 Min., letzter Stand in
`localStorage.regimeSnap`.

**Swingtrades (2–3 Tage, Long und Short):** Der Server prüft die Tageskerzen der Watchlist (`/api/scan`,
`headroom/scan.py`, alle 10 Min. aus dem Browser) auf sechs Setups. Long: **Ausbruch** (Schluss über dem 20-Tage-Hoch
bei ≥ 1,5-fachem Durchschnittsvolumen; ohne Volumendaten nur der Kurs), **Pullback** (über steigendem MA50, RSI(14) in
den letzten 4 Tagen unter 40, Schluss über dem Vortageshoch) und **Squeeze** (Bollinger-Bandbreite unter den engsten
5 % der letzten 125 Tage, Kurs über MA50 – zum Beobachten). Short, gespiegelt: **Breakdown** (Schluss unter dem
20-Tage-Tief bei ≥ 1,5-fachem Volumen), **Rally** (unter fallendem MA50, RSI(14) in den letzten 4 Tagen über 60, Schluss
unter dem Vortagestief) und **Squeeze** unter dem MA50. Treffer stehen als Abzeichen in der Liste (Long grün, Short rot),
im Reiter „🎯 Setups“ und unter dem Titel; bei offener Börse heißen sie „vorläufig“, weil die Tageskerze noch nicht
fertig ist. Der Trade-Planer (Zielscheibe neben der Aktentasche) hat einen Long/Short-Umschalter (vorbelegt mit Short,
wenn alle Treffer Short sind) und rechnet die Stückzahl so, dass ein Stop höchstens das eingestellte Risiko kostet
(Standard 1 % vom Depotwert in Euro, gemerkt in `settings.swing`); Vorschlag Stop 1,5 × ATR(14) gegen die Richtung,
Ziel 2 × Risiko in Richtung, begrenzt auf den Depotwert. „Im Chart einzeichnen“ legt die Position als Zeichnung an.

**Als App installieren (PWA):** `web/manifest.webmanifest`, Icons in `web/icons/`, Service Worker `web/sw.js`. Im Manifest bewusst kein `id`: `./` gilt für die Domain, nicht den Ordner; so ist `start_url` (`./?app=1`) die Kennung – nicht mehr ändern, sonst gilt die App als neue.
iPhone/iPad: Safari → Teilen → „Zum Home-Bildschirm“; Android/Chrome/Edge: Menü → „App installieren“.
Der Service Worker lädt „Netz zuerst“ (nach einem Deploy sofort der neue Stand) und hält die Oberfläche für den
Offline-Start vor; `api/…` wird nie zwischengespeichert. Neue Skripte in `index.html` auch in `SHELL` in `sw.js`
eintragen. Ohne Verbindung zeigt die App einen Hinweis statt des Logins und lädt neu, sobald sie wieder online ist.

Kurse je nach Börse bis zu 15 Min. verzögert. Kein Anlagerat.
