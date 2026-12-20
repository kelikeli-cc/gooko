# Push as a standing notice

> No issue · Status: implemented, partly verified on devices (P1 to P4; see Verification)

## Background

A push is routed once, when its event is born, and every later change of the world is a patch of its own. The state is
in five places (the `deferred_pushes` table, `TimeSensitiveReplies`, the `pushedAsks` map, `#deliveredAlerts`,
`push_registrations.backoff_until`), the decision in seven (`evaluatePushRoute`, `desktopNotifyTargets`, `mayHold` in
`notify`, `#due`, `onPresenceChanged`, `#flushDeferredEvent`, `#sendToDevice`), and eight call sites in four files
build the event by hand. A review on 2026-12-20 reproduced four bugs that all come from that shape:

| # | Bug |
|---|---|
| F1 | A Mac its person left unlocked still marks the conversation read (`ReadMarker` looks at window focus only), which withdraws the notification from the phone |
| F2 | A turn marked time-sensitive that parks on an in-turn card pushes the card as ordinary and then drops the mark |
| F3 | A push that meets a device in backoff (or over the burst limit) is dropped, never retried |
| F4 | An in-turn card carries no initiating device, so the rules about the turn's own device do not apply to it |
| F6 | Quiet hours and the daily limit of judged emergencies follow the host's time zone, not the person's |
| F8 | Found while planning P3, by reading: a conversation is flagged unread only when a turn settles, so a push held for a desktop that is about something else (an in-turn card, a Keychain notice) is dropped as "read" when its wait ends, and never reaches the phone. P3 confirms it with a test |

## Goals and non-goals

- One record per conversation with something its person has not seen, one pure function that decides, one loop that
  carries the decision out. F2, F3, F4 and F8 cannot be written in that shape; F1 and F6 are fixed beside it.
- The routing rules (I3, I4 of `docs/guardrails/push-and-presence.md`) stay as they are, with the differences listed
  under "What changes for a person".
- Not here: a Slack-like setting for when the phone is pushed (a new setting on both apps, not a refactor), and
  `canNotify` following what the system really shows (what Electron can observe of that has to be tried on a Mac).
- No compatibility work: few installs exist. Rows still waiting in `deferred_pushes` are dropped with the table, and no
  client older than this change is catered for.

## Decisions

| # | Decision | Why / what was given up |
|---|---|---|
| D1 | A push is a **notice**: a row per conversation that says what there is to tell and which device has been told (`told`). It lives until its person has seen it (D11), not while a flag says unread | Everything else (waiting, held, delivered, retrying) derives from it; a stored status would be a second truth |
| D2 | `plan()` in `src/push/routing.ts` is the only decision, a pure function of the notice, the devices, the person's settings and the time | Replaces the seven places above; the Tear model and a table test check it directly |
| D3 | Every input (a new event, presence, a read, a timer, a delivery result) changes one fact and runs the same loop | No input needs its own path, so none can forget a field |
| D4 | The phone waits for a desktop only while a desktop **that has this revision** (showed it, or had Gooko in front when it came) is still in use | Replaces the stored `mayHold`; the 45 s timer stays only as the wait for a read from someone looking at it, the one place it had an effect |
| D5 | Urgency belongs to the notice (`urgentRev`): a device is told loudly until it has been told the emergency | Replaces taking the mark at the turn's end and the special case for an emergency still waiting |
| D6 | A notice remembers its subjects (`ask:<callId>`, `turn:<fromSeq>`, `run:<runId>`) with the revision each came in: raising a known subject tells nobody again, and a turn's end names the cards it parked on (`covers`), which makes it nothing new when all of them are known | Replaces `pushedAsks`; survives a restart. An emergency is new all the same unless one of those subjects already carried it. The subjects of a notice that was seen stay known in memory (`remember`): a card read on the phone is not told again when its turn parks on it. A restart may forget them: no turn waits on a card after one |
| D7 | A failed delivery writes nothing: the device is still untold, and the loop looks again when its backoff or the burst window ends | An emergency is late by the backoff, never lost. No bypass of the backoff for emergencies: one rule less |
| D8 | One function builds every event from the conversation's row (title, sender, initiating device, urgency) | The call sites only say when, and what the words are |
| D9 | A read needs a person: `mark_read` from a device that is `away` is kept and applied when that device is next `focused`, and the desktop marks read on its presence, not on window focus | One signal for "is someone there" on both ends. Kept instead of refused, so a phone whose `mark_read` overtakes its own state frame does not leave the conversation unread |
| D10 | A client reports its IANA time zone in `hello`; the server keeps the latest per person | Pushes go out when no device is connected, so the zone has to be stored |
| D11 | A notice is seen, and goes, when its conversation is read (`onConversationRead`) or archived; and, while the conversation is not flagged unread (so no client has a read to send), as soon as a device someone is at has it on screen | The unread flag alone cannot say it: an in-turn card comes while the flag is off (F8). Where the flag is on, only the client's read counts, as I2 asks |

