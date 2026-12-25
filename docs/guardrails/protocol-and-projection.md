# Protocol and projection

## Scope

Read this before changing `src/protocol.ts`, `src/entry-projection.ts`, `src/entry-projection-batch.ts`,
`src/entry-projection-fit.ts`,
`src/conversation-input.ts`, `src/store-commands.ts`, `src/conversation-runtime.ts` (`buildSnapshotMessage`),
`src/conversation-fit.ts` (`projectLiveEvent`, `fitDraft`), what the server works out for the apps
(`src/shared/tool-step.ts`, `src/shared/step-time.ts`, `src/shared/receipts.ts`, `src/shared/turn-tally.ts`,
`src/shared/draft-parts.ts`, `src/shared/system-trigger.ts`, `src/shared/plain-preview.ts`, `src/shared/media-type.ts`,
`src/run-card-view.ts`, `src/shared/task-view.ts`, `src/shared/pr-tone.ts`, `src/sessions/next-steps.ts`,
`src/conversation-records.ts`),
`src/server-conversations.ts`, `src/shared/turn-start.ts`, `apps/desktop/src/views/conversation/sendingEcho.ts`, `apps/desktop/src/historyMerge.ts`, `apps/desktop/src/olderServer.ts`,
`apps/desktop/src/clientEarlier.ts`, `apps/desktop/electron/history-cache.ts`,
`apps/ios/Gooko/Store/EarlierHistory.swift`, `apps/ios/Gooko/Network/ProtocolModels.swift`,
`apps/ios/Gooko/Store/HistoryCacheStore.swift` or `apps/ios/Gooko/Store/ConversationReducer.swift`.

## Vocabulary

- **`PROTOCOL_VERSION`**: the wire version, defined in `src/protocol.ts` (the number lives there only). The desktop
  imports it; iOS repeats it as `protocolVersion` in `apps/ios/Gooko/App/AppIdentity.swift`.
- **`ProjectedEntry`**: what clients receive for one stored entry. The raw Pi JSONL stays untouched in SQLite; the
  projection is a union on `kind`, where `hidden` is a placeholder `{ seq, id, kind: "hidden" }`.
- **`mediaRev`**: a per-conversation counter (`conversations.media_rev`). It goes up when a background scan rewrites
  an entry and the server sends `entry_updated`.
- **Delta snapshot**: on reconnect a client sends `since: { seq, entryId, mediaRev? }`. When the server can vouch for
  that point it answers with only the entries after it (`delta: true`, `baseSeq`).
- **Ranges**: the client cache table `ranges (conversation_id, epoch, min_seq, max_seq)`. It records which contiguous
  runs of `seq` are cached, so a slice is served only when it has no hole.

## Whose work it is

| The server's | The app's |
| --- | --- |
| A rule both apps would need, or that needs what is stored or the server's clock: whether and since when a turn runs, which message an entry is, what has ended, order, counts | What depends on this window or this moment: scrolling, folding, drafts, the connection, a message between Send and the answer |
| Facts as fields and keys | Words in the app's language, times and dates, layout, colors of a tone |

The server sends facts, not a layout. A field costs next to nothing; sending a whole list again for one row of it does.

## Invariants

- **I1 One protocol number, two places.** `apps/desktop/electron/transport.ts` imports `PROTOCOL_VERSION` from
  `src/protocol.ts`, so the desktop cannot drift. The server and iOS must be changed together; `scripts/guard.mjs`
  compares `src/protocol.ts` with `apps/ios/Gooko/App/AppIdentity.swift`. A change to any wire field also updates
  `test/fixtures/protocol-samples.json`.
- **I2 A message is known by its command's key, never by its words.** The key is the id it waits under in the agent's
  queue; the agent stores it beside the message (`sentAs`, `src/agent/transcript.ts`), the server binds the entry to
  that command (`CLAIM_COMMAND`), and the apps get it as the entry's `key`. An app draws its own message only until the
  command is answered: before that the host has listed it (`handoff`), from then on it is the host's, in the hand-off, the
  queue or the conversation, each by that key. No app counts messages, compares texts or waits a while to tell.
