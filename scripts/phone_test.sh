#!/usr/bin/env bash
#
# Serve the scanner to a physical phone over HTTPS.
#
# The camera is unavailable on plain http from anything but localhost, so a
# phone pointed at the Mac's LAN address gets no viewfinder however the
# permission prompt is answered. This wraps a *production* Next.js build in a
# Cloudflare quick tunnel, which terminates TLS with a publicly trusted
# certificate — the phone needs no profile installed and no certificate
# trusted.
#
# PRODUCTION, NOT DEV. Earlier phone tests served `next dev`. Dev mode injects
# the `/_next/webpack-hmr` WebSocket and recompiles on demand; through a
# tunnel those HMR sockets fail with 502 and the on-demand JS chunks can hang,
# leaving a page that is visually server-rendered but never hydrates — the
# Start Camera button visibly presses and does nothing because the click
# handler was never attached. `next start` serves prebuilt, hashed static
# assets with no HMR socket, so hydration is reliable.
#
# PRIVACY: the scanner now uploads through the same-origin web proxy. This
# public tunnel is ONLY for blank tickets or clearly labelled Demo Mode data.
# Real student work must use the private mkcert LAN route in docs/TESTING.md.
#
# Usage:  ./scripts/phone_test.sh [port]

set -euo pipefail

PORT="${1:-3000}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="$(mktemp -d)"
BUILD_LOG="$LOG_DIR/build.log"
SERVER_LOG="$LOG_DIR/server.log"
TUNNEL_LOG="$LOG_DIR/tunnel.log"

SERVER_PID=""
TUNNEL_PID=""

cleanup() {
  # Clear the trap first so we never recurse into it.
  trap - EXIT INT TERM
  echo
  echo "Shutting down…"
  if [ -n "$TUNNEL_PID" ]; then
    kill "$TUNNEL_PID" 2>/dev/null || true
  fi
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
  fi
  wait 2>/dev/null || true
  rm -rf "$LOG_DIR"
  echo "Stopped."
}
trap cleanup EXIT INT TERM

# --- prerequisites ---------------------------------------------------------

command -v cloudflared >/dev/null 2>&1 || {
  echo "cloudflared is not installed." >&2
  echo "  brew install cloudflared" >&2
  exit 1
}

# --- port hygiene ----------------------------------------------------------
# A stale server or tunnel from a previous run would either hold the port or
# send the phone to an abandoned tunnel. Kill only the ones aimed at our
# port, so we never touch unrelated services.

kill_port_owners() {
  local pids
  pids="$(lsof -ti "tcp:${PORT}" 2>/dev/null || true)"
  if [ -n "$pids" ]; then
    echo "Port ${PORT} is in use; stopping process(es): $pids"
    # shellcheck disable=SC2086
    kill $pids 2>/dev/null || true
    sleep 1
  fi
}

kill_stale_tunnels() {
  local pids
  pids="$(pgrep -f "cloudflared tunnel --url http://localhost:${PORT}" 2>/dev/null || true)"
  if [ -n "$pids" ]; then
    echo "Stopping stale Cloudflare tunnel(s): $pids"
    # shellcheck disable=SC2086
    kill $pids 2>/dev/null || true
    sleep 1
  fi
}

# --- production build ------------------------------------------------------

echo "Building the production bundle…"
if ! (cd "$ROOT/apps/web" && pnpm exec next build >"$BUILD_LOG" 2>&1); then
  echo "next build failed. Last build log lines:" >&2
  tail -30 "$BUILD_LOG" >&2
  exit 1
fi
echo "Build complete."

# --- production server -----------------------------------------------------

kill_stale_tunnels
kill_port_owners

echo "Starting the production server on port ${PORT}…"
(cd "$ROOT/apps/web" && pnpm exec next start -H 0.0.0.0 -p "${PORT}" >"$SERVER_LOG" 2>&1) &
SERVER_PID=$!

ready=0
for _ in $(seq 1 60); do
  if curl -s -o /dev/null --max-time 1 "http://localhost:${PORT}"; then
    ready=1
    break
  fi
  # If the server died, stop waiting and show its log.
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    break
  fi
  sleep 1
done

if [ "$ready" -ne 1 ]; then
  echo "The production server did not become ready on port ${PORT}." >&2
  echo "Last server log lines:" >&2
  tail -20 "$SERVER_LOG" >&2
  exit 1
fi
echo "Production server ready on port ${PORT}."

# --- tunnel -----------------------------------------------------------------

echo "Opening the tunnel…"
cloudflared tunnel --url "http://localhost:${PORT}" >"$TUNNEL_LOG" 2>&1 &
TUNNEL_PID=$!

URL=""
for _ in $(seq 1 45); do
  if [ -z "$URL" ]; then
    URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" | head -n 1 || true)"
  fi
  [ -n "$URL" ] && break
  # If cloudflared died, stop waiting and show its log.
  if ! kill -0 "$TUNNEL_PID" 2>/dev/null; then
    break
  fi
  sleep 1
done

if [ -z "$URL" ]; then
  echo "The tunnel did not produce a URL." >&2
  echo "Last tunnel log lines:" >&2
  tail -20 "$TUNNEL_LOG" >&2
  exit 1
fi

SCAN_URL="$URL/scan?debug=1"

echo
echo "  Scan this with the phone's camera:"
echo
if "$ROOT/.venv/bin/python" - "$SCAN_URL" <<'PY'
import sys
import qrcode

code = qrcode.QRCode(border=2)
code.add_data(sys.argv[1])
code.make(fit=True)
# Half-block glyphs: two QR rows per terminal line, so the code stays square
# and small enough for a phone to lock onto from a normal viewing distance.
matrix = code.get_matrix()
if len(matrix) % 2:
    matrix.append([False] * len(matrix[0]))
for top, bottom in zip(matrix[0::2], matrix[1::2]):
    line = "".join(
        "\u2588" if t and b else "\u2580" if t else "\u2584" if b else " "
        for t, b in zip(top, bottom)
    )
    print("  " + line)
PY
then
  :
else
  echo "  (install qrcode into .venv to print a QR)"
fi

echo
echo "  Dashboard / synthetic Demo Mode: $URL"
echo "  Camera scanner (blank/demo tickets only): $SCAN_URL"
echo
echo "  On the phone: allow the camera when asked, then hold a printed ticket"
echo "  about 25-30 cm from the lens until the ring completes."
echo
echo "  Ctrl-C to stop both the tunnel and the production server."
echo

# Block until the tunnel is interrupted or cloudflared exits.
wait "$TUNNEL_PID"
