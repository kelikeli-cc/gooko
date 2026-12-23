#!/usr/bin/env bash
# Archives Gooko for iOS and uploads it directly to TestFlight via App Store Connect API key.
# Works on both local Macs and GitHub Actions (macOS runner) with no hardcoded credentials.
#
# Required env (or apps/ios/Local.xcconfig for team/bundle ID):
#   DEVELOPMENT_TEAM (or APPLE_TEAM_ID)   10-character Apple Team ID
#   ASC_API_KEY_ID                        App Store Connect API Key ID
#   ASC_API_ISSUER_ID                     App Store Connect API Issuer UUID
# Optional env:
#   GOOKO_BUNDLE_ID                       Bundle ID (defaults to Local.xcconfig / Config.xcconfig)
#   ASC_API_KEY_PATH                      Path to AuthKey_<ID>.p8 (defaults to ~/.appstoreconnect/private_keys/AuthKey_<ID>.p8)
#   GOOKO_TESTFLIGHT_BUILD_NUMBER         Override CURRENT_PROJECT_VERSION for this archive
#   GOOKO_TESTFLIGHT_EXPORT_ONLY=1        Export signed IPA locally without uploading
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
IOS_DIR="$ROOT_DIR/apps/ios"
BUILD_DIR="$IOS_DIR/build/testflight"
ARCHIVE_PATH="$BUILD_DIR/Gooko.xcarchive"
EXPORT_DIR="$BUILD_DIR/export"
EXPORT_OPTIONS="$BUILD_DIR/ExportOptions.plist"

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "error: xcodegen is required (brew install xcodegen)" >&2
  exit 1
fi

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

TEAM_ID="${DEVELOPMENT_TEAM:-${APPLE_TEAM_ID:-$(read_xcconfig_var "$IOS_DIR/Local.xcconfig" DEVELOPMENT_TEAM)}}"
BUNDLE_ID="${GOOKO_BUNDLE_ID:-$(read_xcconfig_var "$IOS_DIR/Local.xcconfig" GOOKO_BUNDLE_ID)}"
if [ -z "$BUNDLE_ID" ]; then
  BUNDLE_ID="$(read_xcconfig_var "$IOS_DIR/Config.xcconfig" GOOKO_BUNDLE_ID)"
fi

KEY_ID="${ASC_API_KEY_ID:-}"
ISSUER_ID="${ASC_API_ISSUER_ID:-}"
KEY_PATH="${ASC_API_KEY_PATH:-}"
if [ -n "$KEY_ID" ] && [ -z "$KEY_PATH" ]; then
  KEY_PATH="$HOME/.appstoreconnect/private_keys/AuthKey_${KEY_ID}.p8"
fi

if [ -z "$TEAM_ID" ]; then
  echo "error: DEVELOPMENT_TEAM (or APPLE_TEAM_ID) is required" >&2
  exit 1
fi
if [ -z "$BUNDLE_ID" ]; then
  echo "error: GOOKO_BUNDLE_ID is required" >&2
  exit 1
fi

AUTH_ARGS=()
if [ -n "$KEY_ID" ] || [ -n "$ISSUER_ID" ] || [ -n "$KEY_PATH" ]; then
  if [ -z "$KEY_ID" ] || [ -z "$ISSUER_ID" ] || [ -z "$KEY_PATH" ]; then
    echo "error: ASC_API_KEY_ID, ASC_API_ISSUER_ID, and ASC_API_KEY_PATH must all be set together" >&2
    exit 1
  fi
  if [ ! -f "$KEY_PATH" ]; then
    echo "error: ASC API key file not found at $KEY_PATH" >&2
    exit 1
  fi
  KEY_PATH="$(cd "$(dirname "$KEY_PATH")" && pwd)/$(basename "$KEY_PATH")"
  AUTH_ARGS=(
    -authenticationKeyPath "$KEY_PATH"
    -authenticationKeyID "$KEY_ID"
    -authenticationKeyIssuerID "$ISSUER_ID"
  )
fi

echo "==> Generating Gooko.xcodeproj (bundle=$BUNDLE_ID, team=$TEAM_ID)"
(cd "$IOS_DIR" && xcodegen generate)

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR" "$EXPORT_DIR"

DESTINATION="upload"
if [ "${GOOKO_TESTFLIGHT_EXPORT_ONLY:-0}" = "1" ]; then
  DESTINATION="export"
fi

cat > "$EXPORT_OPTIONS" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>app-store-connect</string>
  <key>destination</key>
  <string>${DESTINATION}</string>
  <key>signingStyle</key>
  <string>automatic</string>
  <key>teamID</key>
  <string>${TEAM_ID}</string>
  <key>uploadSymbols</key>
  <true/>
</dict>
</plist>
EOF

ARCHIVE_ARGS=(
  archive
  -project "$IOS_DIR/Gooko.xcodeproj"
  -scheme Gooko
  -configuration Release
  -destination "generic/platform=iOS"
  -archivePath "$ARCHIVE_PATH"
  -derivedDataPath "$IOS_DIR/DerivedData"
  -allowProvisioningUpdates
  "${AUTH_ARGS[@]}"
  "CODE_SIGN_STYLE=Automatic"
  "DEVELOPMENT_TEAM=$TEAM_ID"
  "GOOKO_BUNDLE_ID=$BUNDLE_ID"
  "GOOKO_APP_ENTITLEMENTS=Gooko/Resources/Gooko.entitlements"
  "GOOKO_NSE_ENTITLEMENTS=GookoNotificationService/GookoNotificationService.entitlements"
  "GOOKO_SHARE_ENTITLEMENTS=GookoShareExtension/GookoShareExtension.entitlements"
)

if [ -n "${GOOKO_TESTFLIGHT_BUILD_NUMBER:-}" ]; then
  ARCHIVE_ARGS+=("CURRENT_PROJECT_VERSION=$GOOKO_TESTFLIGHT_BUILD_NUMBER")
fi

echo "==> Archiving Gooko (Release, iphoneos)"
xcodebuild "${ARCHIVE_ARGS[@]}"

echo "==> Exporting archive (destination=$DESTINATION)"
xcodebuild -exportArchive \
  -archivePath "$ARCHIVE_PATH" \
  -exportPath "$EXPORT_DIR" \
  -exportOptionsPlist "$EXPORT_OPTIONS" \
  -allowProvisioningUpdates \
  "${AUTH_ARGS[@]}"

echo "==> Done (bundle=$BUNDLE_ID, destination=$DESTINATION)"
