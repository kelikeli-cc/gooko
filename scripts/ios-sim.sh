#!/usr/bin/env bash
# Build a signed Simulator app (preserving Keychain pairing), install, and launch it on the booted iPhone Simulator.
# Usage:
#   pnpm ios:sim
#   pnpm ios:sim --open gooko://conversation/main
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
IOS_DIR="$ROOT_DIR/apps/ios"
SIM_DEVICE="${GOOKO_SIM_DEVICE:-iPhone 17 Pro}"
OPEN_URL=""
UDID=""

while [ $# -gt 0 ]; do
  case "$1" in
    --open)
      OPEN_URL="${2:-}"
      shift 2
      ;;
    --device)
      SIM_DEVICE="${2:-}"
      shift 2
      ;;
    --udid)
      UDID="${2:-}"
      shift 2
      ;;
    *)
      echo "usage: scripts/ios-sim.sh [--device <name> | --udid <booted simulator>] [--open <gooko://url>]" >&2
      exit 1
      ;;
  esac
done

read_xcconfig_var() {
  local file="$1" key="$2"
  [ -f "$file" ] || return 0
  awk -F '=' -v k="$key" '
    $0 !~ /^[[:space:]]*\/\// && $1 ~ "^[[:space:]]*" k "[[:space:]]*$" {
      sub(/^[^=]*=[[:space:]]*/, "", $0)
      sub(/[[:space:]]*$/, "", $0)
      val = $0
    }
    END { if (val != "") print val }
  ' "$file"
}

BUNDLE_ID="${GOOKO_BUNDLE_ID:-$(read_xcconfig_var "$IOS_DIR/Local.xcconfig" GOOKO_BUNDLE_ID)}"
if [ -z "$BUNDLE_ID" ]; then
  BUNDLE_ID="$(read_xcconfig_var "$IOS_DIR/Config.xcconfig" GOOKO_BUNDLE_ID)"
fi

show_simulator() {
  if [ -d "/Applications/Xcode.app/Contents/Applications/DeviceHub.app" ]; then
    open -a "/Applications/Xcode.app/Contents/Applications/DeviceHub.app"
  else
    open -a Simulator 2>/dev/null || true
  fi
}

if [ -n "$UDID" ]; then
  show_simulator
else
  # Never the simulator `scripts/ios-test.sh` runs the unsigned test build on, nor the one of `pnpm demo`.
  UDID="$(node -e '
    const { execFileSync } = require("node:child_process");
    const data = JSON.parse(execFileSync("xcrun", ["simctl", "list", "devices", "booted", "-j"], { encoding: "utf8" }));
    for (const list of Object.values(data.devices || {})) {
      const dev = list.find((d) => d.state === "Booted" && d.isAvailable && !process.argv.slice(1).includes(d.name));
      if (dev) { console.log(dev.udid); process.exit(0); }
    }
  ' "${GOOKO_TEST_SIM_NAME:-Gooko Tests}" "Gooko Demo")"
fi

if [ -z "$UDID" ]; then
  echo "==> Booting simulator ($SIM_DEVICE)"
  UDID="$(node -e '
    const { execFileSync } = require("node:child_process");
    const target = process.argv[1];
    const data = JSON.parse(execFileSync("xcrun", ["simctl", "list", "devices", "available", "-j"], { encoding: "utf8" }));
    for (const [runtime, list] of Object.entries(data.devices || {})) {
      if (!runtime.includes("iOS")) continue;
      const dev = list.find((d) => d.name === target && d.isAvailable);
      if (dev) { console.log(dev.udid); process.exit(0); }
    }
  ' "$SIM_DEVICE")"
  if [ -z "$UDID" ]; then
    echo "error: no available iOS simulator named \"$SIM_DEVICE\"" >&2
    exit 1
  fi
  xcrun simctl boot "$UDID"
  show_simulator
fi

echo "==> Generating project & building signed Simulator app ($BUNDLE_ID -> $UDID)"
(cd "$IOS_DIR" && xcodegen generate >/dev/null)
xcodebuild \
  -project "$IOS_DIR/Gooko.xcodeproj" \
  -scheme Gooko \
  -destination "id=$UDID" \
  -derivedDataPath "$IOS_DIR/DerivedData" \
  build >/dev/null

APP_PATH="$IOS_DIR/DerivedData/Build/Products/Debug-iphonesimulator/Gooko.app"
xcrun simctl install "$UDID" "$APP_PATH"
xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
xcrun simctl launch "$UDID" "$BUNDLE_ID"

if [ -n "$OPEN_URL" ]; then
  sleep 1
  xcrun simctl openurl "$UDID" "$OPEN_URL"
fi
echo "==> Running on simulator $UDID ($BUNDLE_ID)"
