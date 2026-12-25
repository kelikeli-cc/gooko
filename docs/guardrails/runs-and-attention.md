# Runs and attention

## Scope

Read this before changing `src/conversation-runs.ts`, `src/conversation-runtime.ts`, `src/conversation-queue.ts`,
`src/conversations.ts`, `src/conversation-resume.ts`, `src/open-turns.ts`, `src/agent/`, anything in `src/attention/`, `src/background/` or `src/jobs/`, `extensions/bash-to-background.ts`, `src/gooko/wake-gate.ts`, or the start, hold
and teardown code in `src/gooko.ts`.

## Vocabulary

- **Two axes.** `ProcessPhase` (`none | starting | ready | compacting | closing`) is the process of the conversation's agent. `Run[]` holds the
  turns, each with a `RunPhase` (`starting | streaming | settling`). They are tracked separately
  (`src/conversation-runs.ts`). In the agent, `src/agent/phase.ts`: while a turn ends (`isEnding`) none may begin.
- **`AttentionStore`** (`src/attention/store.ts`): the persisted record of what blocks a conversation on its owner. An
  item is a `question`, an `update` or a `secret`. It talks to SQLite only through a backend
  (`src/attention/sqlite-backend.ts`), so the Tear models run the same class on a memory backend.
- **Answer claim** (`#claims`, `claimForAnswer`): a map from attention id to command key, held while an `answer` command
  is handed to Pi. The item shows `submitting: true`. A second claim is refused with reason `submitting`.
- **In-turn and parked cards.** An `ask_user` card is in-turn while its running turn waits on it, and parked once that
  wait is over (`awaiting_owner_response`) with the card still open.
- **A turn that rests.** When the parked question is all a turn has left to do, its call stays open in the agent's store
  (`src/agent/rests.ts`). For the server and the apps the turn is over; the answer, however late and in whichever
  process, becomes the call's result and the turn goes on (`answers` of the `prompt` that hands it over). When other calls of the round still run, or
  messages wait, the call ends with `awaiting_owner_response` and the answer is a new turn's input.
- **A question the agent goes on without** (`keepWorking`). The call returns at once; the answer is a message, steered or a new turn.
- **`WakeGate`** (`src/gooko/wake-gate.ts`): five questions, always in this order: `archived`, `awaiting`, `running`,
  `no_slot`, `transient_busy`. Only the last one carries a retry delay (`busyRetryMs`, default 500 ms, floor 50 ms).
- **`BackgroundPump`** (`src/background/pump.ts`): one claim, confirm and release loop for the `job`, `pr_follow` and
  `notes_wake` sources. It delivers through the internal `/gooko-wake` call.

## Invariants

- **I1 One active run, many settling.** At most one run is `starting` or `streaming` at any instant
  (`beginStartingRun` refuses otherwise). Several `settling` runs may exist. `finishSettlingRun` removes a run by its
  `runId` only, so an older run that finishes settling never touches a newer run.
- **I2 No leaked `starting` run.** Every path that refuses, queues, fails, stops or loses Pi must take the `starting`
  run out again (`cancelStartingRun`, `takeActiveRunForExit`). A leaked one holds the conversation as running and keeps a
  session slot forever.
- **I3 Status priority.** `computeConversationStatus` (`src/attention/status.ts`): `running` wins over `waiting`, except
  a run waiting on its `ask_user` card, or beside an open one it goes on without (`askingInTurn`), which is `waiting`;
  `waiting.on` is always ordered `["question", "update", "secret"]`. `buildConversationDock` shows no attention while a
  run is `streaming` but those cards (marked `inTurn`), and while one is `starting` also what is `submitting` and no `secret`.
- **I4 Attention is resolved when the input takes effect.** `applyInputToAttention` runs once Pi has accepted the input
  or its entry is stored, never earlier. `markAttentionKeyApplied` keeps the last 200 keys so one input is not applied
  on both paths. A refused or cancelled input resolves nothing and must release its answer claim
  (`releaseAnswerClaim`, `releaseAnswerClaimsByKeys`). One earlier moment: owner `chat` or `handover` that Pi queues
  while a card waits in the turn resolves it at once, or the message would wait behind the card for good.
