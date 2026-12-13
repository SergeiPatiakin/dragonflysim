#!/bin/sh
# Start a separate, visible Google Chrome that Playwright can attach to (scripts/remote-control.ts and the other scripts).
# - Throwaway profile in untracked/chrome-cdp-profile: no cookies, no sign-in, deleted with `--fresh`.
# - DevTools port bound to 127.0.0.1 only. Anything local that can reach the port can drive this
#   browser, so never sign in to anything in it and only open http://localhost:5173.
# - Runs alongside your normal Chrome; it does not touch the default profile.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
PORT="${CDP_PORT:-9222}"
PROFILE="$ROOT/untracked/chrome-cdp-profile"
CHROME="/Applications/Google Chrome.app"

if [ "${1:-}" = "--fresh" ]; then rm -rf "$PROFILE"; fi
if curl -fs "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1; then
  echo "DevTools already listening on 127.0.0.1:$PORT"; exit 0
fi
mkdir -p "$PROFILE"
open -na "$CHROME" --args \
  --user-data-dir="$PROFILE" \
  --remote-debugging-address=127.0.0.1 \
  --remote-debugging-port="$PORT" \
  --no-first-run --no-default-browser-check \
  --disable-sync --disable-extensions --disable-background-networking \
  --window-size=1280,800 \
  "http://localhost:${APP_PORT:-5173}/"
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  if curl -fs "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1; then
    curl -fs "http://127.0.0.1:$PORT/json/version" | grep -E '"Browser"'
    exit 0
  fi
  sleep 0.5
done
echo "Chrome did not open the DevTools port $PORT" >&2; exit 1
