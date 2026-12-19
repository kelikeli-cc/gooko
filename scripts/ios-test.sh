#!/usr/bin/env bash
# Run the iOS unit tests on a simulator of their own ("Gooko Tests", an iPhone 17 Pro), never the one `pnpm ios:sim`
# installs to: the test build is unsigned, so installing it over the signed app there would leave that app unable to
# read its pairing from the Keychain. Shut down again afterwards, so `xcrun simctl … booted` keeps meaning that one.
# Extra arguments go to xcodebuild:
#   scripts/ios-test.sh "-only-testing:GookoTests/ChatScrollLabTests"
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
IOS_DIR="$ROOT_DIR/apps/ios"
TEST_DEVICE="${GOOKO_TEST_SIM_NAME:-Gooko Tests}"
DEVICE_TYPE="${GOOKO_TEST_SIM_TYPE:-iPhone 17 Pro}"

find_udid() {
  node -e '
    const { execFileSync } = require("node:child_process");
    const data = JSON.parse(execFileSync("xcrun", ["simctl", "list", "devices", "available", "-j"], { encoding: "utf8" }));
    // The newest iOS first, as simctl create picks: "…SimRuntime.iOS-27-2" sorts after "…iOS-26-5".
    const ios = Object.entries(data.devices || {}).filter(([runtime]) => runtime.includes("iOS"));
    ios.sort(([a], [b]) => b.localeCompare(a, "en", { numeric: true }));
    for (const [, list] of ios) {
      const dev = list.find((d) => d.name === process.argv[1] && d.isAvailable);
      if (dev) { console.log(dev.udid); process.exit(0); }
    }
  ' "$TEST_DEVICE"
}

UDID="$(find_udid)"
if [ -z "$UDID" ]; then
  echo "==> Creating simulator \"$TEST_DEVICE\" ($DEVICE_TYPE)"
  UDID="$(xcrun simctl create "$TEST_DEVICE" "$DEVICE_TYPE")"
fi

STATE="$(xcrun simctl list devices -j | node -e '
  const data = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  for (const list of Object.values(data.devices || {})) {
    const dev = list.find((d) => d.udid === process.argv[1]);
    if (dev) { console.log(dev.state); process.exit(0); }
  }
' "$UDID")"
if [ "$STATE" != "Booted" ]; then
  trap 'xcrun simctl shutdown "$UDID" >/dev/null 2>&1 || true' EXIT
fi

cd "$IOS_DIR"
xcodegen generate
xcodebuild test -project Gooko.xcodeproj -scheme Gooko -destination "id=$UDID" -derivedDataPath DerivedData \
  CODE_SIGNING_ALLOWED=NO "$@"