## Approach

### The notice (P3)

Table `push_notices`, one row per conversation, written by `src/push/ledger.ts` (which replaces the old deferred queue;
`deferred_pushes` is dropped by `src/push/store.ts` as it opens, with no migration: the release before recreates it and
runs on the newer database, which an update that rolls back needs, `src/update/engine.ts`):

```ts
interface Notice {
  readonly userId: string;
  readonly conversationId: string;
  readonly rev: number; // +1 for each new thing to tell
  readonly subjects: Readonly<Record<string, number>>; // subject -> the revision it came in; the newest 32
  readonly words: { title; body; kind; senderId; conversationKind };
  readonly urgentRev?: number; // the revision that was an emergency
  readonly urgentSource?: "agreed" | "judged";
  readonly origin?: { deviceId: string; platform: DevicePlatform };
  readonly raisedAt: number; // when `rev` became current
  readonly deskRev: number; // the revision the desktops have had their turn for
  readonly notBefore?: number; // the grace after a restart
  readonly told: Readonly<Record<string, number>>; // deviceId -> the revision it has
}
```

- `notify(event)` raises. The event is nothing new when its subject is known, or it names `covers` and all of them
  are known; an emergency is nothing new only if `urgentRev` is at least the revision of one of those subjects.
  Otherwise `rev + 1`, new words, `raisedAt = now`, and `urgentRev = rev` when it is an emergency. An event without a
  subject is always new. A subject is known from the row, or from the rows seen before it.
- A row goes when it is seen (D11), after each phone in `told` (but the reader) is queued a silent clear. A silent
  clear names a conversation only while it has no notice.
- On start every row gets `notBefore = now + 20 s` (I5).

### The decision

```ts
plan(notice, devices, phones, prefs, now): {
  desktops: { deviceId: string; notify: boolean }[]; // only when deskRev < rev
  phone: "now" | "hold" | { at: number }; // hold: until presence changes or it is read
}
level(notice, deviceId, quiet): AlertLevel; // time-sensitive while told[deviceId] < urgentRev
```

`phones` are the person's active registrations when APNs is set up and their pushes are on. The notice is *urgent*
when `urgentRev === rev`, or a phone has not been told `urgentRev` yet. `ackUntil = raisedAt + 45 s`.

Desktops, once per revision, as `desktopNotifyTargets` decides today; besides, every desktop with Gooko in front is
recorded as having it (`notify: false`).

Phone, first rule that fits (`now < notBefore` comes before all: `{ at: notBefore }`):

