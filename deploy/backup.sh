#!/usr/bin/env bash
# Tägliche Sicherung der Watchlist-Daten (läuft als watchlist-backup.service, ausgelöst von watchlist-backup.timer).
#   bash /opt/watchlist/deploy/backup.sh      → sofort sichern (als root)
#
# Ablage: /var/backups/watchlist/daily/JJJJ-MM-TT.tar.zst (die letzten 30) und monthly/JJJJ-MM.tar.zst (die letzten
# 12, erster Lauf im Monat). Nur root kann lesen: enthält Passwort-Hashes und Telegram-Chat-IDs.
# Ohne sessions.json (entbehrlich, Folge: neu anmelden). Ist eine JSON-Datei beschädigt, bricht die Sicherung ab
# (Dienst „failed“, Meldung im Journal) und räumt nichts auf – gute ältere Stände werden so nie verdrängt.
set -euo pipefail
umask 077

SRC=${WATCHLIST_DATA:-/var/lib/watchlist}
DEST=${WATCHLIST_BACKUPS:-/var/backups/watchlist}
KEEP_DAILY=30
KEEP_MONTHLY=12

[ -d "$SRC" ] || { echo "Datenordner $SRC fehlt" >&2; exit 1; }
mkdir -p "$DEST/daily" "$DEST/monthly"

# 1. Alle JSON-Dateien prüfen (außer Sessions, beiseitegelegten und halbfertigen Dateien)
find "$SRC" -name '*.json' ! -name 'sessions.json' -print0 | xargs -0 -r python3 -I -c '
import json, sys
bad = 0
for p in sys.argv[1:]:
    try:
        with open(p, encoding="utf-8") as f:
            json.load(f)
    except Exception as e:
        bad += 1
        print(f"BESCHÄDIGT: {p}: {e}", file=sys.stderr)
sys.exit(1 if bad else 0)
' || { echo "Sicherung abgebrochen: beschädigte Datei(en), siehe oben. Letzte gute Sicherung bleibt erhalten." >&2; exit 1; }

# 2. Archiv schreiben (erst .part, dann umbenennen: nie ein halbes Archiv unter dem endgültigen Namen)
today=$(date +%F)
out="$DEST/daily/$today.tar.zst"
tar --zstd -C "$SRC" \
    --exclude='./sessions.json' --exclude='./cache.sqlite*' --exclude='*.tmp' --exclude='*.corrupt-*' \
    -cf "$out.part" .
tar --zstd -tf "$out.part" > /dev/null   # lässt sich das Archiv lesen?
mv -f "$out.part" "$out"

month="$DEST/monthly/$(date +%Y-%m).tar.zst"
[ -e "$month" ] || cp "$out" "$month"

# 3. Alte Stände entfernen (Namen sind nach Datum sortierbar)
prune() { ls -1 "$1"/*.tar.zst 2>/dev/null | sort -r | tail -n +"$(($2 + 1))" | xargs -r rm -f --; }
prune "$DEST/daily" "$KEEP_DAILY"
prune "$DEST/monthly" "$KEEP_MONTHLY"
rm -f "$DEST"/daily/*.part

files=$(tar --zstd -tf "$out" | grep -c '\.json$' || true)
echo "Sicherung $out: $files JSON-Dateien, $(du -h "$out" | cut -f1)"
