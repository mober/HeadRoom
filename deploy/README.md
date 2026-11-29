# Deployment auf maxheadroom23.org

```
Browser ──HTTPS──▶ Caddy (/tradingview/*) ──▶ server.py (nur 127.0.0.1:8001)
```

Läuft unter **https://maxheadroom23.org/tradingview/** (Kanal CH 02 auf der Startseite), neben dem
Crypto-Dashboard (`/crypto/`, Port 8000).

- `watchlist.service` – systemd-Dienst, Benutzer `watchlist`, Daten in `/var/lib/watchlist`
  (`StateDirectory`, die App liest `STATE_DIRECTORY`)
- `deploy.sh` – überträgt den Code nach `/opt/watchlist`, legt beim ersten Mal Benutzer und Dienst an,
  startet neu. Die Daten bleiben unberührt.
- `set-password.sh` – setzt Benutzername/Passwort für `/tradingview/` (bcrypt-Hash in
  `/etc/caddy/watchlist-auth.caddy`, eingebunden per `import` im Caddyfile)

## Aktualisieren

```bash
deploy/deploy.sh            # vom Mac, Ziel ist der SSH-Alias "maxheadroom"
```

## Login (derzeit aus)

Seit 29.11.2026 ist `/tradingview/` **öffentlich ohne Login** (ausdrücklicher Wunsch). Jeder Besucher hat seine
eigene Liste und Zeichnungen in seinem Browser; der Server nimmt keine Änderungen an (POST → 405).

Login wieder einschalten: im Caddyfile im Block `/tradingview/*` vor `reverse_proxy` die Zeile
`import /etc/caddy/watchlist-auth.caddy` einfügen, dann im eigenen Terminal das Passwort setzen
(fragt interaktiv ab, validiert und lädt Caddy neu):

```bash
ssh -t maxheadroom bash /opt/watchlist/deploy/set-password.sh <benutzername>
```

## Caddy (von Hand in /etc/caddy/Caddyfile, nie setup.sh des Dashboards ausführen)

```
redir /tradingview /tradingview/ 308
handle_path /tradingview/* {
	reverse_proxy 127.0.0.1:8001
}
```

Das Frontend nutzt relative Pfade (`api/...`), deshalb reicht `handle_path`.

## Daten

`/var/lib/watchlist/favorites.json` ist die **Startliste** für neue Besucher (wird beim ersten Besuch in deren Browser
kopiert). Ändern nur auf dem Server direkt (Datei bearbeiten oder eine Export-Datei per `scp` als favorites.json
ablegen – Format `{"items": [...], "seeded": true}`). `drawings.json` wird nicht mehr benutzt.

```bash
systemctl status watchlist        # läuft?
journalctl -u watchlist -f        # Log (u. a. „Yahoo meldet 429“)
```
