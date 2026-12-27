# Push and presence

## Scope

Read this before changing `src/push/`, `src/server-badges.ts`, `src/time-zone.ts`, `apps/desktop/electron/presence.ts`,
`apps/ios/GookoNotificationService/NotificationService.swift`, `apps/ios/GookoPushShared/PushEnvelope.swift` or
`apps/ios/GookoPushShared/PushKeyStore.swift`, or the reply from a notification. The design behind the notice is
`docs/plans/2026-12-20-push-notices.md`.

## Vocabulary

- **Presence** (`focused | present | away`): the state of one device. `focused` carries the `conversationId` on
  screen. A desktop is `away` when its screen is locked, it is asleep, or it has been idle for `IDLE_AWAY_SECONDS`
  (120) or more (`apps/desktop/electron/presence.ts`).
- **Notice** (`push_notices`, `src/push/ledger.ts`): one row per conversation with something its person has not seen.
  `rev` grows by one for each new thing to tell; `words` are the latest revision's; `subjects` remember what was told
  (`ask:<callId>`, `turn:<fromSeq>`, `run:<runId>`); `urgentRev` is the revision that was an emergency.
- **Told** (`Notice.told`): device -> the revision it has. A desktop has it once it showed it or had Gooko in front
  when it came; a phone once APNs took it. A phone with `told < rev` is still to be told; nothing else says so.