- **I2a Marker boundary.** Plain-text owner `chat` carries no marker: `piMessage === rawMessage === command.message`.
  Every input with files or a quote and every non-chat input carries exactly one `<!--gooko:cmd <key>-->`
  (`src/conversation-input.ts`). For entries of an agent that said no `sentAs`, the marker binds them, and only those rows
  (`MARKED_COMMAND`); when matching undelivered commands, `src/store-commands.ts` then allows the text fallback only
  for chat without files or a quote, with non-empty text.
- **I2b A quote is worded for the model once.** Clients send and read `MessageQuote` (`{ text, seq? }`) and never put
  a quote into `message`. `src/shared/message-quote.ts` alone cuts it and turns it into what the model reads.
- **I3 Budgets never split a URI.** `src/entry-projection-fit.ts` caps one entry at `ENTRY_BYTES` (512 KiB), one
  string at `STRING_CHARS` (32 * 1024 characters) and one page at `PAGE_BYTES` (4 MiB). Truncation goes through
  `cutUriSafe`, which never cuts inside `gooko://files/<64-hex>`, `gooko://fs?...` or a UTF-16 surrogate pair.
- **I4 When a snapshot may be a delta.** `buildSnapshotMessage` returns `delta: true` only if all hold:
  `(since?.mediaRev ?? 0)` equals the stored media revision; `since.seq` is a positive safe integer;
  `store.entryIdAt(id, since.seq) === since.entryId`; at most 50 entries are newer (it asks for 51); and the
  projection returned every one of them. Otherwise it sends the full snapshot.
- **I5 `entry_updated` replaces in place.** `applyEntryUpdateToView` and `ConversationReducer.applyEntryUpdate`
  replace the entry with the same `seq` if it is loaded. They never append, never change `total` and never touch the
  streaming draft. The desktop cache's `replaceEntries` updates existing rows and `media_rev` only; it does not
  change `ranges` and does nothing for another epoch.
- **I6 Cache version and self-healing.** Desktop: `CACHE_SCHEMA_VERSION = 5`, `DEFAULT_MAX_BYTES` 100 MiB,
  `KEEP_ACTIVE_TAIL = 200`, file mode `0600`. iOS: `cacheSchemaVersion = 6`, `defaultMaxBytes` 50 MiB. A cache whose
  `user_version` differs is deleted and recreated, not converted. The desktop also rebuilds on `SQLITE_CORRUPT` (11)
  and `SQLITE_NOTADB` (26). The desktop's `bindDevice` clears everything when the device, the protocol suffix
  (`/p<version>`) or the history generation changes.
- **I7 Epochs and media revisions in the cache.** In the desktop cache's `save`, a different `epoch`, or a non-delta
  snapshot whose `mediaRev` differs from the stored one, drops that conversation's cached rows in the same
  transaction. A delta snapshot of a new epoch keeps them: the host already matched `entryId`, so `adoptEpoch` moves
  the rows to the new epoch.
- **I8 Two versions meet while one side updates.** Nothing translates between them, and neither side may break. An app
  from `MIN_CLIENT_PROTOCOL` on (`src/protocol.ts`, said in its `hello`; one that names none is taken as it is) is sent
  everything. One below the window gets its `welcome` and its requests answered, but no snapshot, no updates and empty history
  pages, `history` and `history_around` alike (`clientReadsConversations` in `src/server.ts`; a new request that
  answers with entries is gated there too): it cannot read them, and the desktop app from before protocol 13 broke its
  whole window on the first one. `MIN_CLIENT_PROTOCOL` stays below `PROTOCOL_VERSION` only while what
  the server sends still reads as each version of the window: a field the apps of that version always got is still
  sent, with the same JSON type, and a closed set of values (a `kind`, a `type`, `ModelErrorKind`, `SecretScope`,
  `DevicePlatform`…) has no value they do not know. Each version is frozen as it ships
  (`test/fixtures/protocol-samples-p<N>.json` and `protocol-values-p<N>.json`); `test/protocol-window.test.ts` holds
  what the server sends to every version in the window, and the iOS tests decode their samples too. A change an older
  app cannot read raises `MIN_CLIENT_PROTOCOL` with `PROTOCOL_VERSION`. The desktop app following a server
  of the window fills in what it cannot draw without (`apps/desktop/src/olderServer.ts`: a wake-up without its `line`,
  tasks without their `row`, a pull request without its `tone`, a running turn without its start) and translates nothing else, and nothing at all for a
  server below the window; it offers no quote to one before protocol 17, which would drop it (`takesQuotes`, on iOS
  `hostTakesQuotes`). iOS fills in nothing: until the server is updated it shows no number beside "For you", tasks in the
  order they come and a pull request without its color. It shows a tool call whose `step` it cannot read by its name, and
  drops a frame it cannot decode.
