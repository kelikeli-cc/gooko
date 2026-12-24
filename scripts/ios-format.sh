#!/usr/bin/env bash
# swift-format over every Swift source of the iOS app (apps/ios/.swift-format).
#   scripts/ios-format.sh           rewrites them in place (`pnpm ios:format`)
#   scripts/ios-format.sh --check   only says what is not formatted (`pnpm check:ios`)
set -euo pipefail
cd "$(dirname "$0")/../apps/ios"
FOLDERS=(Gooko GookoTests GookoNotificationService GookoPushShared GookoShareExtension GookoShareShared)
case "${1:-}" in
  "") xcrun swift-format format --in-place --parallel --recursive "${FOLDERS[@]}" ;;
  --check) xcrun swift-format lint --strict --parallel --recursive "${FOLDERS[@]}" ;;
  *) echo "usage: scripts/ios-format.sh [--check]" >&2; exit 2 ;;
esac
