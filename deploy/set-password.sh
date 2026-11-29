#!/usr/bin/env bash
# Setzt Benutzername und Passwort für /tradingview/ (Caddy Basic Auth). Auf dem Server ausführen:
#   bash /opt/watchlist/deploy/set-password.sh <benutzername>
# Das Passwort wird zweimal abgefragt und nur als bcrypt-Hash in /etc/caddy/watchlist-auth.caddy gespeichert.
set -euo pipefail
USER_NAME=${1:?"Benutzername fehlt, z. B. bash set-password.sh max"}
[[ $USER_NAME =~ ^[A-Za-z0-9._-]+$ ]] || { echo "Benutzername nur aus Buchstaben, Ziffern, . _ -"; exit 1; }
HASH=$(caddy hash-password)   # fragt das Passwort zweimal ab
FILE=/etc/caddy/watchlist-auth.caddy
cp -a "$FILE" "$FILE.bak-$(date +%Y%m%d-%H%M%S)" 2>/dev/null || true
printf 'basic_auth {\n\t%s %s\n}\n' "$USER_NAME" "$HASH" > "$FILE"
chmod 640 "$FILE" && chgrp caddy "$FILE" 2>/dev/null || true
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
systemctl reload caddy
echo "Fertig: https://maxheadroom23.org/tradingview/ verlangt jetzt '$USER_NAME' mit deinem Passwort."
