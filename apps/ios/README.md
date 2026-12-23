# Gooko for iOS

A native SwiftUI client for iPhone, iOS 26 and later (built for iPhone only: an iPad runs it in iPhone compatibility
mode). It speaks the same WebSocket protocol as the desktop app and pins the host's TLS certificate by its SHA-256
fingerprint, from the pairing QR code or as proven by the exchange over the 8-digit pairing code.

## Requirements

- Xcode 27 or later (iOS 27 SDK, Swift 6); the app still runs on iOS 26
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

## Outside the app

| Where | What |
| --- | --- |
| Share sheet | `GookoShareExtension`: every assistant, and the ones written to in the sheet's first row (`AssistantDonation`) |
| Handoff | The conversation on screen, to and from the desktop app (`HandoffActivity`) |
| Notifications | The assistant's picture (`NotificationService`), and a reply field that sends without opening the app (`NotificationReply`) |
| Siri, Spotlight, Shortcuts, Action button | Open an assistant, start a task, add text and files to an assistant's input box (`GookoShortcuts`) |

- What is shared goes in the assistant's input box and is never sent by itself. It waits in the App Group's
  `share-inbox/` (`ShareInbox`) until the app takes it, for 14 days at most.
- The system gets an assistant's name and picture and a conversation's id. Never a title of a task, a message or a
  draft: these places show on the lock screen and in Spotlight. Unpairing takes everything back
  (`AppState.withdrawAssistants`).
- Replying from a notification needs the phone unlocked. What does not get through in 20 seconds goes in the chat's
  input box, and a notification says so.
- The picture needs the Communication Notifications capability on the app's id. Automatic signing adds it.
- Apple gives a share extension no promised way to open its app. When opening does not work, the sheet says the content
  is in the input box.
- Handoff needs both apps signed by the same team, and both devices on one Apple Account with Handoff, Bluetooth and
  Wi-Fi on. An app signed ad hoc or run from a checkout does not take part.
- The share extension has a bundle id of its own, `<GOOKO_BUNDLE_ID>.share`, in the same App Group. Automatic signing
  registers it. Signed without App Groups, it finds no assistants.

## Push notifications for your own build

Without the steps below the app works, but its notification settings say "Push notifications aren’t available in this
build" (signed without the push entitlements) or "Push isn’t set up on your host yet" (no APNs key on the host, or one
for another bundle id). The host sends pushes to Apple itself (direct APNs); a relay for builds without their own key
is not available yet. You need:

1. A paid Apple Developer account. A free Apple ID cannot sign the Push Notifications and App Groups entitlements
   (`Gooko/Resources/Gooko.entitlements`); with one, clear `GOOKO_APP_ENTITLEMENTS`, `GOOKO_NSE_ENTITLEMENTS`
   and `GOOKO_SHARE_ENTITLEMENTS` in `Local.xcconfig` and go without push and the share extension.
2. An APNs auth key: developer.apple.com → Certificates, Identifiers & Profiles → Keys → new key with Apple Push
   Notifications service. Download the `.p8` (Apple lets you download it once) and note its Key ID and your Team ID.
   One key serves both Xcode builds (sandbox) and TestFlight builds (production); the app tells the host which one it
   is.
3. On the host, with the server stopped (the command refuses while it runs; see "Start the server" in
   `docs/install.md`):

   ```bash
   node src/cli.ts push setup --key-id <KEY_ID> --team-id <TEAM_ID> --topic <your GOOKO_BUNDLE_ID> --key-file AuthKey_<KEY_ID>.p8
   ```

   The topic must be the app's bundle id exactly; the app only registers with a host whose topic matches it. The key
   is sealed in the host's vault (you can delete the `.p8` file afterwards, keeping a backup); the IDs and topic go
   in `settings.json`. Leave out `--key-file` to change only the IDs or the topic.
4. Start the server again, open the app (it registers once you allow notifications), then check with
   `node src/cli.ts push status` (the key and the registered devices) and `node src/cli.ts push test` (a test
   notification to the owner's devices; `--user <id>` or `--device <id>` for others), or **Send test notification** in
   the app.

## TestFlight

- Local archive & upload: `scripts/ios-testflight.sh`
- Guarded GitHub Actions upload (checks clean `apps/ios`, sync with `origin/main`, runs `pnpm verify:ios`, and
  auto-increments the build number): `pnpm ios:release` (`--dry-run` to preview).

## Pair with a host

1. On the host, add any private-network address the phone will use away from home (Settings → Computer & devices → Advanced →
   Remote access URLs in the desktop app), for example a mesh VPN or tunnel address.
2. Show a pairing code: desktop app, Settings → Computer & devices → Pair new device.
3. In the iOS app, scan the QR code, check the certificate fingerprint and connect; or type the 8 digits, and the address
   shown with them unless the app finds the Mac by itself.

On the LAN the app connects to the host's local address; away from it, it races the remote addresses and keeps the
first that answers. **Advanced & diagnostics** in the app's settings shows the current route, latency and recent events.
