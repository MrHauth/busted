#!/usr/bin/env bash
# Rolling Thunder — local test server (Linux / macOS). Opens the launcher in your browser.
cd "$(dirname "$0")"
PORT="${PORT:-8080}"
URL="http://localhost:$PORT/index.html"
if command -v python3 >/dev/null 2>&1; then PY=python3; elif command -v python >/dev/null 2>&1; then PY=python; else PY=""; fi
( sleep 1.5; if command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL"; elif command -v open >/dev/null 2>&1; then open "$URL"; fi ) >/dev/null 2>&1 &
echo "Rolling Thunder running at $URL  (Ctrl+C to stop)"
if [ -n "$PY" ]; then exec "$PY" -m http.server "$PORT" --bind 127.0.0.1
elif command -v npx >/dev/null 2>&1; then exec npx --yes http-server -p "$PORT" -a 127.0.0.1 -c-1 .
else echo "Please install Python 3 (https://www.python.org/downloads/) and run this again."; exit 1; fi
