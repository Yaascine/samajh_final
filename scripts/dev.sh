#!/usr/bin/env bash
set -euo pipefail

REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
API_PORT=${API_PORT:-8000}
WEB_PORT=${WEB_PORT:-3000}

cd "$REPO_DIR"

test -x .venv/bin/python || {
  echo "Python environment missing. Run ./scripts/setup.sh first." >&2
  exit 1
}
command -v pnpm >/dev/null 2>&1 || {
  echo "pnpm is required. Run: corepack enable" >&2
  exit 1
}

if [ "$API_PORT" = "$WEB_PORT" ]; then
  echo "API_PORT and WEB_PORT must be different." >&2
  exit 1
fi

port_is_available() {
  .venv/bin/python - "$1" <<'PY'
import socket
import sys

with socket.socket() as sock:
    try:
        sock.bind(("127.0.0.1", int(sys.argv[1])))
    except OSError:
        raise SystemExit(1)
PY
}

port_is_available "$API_PORT" || {
  echo "API port ${API_PORT} is already in use. Choose another: API_PORT=8001 ./scripts/dev.sh" >&2
  exit 1
}
port_is_available "$WEB_PORT" || {
  echo "Web port ${WEB_PORT} is already in use. Choose another: WEB_PORT=3001 ./scripts/dev.sh" >&2
  exit 1
}

API_PID=""

cleanup() {
  trap - EXIT INT TERM
  if [ -n "$API_PID" ]; then
    kill "$API_PID" 2>/dev/null || true
    wait "$API_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

echo "Starting Samajh API at http://127.0.0.1:${API_PORT}"
(
  cd apps/api
  ../../.venv/bin/python -m uvicorn samajh_api.main:app \
    --host 127.0.0.1 --port "$API_PORT"
) &
API_PID=$!

echo "Starting Samajh web app at http://localhost:${WEB_PORT}"
echo "Press Ctrl+C to stop both processes."

SAMAJH_API_INTERNAL_URL="http://127.0.0.1:${API_PORT}" \
  pnpm --filter @samajh/web exec next dev -H 0.0.0.0 -p "$WEB_PORT"