- **I9 A string cut for the wire is still text.** Cut what goes to the apps with `safeSlice`
  (`src/shared/message-format.ts`) or `cutUriSafe`, never a plain `slice`: they keep UTF-16 pairs whole. JSON carries
  a lone half as an escape that iOS's decoder refuses, and the app drops the whole frame.
- **I10 A window starts where a turn began.** A full snapshot (its latest 50 entries) and a `history` page reach back
  to the newest entry that begins a turn (`alignedEntries` in `src/conversation-runtime.ts`; `turnStartBetween` in
  `src/store-windows.ts` matches `opensTurn` in `src/shared/turn-start.ts`: an owner's user message, or a trigger stored
  as a user message or as a shown custom message such as a job's), at most `TURN_REACH_MAX` (192)
  entries from their newest one and always one contiguous run of `seq`. `TURN_REACH_MAX` stays within the desktop's
  `WINDOW_OPEN_OVER`. A longer turn is cut where the page is; never leave a hole inside a turn to reach its start.
- **I11 A request for older history is never dropped.** Both apps keep one request per conversation
  (`apps/desktop/src/clientEarlier.ts`, `apps/ios/Gooko/Store/EarlierHistory.swift`) through the local cache, the
  snapshot it waits for, a reconnect and being followed, and end it only when it is answered, when the loaded history
  changes underneath it, or when the host does not answer in time (which ends `loadingHistory`). One that could not be
  sent is kept, not ended; a late answer for an older top is set aside without ending the current one. The
  conversation asks again only when its history or `loadingHistory` changes: a request ended any other way leaves it
  stuck.
- **I12 An entry says the same however it is sent.** What `projectEntries` takes from earlier entries (a call's
  arguments, the time before a message, what the turn has come to: `src/shared/turn-tally.ts`) is the same for a whole
  page, a page that starts inside a turn, a live entry and an `entry_updated`: it reads back in the store as far as it
  needs. The tally kept of each conversation's newest entry only saves that reading, and is used only for the entry
  right after it. An app reads what a turn came to off the turn's last entry and never works it out itself, nor what a
  wake-up says (`line`, `lines`) or how a result card stands (`expanded`, `preview`): it only words and draws them.
- **I13 What a list shows is decided once, on the server.** The order of tasks, what a row says (`word`, `row`), the
  numbers beside "For you" (`taskCounts`), a pull request's `tone` and the next steps of a session with the messages they
  send are worked out in `src/shared/task-view.ts`, `src/shared/pr-tone.ts` and `src/sessions/next-steps.ts`. An app
  filters by `attention`, puts keys into words and writes times; it never sorts tasks, counts them for a badge, reads a
  color out of a pull request's state, or writes a message to the model. Whether a routine has ended is said the same way
  (`ended`, `hasEnded` in `src/routines/cron.ts`).
- **I14 The server says when a turn is going.** `ConversationState.turnStartedAt` is there exactly while one is, from the
  moment its message is taken, and counts from the message that began it once that is stored
  (`buildConversationState`). It is sent whenever the active run changes (`#turnChanged` in `src/conversations.ts`) and
  when such a message is stored. An app shows a turn as working by this field alone; `streaming` only says that the
  written answer is over, and `ConversationInfo.running` is for lists.
- **I15 The list of conversations is sent as its changes.** `src/server-conversations.ts` keeps what each app was last
  told: `conversations_changed` brings only the rows that differ, nothing is sent when none does, and the whole list goes
  when a conversation came, went or moved, or to an app from before protocol 19. So an app never drops a row of such a
  message, and never changes one for good by itself: the server would not say it again.

## Before you change it

- [ ] Changed the wire format in `src/protocol.ts`? Update `apps/ios/Gooko/Network/ProtocolModels.swift` and
      regenerate the samples: `GOOKO_UPDATE_FIXTURES=1 node --test test/protocol-samples.test.ts`.
- [ ] Raised `PROTOCOL_VERSION`? Raise `protocolVersion` in `apps/ios/Gooko/App/AppIdentity.swift` too, freeze the
      new version (`GOOKO_FREEZE_PROTOCOL=1 node --test test/protocol-window.test.ts`, again until a release has it),
      and decide `MIN_CLIENT_PROTOCOL`: kept, if every version in the window still reads what is sent (I8); raised
      otherwise, removing the frozen files of the versions it leaves out and what `apps/desktop/src/olderServer.ts`
      fills in for them.
- [ ] Added a value to a closed set (a `kind`, a `type`, an enum iOS decodes)? It is in `CLOSED_VALUES`
      (`test/protocol-window.ts`), and an app of the window that does not know it is reason to raise
      `MIN_CLIENT_PROTOCOL` (I8).
- [ ] Added an entry or `customType` that clients must not see? Project it as `{ seq, id, kind: "hidden" }`. Never
      drop its `seq`.
- [ ] Changed the cache tables, what is extracted into their columns, or a field of a cached entry the app cannot
      draw without? Raise both `CACHE_SCHEMA_VERSION` (desktop) and `cacheSchemaVersion` (iOS).
- [ ] Made a field required, or changed the shape of one? An app below the window is sent no conversation (I8), and
      one in it must still read it (`test/protocol-window.test.ts`); the desktop app must still read the server that
      is behind: fill it in `apps/desktop/src/olderServer.ts`.
- [ ] Changed command acknowledgement? `previousCommandAck` (`src/conversation-input.ts`) must still answer
      `duplicate` for `sent`, `delivered`, and `pending` while the key is in flight.

## Pitfalls

- **A missing `hidden` entry.** `loadLatest` and `loadOlder` return a slice only when
  `last.seq - first.seq + 1 === entries.length`. One dropped `seq` makes a hole that never heals.
- **The epoch can go down.** A new runtime starts at `epoch: 0`. Compare epochs with `!==`, never with `>`.
- **Duplicate `seq` in one cache write (iOS).** `apps/ios/Gooko/Store/HistoryCacheStore.swift` deduplicates by `seq`,
  keeping the last, before it sums `batchBytes`. Without that the byte total used for pruning drifts.

## Tests

- `pnpm verify`: `test/protocol.test.ts`, `test/protocol-samples.test.ts`, `test/protocol-window.test.ts` (the window),
  `test/entry-projection.test.ts`,
  `test/input-origin.test.ts`, `test/desktop-history-cache.test.ts`, `test/pbt-desktop-state.test.ts`,
  `test/desktop-client.test.ts` (an older server), `test/draft-parts.test.ts`, `test/tool-summary.test.ts`,
  `test/receipts.test.ts`, `test/system-trigger.test.ts`, `test/trigger-words.test.ts`, `test/run-card-view.test.ts`,
  `test/task-view.test.ts` and `test/next-steps.test.ts` (I13), `test/live-turn-start.test.ts` (I14),
  `test/server-conversations.test.ts` (I15), `test/sending-echo.test.ts` (I2), `test/entry-facts.test.ts` (I12), `test/turn-assembly.test.ts` (the cases both apps run:
  `test/fixtures/turn-assembly.json`)
- `pnpm verify`: `test/turn-aligned-window.test.ts`, the older-history cases in `test/desktop-client.test.ts`
- `pnpm test:tear`: `test/models/protocol-sync.tear.ts`, `test/models/history-paging.tear.ts`
- `pnpm test:e2e`: `test/e2e/protocol.test.ts`
- `pnpm verify:ios`: `apps/ios/GookoTests/ProtocolSamplesTests.swift`,
  `apps/ios/GookoTests/ConversationReducerTests.swift`, `apps/ios/GookoTests/ConversationReducerPropertyTests.swift`,
  `apps/ios/GookoTests/HistoryCacheStoreTests.swift`, `apps/ios/GookoTests/EarlierHistoryTests.swift`