| # | Case | Phone |
|---|---|---|
| 1 | Urgent | someone is looking at it and `now < ackUntil`: `{ at: ackUntil }`; else `now` |
| 2 | An iPhone is looking at it | `{ at: ackUntil }`, then `now` |
| 3 | `alwaysPushToPhone` | `now` |
| 4 | The turn came from an iPhone and no desktop has Gooko in front | `now` |
| 5 | A desktop has this revision | `hold` while any desktop is in use (`desktopInUse`), `now` once none is |
| 6 | A desktop is in use but none has it (the turn's own device is muted) | `{ at: ackUntil }`, then `now` |
| 7 | Otherwise | `now` |

### The loop

`notify`, `onConversationRead`, `onPresenceChanged`, the ledger's one timer (set to the earliest `at`) and the end of
every delivery call `#reconcile(userId)`: for each notice, the desktops of a new revision first, then settle it if it
is seen (D11), else carry out the phone's part of `plan`. A desktop shown or
recorded writes `told` and `deskRev`. A phone is pushed when `told[phone] < rev`; success writes `told`. A phone in
backoff or over the burst limit is skipped and the timer set to when it may be tried. A delivery in flight is marked
in memory so the loop does not send it twice; the mark is not stored, so after a restart at most one push repeats, and
the collapse id makes it replace the first.

The settings a person can turn off (`push.enabled`, `sessionAskUser`) are read on every pass, as `#flushDeferredEvent`
reads them today. Silent syncs keep their debounce and limits unchanged.

### One builder (P2)

A function in the push folder builds every `PushNotifyEvent` from the conversation's row: `conversationKind`,
`senderId`, the default title, the initiating device (the last interactive client, when the owner drove the turn, an
in-turn card's turn included: F4), urgency (given, or this turn's `mark_time_sensitive`) and the subject. A turn that
parked only on cards already told raises nothing, unless it was marked time-sensitive and no card carried the mark.
P2 keeps that in `pushedAsks`; P3 moves it into the notice (D6). `src/tasks/watch.ts`, `src/gooko/browsers.ts` and `src/routines/dialog.ts` use it too.

### A read needs a person (P1)

- Server: `mark_read` asks the presence snapshot (I6 applied). From a device that is not `away` it is a read. From an
  `away` one it is kept in memory by device and applied when a presence change finds that device `focused`; a
  disconnect drops it.
- Desktop: the main process tells the renderer its presence; `ReadMarker` marks read while it is `focused`, so an idle
  Mac stops, and the person's return sends the read. A browser without Electron keeps the window-focus fallback.

### The person's time zone (P4)

`hello.timeZone` (IANA, checked with `Intl`), kept per person in the store; `isInQuietHours` and the judged
emergencies' day take it and fall back to the host's zone. The desktop and the iPhone send it.

### What changes for a person

- An in-turn card of a turn marked time-sensitive is loud, and obeys the rules about the turn's own device.
- A push that met a backoff or the burst limit arrives late, not never.
- After a restart, reading a conversation still withdraws its notification from the phone.
- An idle or locked Mac no longer marks anything read.
- A still-open card is told once until the conversation is seen; a later turn that ends on it does not chime again.
- An in-turn card (or a Keychain notice) a desktop showed reaches the phone once its person leaves the desktop (F8),
  and its notification is withdrawn from the phone when they open the conversation on a device they are at.
- An emergency someone was looking at goes to the phone as soon as they stop looking, not only after 45 s.
- Quiet hours follow the zone of the person's own devices.

## Phases

- [x] P1: a read needs a person (server and desktop)
- [x] P2: one builder for events
- [x] P4: the person's time zone (server, desktop, iPhone; the Swift is not built yet)
- [x] P3: the notice, `plan()` and the loop; the guardrail page and the Tear model follow

P1, P2 and P4 touch different files and run side by side; P3 comes after them.

## Verification

- Unit tests: a regression test for each of F1 to F4 and F6 that fails without its fix; a table test of `plan()`.
- `pnpm test:tear`: `test/models/push-routing.tear.ts` gains a transport that fails for a while and events with
  subjects, and checks that an unread notice reaches a phone once nobody is at a desktop, whatever happened before.
- On a Mac: `pnpm verify:changed` (the iOS tests), and by hand: leave Gooko in front on an unlocked Mac for three
  minutes, have a reply arrive, and see the phone keep its notification until the Mac is touched.

Done on 2026-12-20, with the host on this branch and the desktop app run from it:
- `pnpm verify:changed`, `pnpm test:macos`: pass.
- An idle, unlocked Mac with Gooko in front: the reply went to the phone at once, the conversation stayed unread, and
  touching the Mac read it and settled the notice (F1).
- A turn started on the iPhone: its reply went to the phone at once.
- An in-turn card while another app was in front: held for 20 s, then shown on the Mac with the phone held, and the
  card's notice carried the Mac as its initiating device (F4). The desktop run from source could not show it: macOS
  refuses notifications to an unsigned Electron.
- Open: the phone did not withdraw its notification after a read (the silent clear went out; not looked into on the
  iPhone, perhaps as before this change). Not done by hand: the card reaching the phone once the Mac is locked and not
  again when its turn parks (F8, covered by tests), the time-sensitive mark (F2), a restart, the person's time zone
  in quiet hours (F6), a failed delivery (F3).
