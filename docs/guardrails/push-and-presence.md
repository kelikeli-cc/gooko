# Push and presence

## Scope

Read this before changing `src/push/`, `apps/desktop/electron/presence.ts`,
`apps/ios/GookoNotificationService/NotificationService.swift`, `apps/ios/GookoPushShared/PushEnvelope.swift` or
`apps/ios/GookoPushShared/PushKeyStore.swift`.

## Vocabulary

- **Presence** (`focused | present | away`): the state of one device. `focused` carries the `conversationId` on
  screen. A desktop is `away` when its screen is locked, it is asleep, or it has been idle for `IDLE_AWAY_SECONDS`
  (120) or more (`apps/desktop/electron/presence.ts`).
- **Deferred push** (`deferred_pushes`): a queue kept in SQLite. An event waits there (45 s by default) and is
  cancelled when the conversation is read (`src/push/deferred.ts`).
- **Encrypted APNs envelope** (`v: 1`): AES-256-GCM, `base64(nonce12 || ciphertext || tag16)`, with the AAD
  `gooko-push:v1:<kv>:<deviceId>`, a keyed collapse id and `mutable-content: 1`. APNs sees no plaintext.
- **Alert level** (`passive | active | time-sensitive`): how loud a notification is. It never decides where the
  notification goes; that is `src/push/routing.ts`.

## Invariants

- **I1 Both ends encrypt byte for byte alike.** `src/push/crypto.ts` and
  `apps/ios/GookoPushShared/PushEnvelope.swift` agree on `v = 1`, a 32-byte key, a 12-byte nonce, a 16-byte tag, the
  AAD `gooko-push:v1:<kv>:<deviceId>` and `tokenHash` (the first 32 hex characters of the SHA-256). The server also
  keeps the payload under `MAX_APNS_PAYLOAD_BYTES` (3800), the title under 120 bytes and the body under 600.
- **I2 Looking at it defers, never drops.** When a device is `focused` on the conversation, `evaluatePushRoute`
  returns `"defer"`. A client that crashed and never sends `mark_read` still gets the push.
- **I3 Desktop first, except a turn started on the iPhone.** An ordinary event is deferred while a desktop is
  `focused`, or `present` with `canNotify`. When no desktop is `focused` and `initiatorPlatform === "ios"`, it goes to
  the phone at once. A `timeSensitive` event ignores desktops and is deferred only while someone is looking at that
  conversation.
- **I4 Desktop notifications are decided in one place.** `desktopNotifyTargets` shows an ordinary event on no desktop
  while any device is `focused`, and on no other desktop while the initiating device is online and not `away`. A
  `timeSensitive` event shows on every desktop with `canNotify`, unless someone is looking at that conversation.
- **I5 Grace after a restart (20 s).** A restored deferred push waits `max(restartGraceMs, dueAt - now)`, and
  `release()` skips it until the grace has passed. Desktops need time to reconnect before the phone is pushed.
- **I6 Automation does not count as a person.** With `agentAloneAtHost`, the host's own desktop (`isLocal`) is
  reported `away` (`src/push/triggers.ts`). Computer control clicking on the host must not hold back the phone.
- **I7 Limits.** `BURST_LIMIT` is 12 per 60 s and `MAX_RETRY_ATTEMPTS` is 2. Silent sync: 5 s debounce, 180 s minimum
  interval, 10 an hour. `JUDGED_DAILY_LIMIT` is 3 judged emergencies per person per day, counted in the database so a
  restart does not reset it. A `mark_time_sensitive` mark lives 30 minutes and is taken when the turn settles, also
  when the person stopped the turn.
- **I8 Keys are zeroed, and the content handler runs once.** `PushService` calls `.fill(0)` on every push key
  `Buffer` it decoded, on each exit path. The APNs `.p8` key, device tokens and push keys are sealed in the
  `EnvelopeVault`. `NotificationService.swift` takes the `contentHandler` under an `NSLock`, so `didReceive` and
  `serviceExtensionTimeWillExpire` cannot both call it.
- **I9 Local means the host's own app, not the host's address.** `isLocal` needs both a socket from the host and the
  secret of the 0600 `local.json` in `hello` (`isLocalConnection`, `src/pairing.ts`). A phone or a laptop behind a
  tunnel that ends on the host (a VPN server, a relay client, a reverse proxy) arrives from the host's own address
  and must stay a remote device, or I6 would silence its owner's desktop.
- **I10 An in-turn card is pushed once.** A card a running turn waits on is pushed after `ASK_PUSH_GRACE_MS` (20 s) if
  still open (`notifyPushForInTurnAsk`), not when the turn ends, also from a delegated turn (the conversation that
  delegated it hears of it only once it is parked). When that card is parked, the turn's end does not push
  it again; a later turn that ends on it does.

## Before you change it

- [ ] Changed the envelope fields, the AAD or the collapse id? Change `src/push/crypto.ts` and
      `apps/ios/GookoPushShared/PushEnvelope.swift` together and run the crypto tests on both sides.
- [ ] Changed when a push is deferred or a desktop notifies? Keep the decision in `src/push/routing.ts`, not in
      `src/push/triggers.ts` or `src/push/service.ts`, and run `test/models/push-routing.tear.ts`.
- [ ] Added a trigger in `src/push/triggers.ts`? Skip `continuing` turns, `kind === "run"` and `manualAbort`. A
      delegated turn that will wake its owner conversation does not notify unless it is time-sensitive. Pass
      `lastClient` only when `actors` includes an `owner`.

## Pitfalls

- **An ordinary push replacing an emergency.** A `time-sensitive` push uses its own collapse key,
  `${conversationId}:time-sensitive`, so a later ordinary message does not collapse an unread emergency away.
- **Pushes in flight during a key rotation.** `PushKeyRecord` on iOS keeps both the `current` and the `previous`
  key slot.
- **A connection that reports no presence.** A client that sends no `state` counts as `"away"`, never `"present"`.
- **A stale local secret.** The server makes a new secret each time it starts. `src/main.ts` writes `local.json`
  right behind the listen, before anything awaits, and the desktop reads it after its socket opened: a `hello`
  never carries an earlier run's secret, which would leave the host's app remote until it reconnects.

## Tests

- `pnpm verify`: `test/push.test.ts`, `test/pbt-push-crypto.test.ts`, `test/time-sensitive.test.ts`,
  `test/notifications.test.ts`, `test/pairing.test.ts` (I9)
- `pnpm test:tear`: `test/models/push-routing.tear.ts`
- `pnpm verify:ios`: `apps/ios/GookoTests/PushCryptoTests.swift`
