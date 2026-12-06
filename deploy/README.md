# Deployment auf maxheadroom23.org

```
Browser ──HTTPS──▶ Caddy (/headroom/*) ──▶ server.py (nur 127.0.0.1:8001)
```

Läuft unter **https://maxheadroom23.org/headroom/** (Kanal CH 02 auf der Startseite), neben dem
Crypto-Dashboard (`/crypto/`, Port 8000).

- `watchlist.service` – systemd-Dienst, Benutzer `watchlist`, Daten in `/var/lib/watchlist`
  (`StateDirectory`, die App liest `STATE_DIRECTORY`)
- `deploy.sh` – überträgt den committeten Stand nach `/opt/watchlist`, legt beim ersten Mal Benutzer und Dienst an,
  startet neu. Die Daten bleiben unberührt.
- `set-password.sh` – setzt Benutzername/Passwort für `/headroom/` (bcrypt-Hash in
  `/etc/caddy/watchlist-auth.caddy`, eingebunden per `import` im Caddyfile)

## Aktualisieren

```bash
deploy/deploy.sh            # vom Mac, Ziel ist der SSH-Alias "maxheadroom"
deploy/deploy.sh --check    # nur prüfen, nichts übertragen
```

Übertragen wird genau der aktuelle Commit (`git archive HEAD`), nie nicht committete Änderungen. Das Skript bricht ab,
wenn der Ordner nicht auf `main` steht, nicht gleich mit `origin/main` ist (nicht gepusht oder hinter GitHub), die
Tests oder der Rauchtest im Browser (`tests/browser/smoke.py`, `SKIP_SMOKE=1` überspringt ihn) fehlschlagen oder auf dem Server ein Stand läuft, der nicht in HEAD enthalten ist (würde zurückgedreht). Den Stand
auf dem Server hält `/opt/watchlist/VERSION` fest (Commit, Zeit, Betreff). Danach prüft es, ob die App antwortet.
Im Notfall überspringt `--force` die Prüfungen.

## Benutzer und Anmeldung

Die App hat eigene Benutzerkonten (seit 29.11.2026); Caddy macht keine Anmeldung mehr. Beim ersten Start legt der
Server **`admin` / `admin`** an – nach dem ersten Login sofort im Menü ☰ → Konto ändern. Weitere Benutzer legt ein
Admin im Menü ☰ → Benutzer an. Ohne Anmeldung liefert die App keine Daten.

Passwort vergessen (einziger Admin): auf dem Server `/var/lib/watchlist/users.json` löschen und
`systemctl restart watchlist` – dann gibt es wieder `admin:admin`. Die Daten der Benutzer bleiben erhalten.

Das Snippet `/etc/caddy/watchlist-auth.caddy` (Basic Auth) wird nicht mehr benutzt.

## Telegram (Kursalarme)

1. In Telegram mit **@BotFather** sprechen: `/newbot`, Namen und Benutzernamen (endet auf `bot`) wählen → Token.
2. Token auf dem Server ablegen (nur root lesbar, nicht im Repo; `read -s` zeigt es nicht an und lässt es nicht in
   der Shell-History):
   ```
   install -d -m 700 /etc/watchlist
   read -rsp "Bot-Token: " T && printf 'TELEGRAM_BOT_TOKEN=%s\n' "$T" > /etc/watchlist/telegram.env && unset T
   chmod 600 /etc/watchlist/telegram.env && systemctl restart watchlist
   journalctl -u watchlist -n 5    # zeigt "Telegram-Bot: @<name>"
   ```
3. In Headroom: ☰ → Kursalarme → „Mit Telegram verbinden“.

`watchlist.service` liest die Datei per `EnvironmentFile=-…` (fehlt sie, läuft alles ohne Telegram) und setzt
`HEADROOM_URL` für den Link in den Nachrichten. Der Bot holt Nachrichten per Long-Polling (`getUpdates`), es ist kein
Webhook und keine offene Portfreigabe nötig.

## Caddy (von Hand in /etc/caddy/Caddyfile, nie setup.sh des Dashboards ausführen)

```
redir /headroom /headroom/ 308
handle_path /headroom/* {
	reverse_proxy 127.0.0.1:8001
}

# Frühere Adresse /tradingview/ (alte Lesezeichen, installierte Apps)
redir /tradingview /headroom/ 308
handle_path /tradingview/* {
	redir * /headroom{uri} 308
}
```

Das Frontend nutzt relative Pfade (`api/...`), deshalb reicht `handle_path`.

## Daten

`/var/lib/watchlist/`: `users.json` (Benutzer, Passwort-Hashes), `sessions.json`, `users/<name>/` (Favoriten,
Zeichnungen, Einstellungen je Benutzer) und `favorites.json` (Startliste für neue Benutzer). Sicherung je Benutzer
bequem über Menü ☰ → Daten → Exportieren, oder den ganzen Ordner sichern. `cache.sqlite` (+ `-wal`, `-shm`) ist nur der
Zwischenspeicher der Yahoo-Antworten (Einträge älter als 7 Tage fliegen raus), wird nicht gesichert und darf jederzeit
gelöscht werden.

## Sicherung

`watchlist-backup.timer` sichert jede Nacht um ca. 03:15 (`backup.sh`, von `deploy.sh` eingerichtet) nach
`/var/backups/watchlist/`: `daily/JJJJ-MM-TT.tar.zst` (letzte 30) und `monthly/JJJJ-MM.tar.zst` (letzte 12).
Nur root kann lesen (Passwort-Hashes, Telegram-Chat-IDs). `sessions.json` und `cache.sqlite` werden nicht gesichert. Ist eine Datei
beschädigt, bricht die Sicherung ab und löscht keine älteren Stände. Das schützt **nicht** gegen den Verlust des
ganzen Servers – dafür die Sicherungen zusätzlich woanders hin kopieren.

```bash
systemctl list-timers watchlist-backup     # nächster/letzter Lauf
systemctl start watchlist-backup && journalctl -u watchlist-backup -n 3 -o cat   # sofort sichern
ls -l /var/backups/watchlist/daily/
tar --zstd -tvf /var/backups/watchlist/daily/<datum>.tar.zst      # Inhalt ansehen
```

**Alles wiederherstellen** (aktueller Stand wird vorher beiseitegelegt):

```bash
systemctl stop watchlist
mv /var/lib/watchlist /var/lib/watchlist.alt-$(date +%F-%H%M)
mkdir /var/lib/watchlist
tar --zstd -xf /var/backups/watchlist/daily/<datum>.tar.zst -C /var/lib/watchlist
chown -R watchlist:watchlist /var/lib/watchlist
systemctl start watchlist          # alle müssen sich neu anmelden (keine Sessions im Archiv)
```

**Nur eine Datei** (z. B. die Watchlisten eines Benutzers):

```bash
systemctl stop watchlist
tar --zstd -xf /var/backups/watchlist/daily/<datum>.tar.zst -C /var/lib/watchlist ./users/<name>/favorites.json
chown watchlist:watchlist /var/lib/watchlist/users/<name>/favorites.json
systemctl start watchlist
```

## Betrieb

```bash
systemctl status watchlist        # läuft?
journalctl -u watchlist -f        # Log (u. a. „Yahoo meldet 429“)
```
