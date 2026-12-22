#!/bin/sh
# Serve the nightshift dashboard to your own devices over Tailscale (never the public internet).
set -eu
cd "$(dirname "$0")/.."
[ -f .env ] && . ./.env

: "${NIGHTSHIFT_ALLOWED_USER:?Set NIGHTSHIFT_ALLOWED_USER to your Tailscale login, e.g. in nightshift/.env}"
export NIGHTSHIFT_ALLOWED_USER
REMOTE_PORT="${NIGHTSHIFT_REMOTE_PORT:-4410}"
PREVIEW_REMOTE_PORT="${NIGHTSHIFT_PREVIEW_REMOTE_PORT:-4421}"

TS="$(command -v tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)"
[ -x "$TS" ] || { echo "Tailscale not found. Install it: brew install --cask tailscale"; exit 1; }
"$TS" status >/dev/null 2>&1 || { echo "Tailscale is not connected. Open the Tailscale app and log in."; exit 1; }

# Tailnet-only HTTPS -> the remote listener. (serve, never funnel: funnel would be public.)
"$TS" serve --bg "http://127.0.0.1:$REMOTE_PORT"
# "Try the app": a finished build's app, on its own port, same owner-only check.
"$TS" serve --bg --https=8443 "http://127.0.0.1:$PREVIEW_REMOTE_PORT"
echo
"$TS" serve status
echo "Open the https://...ts.net address above on your phone (Tailscale app connected)."
echo "Stop sharing later with: $TS serve reset"
echo

exec npx tsx src/server.ts