- **I5 Who supersedes what.** Opening a `question` or an `update` supersedes every open `question` and `update` of the
  conversation. Opening a `secret` supersedes only an open `secret` with the same `name`. Owner `chat` and `handover`
  resolve `question` and `update`; a `peer` message does so only for an assistant listed in the item's `heldFor`.
  None of them resolves a `secret`, and background wakes resolve nothing. A second `ask_user` while a card waits in the
  turn is refused, not superseding: the first one's own turn still waits on it. A question the agent goes on without
  supersedes no card nor is superseded, stays open when the running turn takes the owner's message (`joinsTurn`), and
  holds off no wake, peer's message or resuming of a turn (`hasBlocking`).
- **I6 Expiry and restart.** An `update` card expires after one hour (`REQUEST_TTL_MS` in `src/update/service.ts`), a
  secret request after 24 hours (`PENDING_REQUEST_TTL_MS` in `src/vault/secrets.ts`). On boot `retireUpdatesOnBoot()`
  retires open `update` items only. `question` and `secret` items survive a restart. A yes a tool call waits for
  (`confirmInTurn` in `src/conversation-asks.ts`) ends with its call instead: an answer after it would do nothing, so its
  card is resolved then, and expires on its own when a restart took the call away.
- **I7 The background claim has no `await`.** In `BackgroundPump.handleWakeClaim`, checking the gate, claiming the
  sources, `beginBackgroundRun` (which takes the session slot) and recording the commands happen in one synchronous
  stretch. An `await` in between lets two wakes pass the same check.
- **I8 Claims are released by events, not by a timer.** A claim that never became an entry is released on exactly these
  reasons: `send_message_error`, `settled`, `exit`, `wake_failed`, `retired` (`BackgroundReleaseReason`). Only
  `send_message_error` backs off, from 2 s doubling up to 60 s. A wake blocked by `awaiting`, `running` or `no_slot`
  arms no retry timer. It waits for `poke()` or `slotFreed()`. A released note was due already: it stays urgent and does
  not wait for its batch again (`NotesBackgroundSource.release`).
- **I9 Archiving cleans up.** The teardown steps in `src/gooko.ts` call `BackgroundPump.cancel` (timers, backoff and
  unpersisted claims) and resolve every open attention item of the conversation as `retired`.
- **I10 A hold stops new work only.** `setHold(true)` in `src/gooko.ts` holds off new sessions and routine runs and
  pauses the scheduler and upkeep. It does not stop a running turn, but parks a card one waits on (`holdAsks`), so
  that turn ends. `setHold(false)` calls `pokeAllPending()` so held background work resumes.
- **I11 A turn waits on at most one card, in memory only.** `InTurnAsks` (`src/conversation-asks.ts`) holds the
  `ask_user` call of a running turn; whatever resolves its card (an answer, the person writing, Stop, archiving, a new
  card) lets the call go through `AttentionStore`'s resolved listener, and a wait never outlives its card. An answer to
  that card is the call's result: the `answer` command is claimed, committed and recorded `sent` with disposition
  `handled` on the current run, with no input for Pi, all in one synchronous stretch after `recordCommand`. Nothing
  waits in memory across a restart or a Pi exit: the card stays open, parked (not that of `confirmInTurn`, I6).
- **I11a An answer to a turn that rests is its call's result, once.** The agent says which call it rests on
  (`restsOn` in `get_state`); only an `answer` to that card goes on with it. The tool then asks for
  its answer again and gets it from the record of the command that is being handed over, or that closed the card
  (`askedAgain`), so the claim is held until the agent has said what became of the prompt (`resumed`). From then on the
  turn has its row in `open_turns` (I17): the card is closed, so an agent that dies now must not take the answer with it.
  Any other input ends the call first: with an answer that closed the card but never became a result, else with the
  result it was given when it was parked. A turn rests on one question; a second one of the same answer just ends. A Stop on a turn that rests cancels the card and starts nothing. The run that
  goes on dates from when the card opened, since the apps take off the time waited (`goesOnFrom`: they are not told of a wait
  over a day, so then it dates from the answer). The answer has no disposition `started`, since no message of its own is stored.
