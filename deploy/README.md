# Deployment auf maxheadroom23.org

```
Browser ──HTTPS──▶ Caddy (/headroom/*) ──▶ server.py (nur 127.0.0.1:8001)
```

Läuft unter **https://maxheadroom23.org/headroom/** (Kanal CH 02 auf der Startseite), neben dem
Crypto-Dashboard (`/crypto/`, Port 8000).

- `watchlist.service` – systemd-Dienst, Benutzer `watchlist`, Daten in `/var/lib/watchlist`
  (`StateDirectory`, die App liest `STATE_DIRECTORY`)
- `deploy.sh` – überträgt den Code nach `/opt/watchlist`, legt beim ersten Mal Benutzer und Dienst an,
  startet neu. Die Daten bleiben unberührt.
- `set-password.sh` – setzt Benutzername/Passwort für `/headroom/` (bcrypt-Hash in
  `/etc/caddy/watchlist-auth.caddy`, eingebunden per `import` im Caddyfile)

## Aktualisieren

```bash
deploy/deploy.sh            # vom Mac, Ziel ist der SSH-Alias "maxheadroom"
```

## Benutzer und Anmeldung

Die App hat eigene Benutzerkonten (seit 29.11.2026); Caddy macht keine Anmeldung mehr. Beim ersten Start legt der
Server **`admin` / `admin`** an – nach dem ersten Login sofort im Menü ☰ → Konto ändern. Weitere Benutzer legt ein
Admin im Menü ☰ → Benutzer an. Ohne Anmeldung liefert die App keine Daten.

Passwort vergessen (einziger Admin): auf dem Server `/var/lib/watchlist/users.json` löschen und
`systemctl restart watchlist` – dann gibt es wieder `admin:admin`. Die Daten der Benutzer bleiben erhalten.

Das Snippet `/etc/caddy/watchlist-auth.caddy` (Basic Auth) wird nicht mehr benutzt.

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
bequem über Menü ☰ → Daten → Exportieren, oder den ganzen Ordner sichern.

```bash
systemctl status watchlist        # läuft?
journalctl -u watchlist -f        # Log (u. a. „Yahoo meldet 429“)
```
