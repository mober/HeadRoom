#!/usr/bin/env bash
# Überträgt den aktuellen Stand vom Mac auf den Server und startet die Watchlist neu.
#   deploy/deploy.sh                 → Server "maxheadroom" (SSH-Alias)
#   deploy/deploy.sh root@<ip>       → anderer Server
# Daten (Favoriten, Zeichnungen in /var/lib/watchlist) bleiben unberührt.
set -euo pipefail

TARGET=${1:-maxheadroom}
APP_DIR=/opt/watchlist
cd "$(dirname "$0")/.."

ssh "$TARGET" "mkdir -p $APP_DIR"
rsync -az --delete \
  --exclude .git --exclude .DS_Store --exclude __pycache__ --exclude '*.pyc' \
  --exclude .claude --exclude data --exclude tests --exclude 'web/_test*' \
  ./ "$TARGET:$APP_DIR/"

ssh "$TARGET" bash -s <<REMOTE
set -e
id -u watchlist >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin watchlist
chown -R root:root $APP_DIR && chmod -R a+rX $APP_DIR
install -m 644 $APP_DIR/deploy/watchlist.service /etc/systemd/system/watchlist.service
install -m 644 $APP_DIR/deploy/watchlist-backup.service /etc/systemd/system/watchlist-backup.service
install -m 644 $APP_DIR/deploy/watchlist-backup.timer /etc/systemd/system/watchlist-backup.timer
systemctl daemon-reload
systemctl enable --quiet watchlist
systemctl enable --quiet --now watchlist-backup.timer
systemctl restart watchlist
sleep 1
systemctl is-active watchlist
REMOTE