- **I12 A command handed over has one teller.** A `bash` command that runs for a minute becomes a job of the same
  process (`Jobs.adopt`, asked by `extensions/bash-to-background.ts`). Until `adopt` returns a job the call tells its
  end; from then on only the job does, also when the command ended or was stopped while it was being handed over (Stop
  then goes through `stop_job`, which tells nothing). The command runs from its start under the job's wrapper with its
  output in the job's log, so nothing about the process changes when it is handed over.
- **I13 Delegated work that waits for a command is not done.** A delegated turn that ends well while a job of its
  conversation is sure to wake it (`Jobs.awaited`: running with `on_complete`, or ended untold) keeps `followUp`, so the
  turn that job starts reports the result; until then its owner gets an `info` note and its batch waits. A job that ends
  without such a turn while the conversation is idle (the person stops it in the app) must report and release
  `followUp` itself (`stopJobFor` in `src/gooko/settled.ts`).
- **I14 A command's end is told once, in the turn if one runs.** While a turn runs, `jobs_ended` (asked at the end of
  every tool call but one that ends the turn, whose result nobody reads: `extensions/job-tools.ts`) claims what
  ended for that call (`claimedCall`); it counts as told only once a reply that neither failed nor was stopped is stored
  after that call's result (`replyStored`). Stored alone is not read: Stop stores the results it cut off. A result no
  reply followed gives it back (`releaseCalls`, on `settled`, `exit` and `retired`), but not on the `settled` of an older
  turn while a newer one runs. What no tool result carried is the pump's, as before.
- **I15 A wait holds nothing back.** `job_status` with `wait_seconds` ends when a command ends, a message waits in Pi's
  queue, the turn is over, its limit is up (`MAX_WAIT_SECONDS`) or Gooko holds new work (`Jobs.waitOver`: an update must
  not wait for it). It lives in memory only.
- **I16 A person's message is never nowhere.** What a Stop keeps from the agent (`giveBack`, `dropQueued` in
  `src/conversation-stop.ts`) is recorded `interrupted` in the same synchronous stretch that takes it out of the queue
  or the hand-off, and stays in the snapshot's `unsent` until a device says it has it (`dismiss_interrupted` with its
  key). The Stop's `dropped` only spares the device a look there: an answer may be late, lost or read by nobody, so
  nothing may rest on it. A device writes its draft before it dismisses. A message sent while a turn is still stopping
  waits at Gooko (`Runtime.stopping`): the agent takes nothing more from its queue in such a turn. When an agent dies,
  what waited is in its store (`gooko.waiting`, I18): it goes on waiting for a turn that is resumed, and comes back as
  `unsent` when none is. A device dismisses only what its draft had room for. When an extension ends a turn, not a Stop,
  the agent answers what waits in a turn of its own; the server's list of what waits changes only with the agent's
  `queue_update`.

- **I17 A turn cut off goes on in the same run, or is reported lost once.** From `agent_start` until it is over a turn
  has a row in `open_turns` (`src/open-turns.ts`). When its agent dies the run stays (`holdForNextAgent`: `starting`,
  `resumes` set, same id, start and commands) and `resumeTurn` (`src/conversation-resume.ts`) hands it to a new agent
  with `go_on`; `settled` is told at its real end only. The row is closed by `agent_settled`, by a Stop before anything
  else happens, by archiving, and when the turn is given up (`MAX_RESUMES`, counted before each try; a full
  house is no try). A drain leaves it and sets its tries back: the next server, or the end of the hold, decides
  (`fateOf`). It goes on with it, or reports it when it waits for its person or was cut off over a day ago; a row of a
  conversation that has had a turn since (a rolled-back server knows no such rows) is only dropped. So an agent that is ending never says `agent_settled`
  (`Session.close`). A turn of which nothing was stored is lost, not resumed: the agent would take up the one before it.
  No call is run again (`endLeftover` in `src/agent/cut-off.ts`): a turn cut off inside a script is left as it is when
  its agent opens with `goesOn`, and `go_on` has Durable go on with that script after the calls it had finished
  (`leftWithScript`). So such an agent stores nothing between the script's call and its result (`Turn.left`).
  A command can outlive an agent that was killed: it is left alone, and the model is told that it may still run
  (`goOnNote`, `ToolCalls.explain`).
  A turn cut off while its card waits is over, not lost: its question is parked and the turn rests.
