#!/bin/bash
# Screenshots of the desktop app for a visual check: each page in light and dark, Chinese and English, with
# agent-browser driving the dev build over CDP. Uses its own window profile (paired once, kept for the next run).
#   scripts/ui-shots.sh [out-dir]          # default /tmp/gooko-shots
#   GOOKO_PAIR_SSH=<host> GOOKO_PAIR_DIR=<checkout there> scripts/ui-shots.sh   # pair first with a link made on that host (ssh)
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${1:-/tmp/gooko-shots}"
PROFILE="${GOOKO_SHOTS_PROFILE:-$HOME/.cache/gooko-desktop-shots}"
PORT="${GOOKO_SHOTS_PORT:-9339}"
S="gooko-shots-$$"
mkdir -p "$OUT" "$PROFILE"
npx vite build >/dev/null
GOOKO_DEVICE_NAME="${GOOKO_DEVICE_NAME:-$(scutil --get ComputerName 2>/dev/null || hostname -s) · screenshots}" \
  ./node_modules/.bin/electron . --remote-debugging-port="$PORT" --user-data-dir="$PROFILE" >/dev/null 2>&1 &
APP=$!
trap 'agent-browser --session "$S" close >/dev/null 2>&1 || true; kill "$APP" 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do curl -s "http://127.0.0.1:$PORT/json/version" >/dev/null && break; sleep 0.5; done
agent-browser --session "$S" connect "$PORT" >/dev/null 2>&1
sleep 2
run() { agent-browser --session "$S" eval "$1" >/dev/null 2>&1; sleep "${2:-1.5}"; }
shot() { agent-browser --session "$S" screenshot "$OUT/$1.png" >/dev/null 2>&1; }

if [ -n "${GOOKO_PAIR_SSH:-}" ]; then
  PAIR_DIR="${GOOKO_PAIR_DIR:?set GOOKO_PAIR_DIR to the Gooko checkout on $GOOKO_PAIR_SSH}"
  LINK=$(ssh "$GOOKO_PAIR_SSH" "zsh -lc 'cd \"$PAIR_DIR\" && mise exec -- node src/cli.ts pair 2>/dev/null'")
  run "(() => { document.querySelectorAll('[data-shot=\"ob-choice\"]')[1]?.click(); return 'ok'; })()" 0.5
  run "(() => { const t = document.querySelector('[data-shot=\"ob-card\"] input, [data-shot=\"ob-card\"] textarea'); const proto = t instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; const set = Object.getOwnPropertyDescriptor(proto, 'value').set; set.call(t, '$LINK'); t.dispatchEvent(new Event('input', { bubbles: true })); setTimeout(() => document.querySelector('[data-shot=\"ob-actions\"] button:first-child').click(), 100); return 'ok'; })()" 5
fi

for theme in light dark; do
  for lang in zh-CN en; do
    run "localStorage.setItem('gooko.theme','$theme'); localStorage.setItem('gooko.language','$lang'); location.reload(); 'ok'" 3
    shot "gooko-$theme-$lang"
    run "document.querySelector('[data-shot=\"nav-new\"]')?.click(); 'ok'"
    shot "new-$theme-$lang"
    run "document.querySelector('[data-shot=\"nav-session\"]')?.click(); 'ok'"
    shot "session-$theme-$lang"
    run "document.querySelector('[data-shot=\"nav-settings\"]')?.click(); 'ok'"
    shot "settings-$theme-$lang"
  done
done
run "localStorage.setItem('gooko.theme','system'); localStorage.setItem('gooko.language','system'); 'ok'" 0
echo "$(ls "$OUT" | wc -l | tr -d ' ') screenshots in $OUT"
