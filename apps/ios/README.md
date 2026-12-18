# Gooko for iOS

A native SwiftUI client for iOS 26. It speaks the same WebSocket protocol as the desktop app and pins the host's TLS
certificate by its SHA-256 fingerprint from the pairing link.

## Requirements

- Xcode 27 or later (iOS 26 SDK, Swift 6)
- XcodeGen (`brew install xcodegen`); `Gooko.xcodeproj` is generated, not committed

## Develop and test

```bash
pnpm check:ios     # <1s: swift-format lint, iOS guard rules, i18n check, test guard
pnpm verify:ios    # full gate: check:ios + xcodegen + simulator unit tests
pnpm ios:sim       # build signed Simulator app (keeps Keychain pairing), install, and launch
pnpm ios:format    # format Swift sources in place
```

To open in Xcode directly:

```bash
cd apps/ios && xcodegen generate
open Gooko.xcodeproj
```

The pre-commit hook (`lefthook.yml`) formats staged Swift files and runs `node scripts/guard.mjs --staged`.

## Build with your own Apple account

The bundle id and signing team come from `Config.xcconfig`. To sign with your own account, copy
`Local.xcconfig.example` to `Local.xcconfig` (gitignored) and set:

```
GOOKO_BUNDLE_ID = com.yourname.gooko
DEVELOPMENT_TEAM = <your team id>
```

Then run `xcodegen generate` again and pick the Gooko scheme on your device. A free Apple ID works for development
builds, which expire after 7 days.

## TestFlight

- Local archive & upload: `scripts/ios-testflight.sh`
- Guarded GitHub Actions upload (checks clean `apps/ios`, sync with `origin/main`, runs `pnpm verify:ios`, and
  auto-increments the build number): `pnpm ios:release` (`--dry-run` to preview).

## Pair with a host

1. On the host, add any private-network address the phone will use away from home (Settings → Host & devices →
   Remote access URLs in the desktop app), for example a Tailscale address.
2. Show a pairing QR code: desktop app, Settings → Host & devices → Pair new device.
3. In the iOS app, scan it, check the certificate fingerprint and connect.

On the LAN the app connects to the host's local address; away from it, it races the remote addresses and keeps the
first that answers. **Connection & diagnostics** in the app shows the current route, latency and recent events.
