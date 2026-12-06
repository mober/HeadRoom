#!/usr/bin/env bash
# Überträgt den committeten Stand (HEAD) auf den Server und startet die Watchlist neu.
#   deploy/deploy.sh                 → Server "maxheadroom" (SSH-Alias)
#   deploy/deploy.sh root@<ip>       → anderer Server
#   deploy/deploy.sh --check [ziel]  → nur prüfen, nichts übertragen
#   deploy/deploy.sh --force [ziel]  → Prüfungen überspringen (nur im Notfall)
# Daten (Favoriten, Zeichnungen in /var/lib/watchlist) bleiben unberührt.
#
# Abgesichert gegen versehentliches Zurückdrehen: Übertragen wird genau der Commit (git archive), nie der Arbeitsordner
# mit nicht committeten Änderungen. Vorher muss gelten: Branch main, gleich mit origin/main (gepusht, nicht dahinter),
# Tests grün, Rauchtest im Browser bestanden (SKIP_SMOKE=1 überspringt ihn), und der Stand auf dem Server (/opt/watchlist/VERSION) ist in HEAD enthalten – sonst Abbruch.
# Danach fragt ein Health-Check die App auf dem Server ab.
set -euo pipefail

FORCE=0 CHECK=0
while [[ "${1:-}" == --* ]]; do
  case $1 in
    --force) FORCE=1 ;;
    --check) CHECK=1 ;;
    *) echo "Unbekannte Option $1" >&2; exit 2 ;;
  esac
  shift
done
TARGET=${1:-maxheadroom}
APP_DIR=${DEPLOY_APP_DIR:-/opt/watchlist}  # anderes Verzeichnis nur zum Testen von --check
PORT=8001
cd "$(dirname "$0")/.."

die() { echo "✗ $*" >&2; [[ $FORCE == 1 ]] || { echo "  Abbruch. (Notfall: deploy/deploy.sh --force)" >&2; exit 1; }; echo "  --force: weiter trotzdem" >&2; }
ok() { echo "✓ $*"; }

# ---------------------------------------------------------------- Prüfungen vor dem Übertragen

branch=$(git rev-parse --abbrev-ref HEAD)
[[ $branch == main ]] || die "Nicht auf main (sondern $branch)."

if [[ -n $(git status --porcelain) ]]; then
  echo "! Nicht committete Änderungen – die werden NICHT deployt (übertragen wird nur HEAD):"
  git status --short | sed 's/^/    /'
fi

git fetch --quiet origin main || die "git fetch origin fehlgeschlagen – Stand auf GitHub unbekannt."
head=$(git rev-parse HEAD)
remote=$(git rev-parse origin/main)
if [[ $head != "$remote" ]]; then
  if git merge-base --is-ancestor "$head" "$remote"; then
    die "Lokal liegt hinter GitHub ($(git rev-list --count HEAD..origin/main) Commit(s)) – erst git pull --rebase."
  elif git merge-base --is-ancestor "$remote" "$head"; then
    die "$(git rev-list --count origin/main..HEAD) Commit(s) noch nicht gepusht – erst git push."
  else
    die "Lokal und GitHub sind auseinandergelaufen – erst zusammenführen (git pull --rebase)."
  fi
else
  ok "main = origin/main ($(git log -1 --format='%h %s' HEAD))"
fi

log=$(mktemp)
if python3 -m unittest discover -s tests -q >"$log" 2>&1; then
  ok "Tests: $(grep -Eo 'Ran [0-9]+ tests' "$log")"
  rm -f "$log"
else
  tail -20 "$log" >&2
  die "Tests fehlgeschlagen."
fi

# Rauchtest im Browser (tests/browser/smoke.py) – am committeten Stand, nicht am Arbeitsordner
if [[ $CHECK == 0 && ${SKIP_SMOKE:-0} != 1 ]]; then
  smoke=$(mktemp -d)
  git archive HEAD | tar -x -C "$smoke"
  if python3 "$smoke/tests/browser/smoke.py" >"$smoke/smoke.log" 2>&1; then
    ok "Rauchtest: $(grep -E '^(Desktop|Handy):' "$smoke/smoke.log" | sed -E 's/ \(.*//' | paste -sd ',' - | sed 's/,/, /g')"
  else
    cat "$smoke/smoke.log" >&2
    rm -rf "$smoke"
    die "Rauchtest fehlgeschlagen."
  fi
  rm -rf "$smoke"
fi

deployed=$(ssh "$TARGET" "cat $APP_DIR/VERSION 2>/dev/null || true" | head -1 | cut -d' ' -f1)
if [[ -z $deployed ]]; then
  echo "! Auf dem Server steht keine VERSION (erstes Deploy mit diesem Skript) – keine Prüfung möglich."
elif ! git cat-file -e "$deployed^{commit}" 2>/dev/null; then
  die "Auf dem Server läuft $deployed – den Commit gibt es hier nicht (von woanders deployt?). Erst holen: git fetch."
elif [[ $deployed == "$head" ]]; then
  ok "Server hat schon diesen Stand – wird neu übertragen und neu gestartet."
elif git merge-base --is-ancestor "$deployed" "$head"; then
  ok "Server: $(git log -1 --format='%h %s' "$deployed") → $(git rev-list --count "$deployed..$head") Commit(s) neuer"
else
  die "Auf dem Server läuft $(git log -1 --format='%h %s' "$deployed"), und der ist NICHT in HEAD enthalten – Deploy würde ihn zurückdrehen."
fi

if [[ $CHECK == 1 ]]; then echo "Nur geprüft (--check), nichts übertragen."; exit 0; fi

# ---------------------------------------------------------------- Übertragen: genau der Commit

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git archive HEAD | tar -x -C "$tmp"
echo "$head $(date -u +%Y-%m-%dT%H:%M:%SZ) $(git log -1 --format=%s HEAD)" > "$tmp/VERSION"

ssh "$TARGET" "mkdir -p $APP_DIR"
rsync -az --delete \
  --exclude .git --exclude .DS_Store --exclude __pycache__ --exclude '*.pyc' \
  --exclude .claude --exclude data --exclude tests --exclude 'web/_test*' \
  "$tmp/" "$TARGET:$APP_DIR/"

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
REMOTE

# ---------------------------------------------------------------- Health-Check: antwortet die App?

code=000
for _ in 1 2 3 4 5 6 7 8 9 10; do
  code=$(ssh "$TARGET" "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$PORT/api/me" || echo 000)
  [[ $code == 200 || $code == 401 ]] && break
  sleep 1
done
if [[ $code == 200 || $code == 401 ]]; then
  ok "Läuft: $(git log -1 --format='%h %s' HEAD)"
else
  echo "✗ App antwortet nicht (HTTP $code). Log: ssh $TARGET journalctl -u watchlist -n 30" >&2
  exit 1
fi