- **I18 What waits is stored where it will go.** A person's waiting messages are in the conversation's own store
  (`WaitingDoc` in `src/agent/message-queue.ts`), with what the server shows of each (`shown`, opaque to the agent).
  A message leaves that document in the same transaction that adds it to the conversation, so a crash finds it in
  exactly one of the two. Do not give it to Durable's own inbox: that hands messages over by itself after each answer,
  before a compaction, a changed system prompt or a waiting `/compact` had their turn. What an extension queues is not
  stored: its source tells it again. A new server learns what waits from `get_state` (`adoptWaiting`), which is also
  right where the `commands` row still has the text from before a change (`recordAsWaits`).

## Before you change it

- [ ] Editing `src/conversation-runs.ts`, `src/attention/store.ts`, `src/attention/rules.ts`, `src/background/pump.ts`
      or `src/background/source.ts`? Add no `node:sqlite` import. The Tear models run this code as it is.
- [ ] Adding a way for a turn to end? Close its row in `open_turns`, or the next server starts it again.
- [ ] Adding an async branch that starts a turn? Check that every failure and early return releases the `starting` run
      and the answer claim.
- [ ] Adding a background source? Implement `BackgroundSource` and register it with the pump. Do not poll with your own
      `setInterval`.
- [ ] Changing the start order in `src/gooko.ts`? Keep `retireUpdatesOnBoot()`, then `setCallbacks`, then
      `attention.start()`, all before the background sources start.
- [ ] Adding a reason the pump waits? Decide whether it is passive (woken by a poke) or transient (retried). Do not add
      a fixed timeout.

## Pitfalls

- **Plain owner chat carries no marker.** `applyPersistedEntriesToAttention` relies on the count in
  `queuedUnmarkedOwnerChats` (passed as `consumeQueuedUnmarkedOwnerChat`) to tell a queued chat from one sent before
  the card opened. Without it an old message closes a card that opened later.
- **A prompt arriving while a background run fails.** When `send_message` fails and the background run is cancelled,
  `cancelOrClaimBackgroundRun` must hand the run to a waiting `inFlightPrompt` (its kind becomes `prompt`) instead of
  dropping it.
- **A waiting message is known by its id, never by its text.** The agent's `queue_update` and the answers of
  `arrange_queue` and `clear_queue` name ids (`src/agent/message-queue.ts`); a `/skill:name` waits expanded there while
  the item keeps the person's text. A message the model got meanwhile is in neither list of the answer: it is not
  withdrawn, and putting it back would send it twice.
- **`onUnblocked` firing too early.** Code that resolves a secret and then queues a resume command passes
  `deferUnblocked: true` and calls `notifyUnblockedIfClear` after the command is queued (`src/vault/requests.ts`).

## Tests

- `pnpm verify`: `test/agent-session.test.ts`, `test/agent-rest.test.ts`, `test/attention.test.ts`, `test/background-pump.test.ts`, `test/bash-to-background.test.ts`, `test/conversation-runs.test.ts`,
  `test/conversation-resume.test.ts`,
  `test/conversation-handoff.test.ts`, `test/jobs.test.ts`, `test/job-tools.test.ts`, `test/queue.test.ts`, `test/wakeup.test.ts`, `test/pbt-wake-gate.test.ts`
- `pnpm test:tear`: `test/models/attention.tear.ts`, `test/models/wake-gate.tear.ts`,
  `test/models/background-pump.tear.ts`, `test/models/conversation-runs.tear.ts`,
  `test/models/message-queue.tear.ts`, `test/models/agent-session.tear.ts`
- `pnpm test:e2e`: `test/e2e/queue.test.ts`, `test/e2e/in-turn-ask.test.ts`, `test/e2e/ask-keep-working.test.ts`, `test/e2e/jobs.test.ts`
- `pnpm test:parity`, when `src/agent/` or the start, stop or queue code changed