- **Ack wait** (`ACK_WAIT_MS`, 45 s): how long the phone waits for a read from someone looking at the conversation
  (or for the turn's own device when that one is muted). Held for a desktop, the phone waits on presence, not on time.
- **Seen**: read on a device (`onConversationRead`), archived or gone; or, while the conversation is not flagged
  unread, on screen on a device that is not `away` (`seen` in `src/push/routing.ts`). A seen notice is settled: each
  phone in `told` but the reader gets a silent clear, and the row goes.
- **Encrypted APNs envelope** (`v: 1`): AES-256-GCM, `base64(nonce12 || ciphertext || tag16)`, with the AAD
  `gooko-push:v1:<kv>:<deviceId>`, a keyed collapse id and `mutable-content: 1`. APNs sees no plaintext.
- **Alert level** (`passive | active | time-sensitive`): how loud a device is told (`level`). It never decides where
  a notice goes.

## How it runs

Every input changes one fact and runs the same loop, `PushService.#reconcile(userId)`: `notify` raises a notice
(`raise`), `onConversationRead` settles one, `onPresenceChanged`, the ledger's one timer and the end of each delivery
only run the loop. For each notice the loop asks `plan()` once: the desktops of a new revision first (also without
APNs, or with the person's phone pushes off), then settle it if it is seen, else the phones' part: `hold`, wait until
`{ at }`, or push each phone with `told < rev`. The decision is pure and lives in `src/push/routing.ts` only.

## Invariants

- **I1 Both ends encrypt byte for byte alike.** `src/push/crypto.ts` and
  `apps/ios/GookoPushShared/PushEnvelope.swift` agree on `v = 1`, a 32-byte key, a 12-byte nonce, a 16-byte tag, the
  AAD `gooko-push:v1:<kv>:<deviceId>` and `tokenHash` (the first 32 hex characters of the SHA-256). The server also
  keeps the payload under `MAX_APNS_PAYLOAD_BYTES` (3800), the title under 120 bytes and the body under 600.
- **I2 Looking at it waits, never drops.** A device `focused` on the conversation makes the phone wait out the ack
  wait (or hold, when it is a desktop); it is never taken as a read while the conversation is flagged unread. A client
  that crashed and never sends `conversations.markRead` still gets the push. Only where the flag is off (an in-turn card, a
  Keychain notice: only a turn's end flags unread) is a device someone is at with it on screen a read.
- **I3 Desktop first, except a turn started on the iPhone.** An ordinary notice a desktop has (shown, or Gooko in
  front) is held while a desktop is `focused`, or `present` with `canNotify`, and goes to the phone once none is. When
  no desktop has Gooko in front and the turn came from the iPhone (`origin.platform === "ios"`), it goes at once. An
  emergency ignores desktops and waits only while someone is looking at it, and only for the ack wait.
- **I4 Desktop notifications are decided in one place.** `plan()` shows a new revision on no desktop while any device
  is `focused`, and on no other desktop while the initiating device is online and not `away`. An emergency shows on
  every desktop with `canNotify`, unless someone is looking at it. Each desktop has its turn once per revision
  (`deskRev`).
- **I5 Grace after a restart (20 s).** On start every notice gets `notBefore = now + restartGraceMs`; no phone is told
  before it, so desktops can reconnect first. The rows are in SQLite: what was held, and which phone has to be
  cleared once it is read, survive the restart.
- **I6 Automation does not count as a person.** With `agentAloneAtHost`, the host's own desktop (`isLocal`) is
  reported `away` (`src/push/triggers.ts`). Computer control clicking on the host must not hold back the phone.
- **I7 Limits, and a failure writes nothing.** `BURST_LIMIT` is 12 per 60 s and `MAX_RETRY_ATTEMPTS` is 2 quick
  retries in the request. A phone in backoff (`push_registrations.backoff_until`, at least 1 s) or over the burst
  limit is skipped and the ledger's timer set to when it may be tried; it stays untold, so the push arrives late, not
  never. Silent sync: 5 s debounce, 180 s minimum interval, 10 an hour. `JUDGED_DAILY_LIMIT` is 3 judged emergencies
  per person per day, counted in the database. A `mark_time_sensitive` mark lives 30 minutes and is taken when the
  turn settles, also when the person stopped the turn.
- **I8 Keys are zeroed, and the content handler runs once.** `PushService` calls `.fill(0)` on every push key
  `Buffer` it decoded, on each exit path. The APNs `.p8` key, device tokens and push keys are sealed in the
  `EnvelopeVault`. `NotificationService.swift` takes the `contentHandler` under an `NSLock`, so `didReceive` and
  `serviceExtensionTimeWillExpire` cannot both call it.
- **I9 Local means the host's own app, not the host's address.** `isLocal` needs both a socket from the host and the
  secret of the 0600 `local.json` in `hello` (`isLocalConnection`, `src/pairing.ts`). A phone or a laptop behind a
  tunnel that ends on the host (a VPN server, a relay client, a reverse proxy) arrives from the host's own address
  and must stay a remote device, or I6 would silence its owner's desktop.
- **I10 A thing is told once until it is seen.** A card a running turn waits on is raised after `ASK_PUSH_GRACE_MS`
  (20 s) if still open (`notifyPushForInTurnAsk`), with the subject `ask:<callId>`. A known subject is nothing new;
  a turn's end that parked only on cards names them (`covers`) and is nothing new when all of them are known, unless
  it is an emergency none of them carried. Seen subjects stay known after their notice goes (`remember`, in memory):
  a card read on the phone is not told again when its turn parks on it minutes later.
- **I11 Urgency belongs to the notice.** `urgentRev` is set by an emergency; each device is told loudly until it has
  that revision (`level`). An in-turn card of a turn marked time-sensitive is an emergency (`src/push/notice.ts`).
- **I12 A read needs a person.** `conversations.markRead` from a device that is `away` is kept, by device, and applied when that
  device is next `focused`; a disconnect drops it (`src/push/reads.ts`). A Mac left unlocked with Gooko in front reads
  nothing and takes nothing off the phone.
- **I13 The person's own time zone.** Quiet hours and the day that counts judged emergencies follow the IANA zone the
  person's devices report in `hello`, kept in the store (`src/time-zone.ts`); without one, the host's.
- **I14 One number on the app icon.** `PushService.badgeOf` counts it (chats with something unread, and tasks stopped
  on the person) for the pushes and for the connected apps alike; `src/server-badges.ts` tells those in
  `welcome` and with `badge`, less the conversation a device has on screen. An app shows the last number it was told and
  never counts itself.
- **I15 A reply from a notification is a person at the phone.** The iOS app sends it over a socket of its own
  (`apps/ios/Gooko/Network/ReplySender.swift`) that says `focused` on that conversation, so its `conversations.markRead` counts
  (I12) and the `welcome` counts the icon without it (I14). It repeats the message under one key until the server answers, never under a new one.

## Before you change it

- [ ] Changed the envelope fields, the AAD or the collapse id? Change `src/push/crypto.ts` and
      `apps/ios/GookoPushShared/PushEnvelope.swift` together and run the crypto tests on both sides.
- [ ] Changed when a phone waits or a desktop notifies? Change `plan()` in `src/push/routing.ts`, not the loop in
      `src/push/service.ts` or a trigger, then run `test/push-plan.test.ts` and `test/models/push-routing.tear.ts`.
- [ ] Added state about a push? Put it on the notice (`src/push/ledger.ts`) or derive it; a second store of what was
      told or is waiting is how F2, F3 and F8 happened. In-memory marks (a delivery in flight, the log's last line) must
      be safe to lose on a restart.
- [ ] Added a trigger in `src/push/triggers.ts`? Build the event with `pushEvent` (`src/push/notice.ts`) and give it a
      subject. Skip `continuing` turns, `kind === "run"` and `manualAbort`. A delegated turn that will wake its owner
      conversation does not notify unless it is time-sensitive.
- [ ] Changed the tables? `push_notices` is created by `src/push/store.ts`; a change to an existing table is a
      migration (`src/store-migrations.ts`), and an update that rolls back must still start on the newer database.

## Pitfalls

- **An ordinary push replacing an emergency.** A `time-sensitive` push uses its own collapse key,
  `${conversationId}:time-sensitive`, so a later ordinary message does not collapse an unread emergency away.
- **Pushes in flight during a key rotation.** `PushKeyRecord` on iOS keeps both the `current` and the `previous`
  key slot.
- **A connection that reports no presence.** A client that sends no `state` counts as `"away"`, never `"present"`.
- **A stale local secret.** The server makes a new secret each time it starts. `src/main.ts` writes `local.json`
  right behind the listen, before anything awaits, and the desktop reads it after its socket opened: a `hello`
  never carries an earlier run's secret, which would leave the host's app remote until it reconnects.
- **Read while APNs has the request.** A delivery whose notice went meanwhile writes no `told`; the phone gets a
  silent clear right away instead. Deliveries in flight are marked in memory only: after a restart at most one push
  repeats, and its collapse id makes it replace the first.
- **A phone that stops looking.** Once nobody looks at the conversation and no desktop holds it, the phone is told at
  once; the ack wait is only for someone still looking.
- **An offline iPhone keeps one alert per app** (Apple's store and forward): which one survives is not certain, so an
  emergency told while the phone is offline may be replaced by a later push.

## Tests

- `pnpm verify`: `test/push.test.ts`, `test/push-plan.test.ts` (I3, I4: `plan()` against the earlier routing over
  every small device set), `test/push-notices.test.ts` (I5, I7, I10, F8), `test/push-notice.test.ts` (I11),
  `test/in-turn-ask.test.ts` (I10), `test/push-reads.test.ts` (I12), `test/time-zone.test.ts` (I13),
  `test/pbt-push-crypto.test.ts`, `test/time-sensitive.test.ts`, `test/notifications.test.ts`, `test/server-badges.test.ts` (I14), `test/pairing.test.ts` (I9)
- `pnpm test:tear`: `test/models/push-routing.tear.ts` (an unread notice reaches the phone once nobody is at a
  desktop and the timers have run, whatever happened before: restarts, APNs outages, holds)
- `pnpm verify:ios`: `apps/ios/GookoTests/PushCryptoTests.swift`, `apps/ios/GookoTests/ReplySenderTests.swift` (I15)
