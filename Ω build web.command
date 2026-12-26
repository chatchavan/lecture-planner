#!/bin/bash
# Build the web version into docs/, serve it locally and open it in the
# default browser. Close this window (or Ctrl-C) to stop the server.
cd "$(dirname "$0")"

npm run build:web || { echo "Build failed"; read -n 1 -s -r -p "Press any key to close"; exit 1; }

PORT=3410
while lsof -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; do PORT=$((PORT + 1)); done

python3 -m http.server "$PORT" --directory docs --bind 127.0.0.1 &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null' EXIT INT TERM HUP

sleep 1
open "http://localhost:$PORT/"
echo "Serving docs/ at http://localhost:$PORT/ — Ctrl-C or close this window to stop."
wait $SERVER_PID
