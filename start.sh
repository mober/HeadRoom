#!/usr/bin/env bash
# Startet die Watchlist und öffnet sie im Browser.
#   ./start.sh               → http://localhost:8001
#   ./start.sh --port 8080   → anderer Port
#   ./start.sh --no-browser  → Browser nicht öffnen
set -euo pipefail
cd "$(dirname "$0")"
PORT=8001
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  [[ ${args[i]} == --port ]] && PORT=${args[i+1]:-8001}
  [[ ${args[i]} == --port=* ]] && PORT=${args[i]#--port=}
done
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Port $PORT ist schon belegt – läuft die Watchlist bereits? → http://localhost:$PORT"
  exit 1
fi
exec python3 server.py "$@"
