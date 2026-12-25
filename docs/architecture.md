# Architecture

Gooko is an agent workstation that runs on one always-on Mac (the **host**) and is used from a desktop app and an iOS
app. It is built on [Pi](https://github.com/earendil-works/pi): every conversation is a child process with an agent made
of Pi's packages (`pi-durable` keeps the conversation, `pi-coding-agent` has the tools, skills, extensions and MCP), and
Gooko adds what a long-lived, multi-device assistant needs around it. This document is the overview; the topic docs it links to
describe each part as built. The server also runs on a Linux machine of its own, without the app
([server.md](server.md)); what this page says of the host Mac holds there unless that page says otherwise.

## Pieces

```text
host Mac
┌─────────────────────────────────────────────────────────────────────────────┐
│ Gooko server (Node, src/main.ts; one instance, under launchd)                │
│  ├─ app database (SQLite, src/store.ts): conversations, projected messages,  │
│  │   devices, people, routines, notes, usage                                 │
│  ├─ conversation host: one agent process per active conversation             │
│  │   (src/agent/process.ts, src/conversations.ts), reclaimed when idle       │
│  ├─ bridge: Gooko's tools (extensions/gooko-bridge.ts) reach the server      │
│  │   over the agent's own stdin and stdout, no socket                        │
│  ├─ projects, sessions, worktrees (src/projects/, src/sessions/)             │
│  ├─ routines (src/routines/), PR follow-up, memory upkeep (src/memory/)      │
│  ├─ hosted computer and browser control (src/cua-daemon.ts, src/browser-*)   │
│  └─ client API: WebSocket over TLS, paired devices (src/server.ts)           │
│                                                                             │
│ agents × N  (src/agent/worker.ts; cwd = a worktree, a project folder or an  │
│              assistant home; each keeps its conversation in a SQLite file)  │
└─────────────────────────────────────────────────────────────────────────────┘
        ▲ LAN, or any private network the owner sets up (Gooko does no networking of its own);
        │ loopback only until the owner pairs another device (Linux: decision 6) or turns on listenOnNetwork
┌───────┴──────────────────────────┐   ┌──────────────────────────────┐
│ desktop app (Electron, apps/desktop)│   │ iOS app (SwiftUI, apps/ios)   │
└──────────────────────────────────┘   └──────────────────────────────┘
```

Only the server writes the database; clients connect to it. The renderer uses no Electron-only APIs beyond the
transport, so other clients reuse the same protocol.

## Decisions

These shape the code; change them only on purpose.

| # | Decision | Why |
|---|---|---|
| 1 | One agent process per conversation, Gooko's own, on `pi-durable` (`src/agent/`; not `pi --mode rpc`, not many conversations in one process) | A crash, a memory spike or a kill affects one conversation, and its environment (proxy, folder, sign-ins) is its own. `pi-durable` stores each step as it happens and gives entries and waiting messages ids, which Pi's RPC did not: Gooko had to match queued messages by their text. Pi's own abilities (skills, AGENTS.md, extensions, MCP) come from `pi-coding-agent`, used as a library. `test/parity` holds that the switch changed nothing a person sees |
| 2 | Gooko has its own Pi: a pinned version in this repository, its own agent directory (`~/.gooko/pi`), its own logins (the owner may link them to the host's Pi `auth.json` instead, and nothing else of it: `src/model-auth/pi-link.ts`) | Gooko's extensions and agent are verified against one Pi version; a person's own Pi setup (extensions, packages, settings) never leaks into Gooko's conversations |
| 3 | The bridge uses the agent's own stdin and stdout | Only the server holds them, and the commands an agent runs get pipes of their own, so they cannot reach the channel: no socket, no capability token |
| 4 | Full access by default | Conversations run with the same rights as Pi in a terminal: no sandbox, no command gate, no approvals. The base prompt asks the agent to check with the owner before force pushes, deleting remote branches, merging PRs, commenting on other people's PRs or changing Gooko's own configuration. See `SECURITY.md` |
| 5 | Repository content is loaded as text, never as code | A session loads the repository's `AGENTS.md`/`CLAUDE.md`, skills and prompt templates; it refuses `.pi/extensions`, `.pi/settings.json`, `.pi/mcp.json` and `.pi/SYSTEM.md` (`src/project.ts`) |
| 6 | Every client call needs a device token, loopback included; the server listens on loopback until the owner lets other devices in | Without a sandbox an agent can reach local ports; a host whose owner only uses it from that Mac is not on the network at all. On a Mac, pairing another device turns `listenOnNetwork` on. A standalone Linux server may have a public address, so it never listens on every interface by itself: pairing opens it on its mesh VPN address when it has one, otherwise it takes an explicit `gooko-server listen` or an SSH tunnel. Settings that do not say, or do not read, open nothing. `GOOKO_BIND` overrides all of it, and a change moves the listener without dropping connections (`src/settings.ts`, `src/server-listen.ts`) |
| 7 | Self-signed TLS with a pinned fingerprint | Clients reach the host by LAN address, `.local` name or a private-network address; they pin the certificate's SHA-256, from the pairing link or as proven by the exchange over a short pairing code, instead of checking host names (`src/tls.ts`, `src/pairing.ts`, `src/pairing-code.ts`) |
| 8 | Several people can share one host | Product-level privacy, not OS isolation: see `docs/multi-user.md` |
| 9 | A project has memory; a session does not | A session ends with its task, so what it learned that the repository cannot hold (pitfalls of this host, how outside services behave, why something was decided) belongs to its project: `~/.gooko/projects/<id>/memory/notes.md` (`src/projects/notes.ts`), its person's, never in the repository. Notes are appended via `note_project` and read as files on demand, not placed in the system prompt, so they rank with repository text (decision 5); see `docs/memory.md`. A session an assistant opens for work that is not code (no project) is given that assistant's memory index to read and changes none of it: what is worth keeping goes back in its reply, for the assistant to note |
| 10 | A task is a session, one row of `conversations` (`src/tasks/store.ts`) | Two things with two states each (a task open or done, its session live or archived) only asked people which one to look for. Opening a task opens its conversation, always; finishing one deletes nothing said in it, and writing in it takes it up again, its folder and branch made anew when they were cleaned up a day after (`src/sessions/revive.ts`). `list` (whose list it is on) is apart from `owner_conversation` (whom its next result goes to), which a message from another assistant changes. Work nobody started is no task: it is a suggestion, or something its person asked to have noted (`task_suggestions.asked`) |
| 11 | "Later" is the person's, and always until a time | It once also held what assistants set aside while they waited on someone, so one list meant both "I look at it then" and "nobody can go on", some of it without an end. Now an assistant puts a task there only on its person's word (`later_until`); what the work waits on is a line on the task (`waitingOn`), which stays among the open ones. The server finishes a task when its PR is merged, or when nothing moved on it for a week; one that waits on someone is asked about instead, and one a follow-up looks after is left alone (`src/tasks/cleanup.ts`) |
| 12 | An agent works on another computer only by naming it, with tools of its own (`machine_bash`, `machine_read`, `machine_edit`, `machine_write`, `machine_copy`: `extensions/machine-tools.ts`, `src/machines/`) | The conversation, its files and its other tools stay on the host, so nothing about a session changes; a call says which computer it is for, and one that cannot be reached fails instead of running on the host. What runs there is `pi-env`'s daemon. A person's own computer comes to the server: its app opens a second connection, on once the switch in that app's settings is, so the host needs no login there and nothing on the server can turn it on. No approval for each command, as in decision 4. Scheduled tasks and subagents do not have the tools |

## Conversations

Each conversation has a `kind` (`src/protocol.ts`):

| kind | What it is |
|---|---|
| `main` | A person's own Gooko: one long-lived conversation with a soul (`SOUL.md`), memory and skills |
| `assistant` | Another long-lived assistant a person created, with its own soul and memory |
| `session` | A coding conversation in a project, optionally in its own worktree; no persona, no memory of its own (lasting knowledge belongs to its project: decision 9). Without a project and opened by an assistant, a task session: work that is not code, in a scratch folder. Every session is a task on its assistant's list (`src/tasks/`, decision 10) |
| `run` | One background run of a routine, a memory tidy-up or a follow-up check |

The server works out a session's state (running, queued, needs you, idle, archived) and its git facts (branch,
uncommitted changes, ahead/behind, linked PR and checks) itself; the app and the assistants read those facts instead
of asking a model.

## Runtime

- **Start**: on the first input a conversation's child is started as `node src/agent/start.ts <options>` with
  Gooko's agent directory and Gooko's appended system prompt; its cwd is the worktree, project folder or the
  assistant's home. What the two say to each other is in `src/agent/channel.ts`.
- **Idle reclaim**: a child idle for `GOOKO_IDLE_MINUTES` (30) is stopped, and started again on the conversation's store.
  `GOOKO_MAX_PROCESSES` (8, everyone together) stops the least recently used idle child to make room.
  `GOOKO_MAX_RUNNING_SESSIONS` (3) is per person: a session message that would start a run beyond it waits, shown
  waiting on every device (its sender hears back at once), and is handed over when one of that person's sessions
  settles, oldest first, without holding a Pi process meanwhile; Stop, archiving, a restart (or update hold) or the
  person being disabled drops it as interrupted. A session whose process group still holds other processes (a dev
  server) keeps them until it is archived.
- **Proxy**: none by default. The owner sets one in first-run setup or Settings (with a connection test) or the host
  sets `GOOKO_HTTP_PROXY`, which wins and locks the address. Every Pi process (a conversation's child, the sign-in
  worker) gets it as `HTTP(S)_PROXY`, so a model request has no other way out and fails when the proxy does; the
  commands a conversation runs inherit it from Pi, and a routine's precheck and MCP sign-ins get it as well. Its scope
  (`httpProxyScope`) is the owner's choice either way and covers what the server sends out itself (its git and gh, the
  scripts it runs, APNs, the host's desktop app updates): `conversations` (the default) leaves those on the host's own
  network; `all` gives them the same proxy. `NO_PROXY` names loopback, `.local` and the private ranges; only curl, git
  and gh read a range there, Pi's and Node's own clients do not. A changed address reaches each conversation from its
  next turn (`src/home.ts`). A proxy only the host's own environment names is no conversation's; the server's git uses it
  until the owner chose to go directly.
- **Drain**: a restart waits for running turns to settle (closing the agent's stdin would abort them), bounded in time.
- **Crashes**: a turn whose agent or server died goes on by itself with a new agent (`src/conversation-resume.ts`).
  No call is run again: the model is told that it was cut off and looks first. A script (`codemode`) goes on after the
  calls it had finished, which keep their results; one that was running fails in it as cut off. A turn is given up, and
  its person told, after three agents died in it (a restart on purpose does not count) or when it was cut off more than
  a day ago. A turn that was stopped or that is a routine's run does not go
  on; one that asked its person something goes on with the answer. Messages still waiting are in the conversation's
  store: they are sent by the turn that goes on, and come back as unsent when none does. An agent whose server died
  stops its work, stores what it had and ends; it holds a lock beside its store (`src/agent/lock.ts`), so the next
  server's agent for the same conversation waits for it instead of writing beside it.
- **The agent** (`src/agent/`): `session.ts` drives a conversation. `pi-durable` stores it, makes the requests, asks
  again after a failed one and runs the tools, also the calls that tools and scripts make; compaction, when a waiting
  message is sent and which tools are declared stay Gooko's, after the rules of Pi's own `AgentSession`, which the
  extensions were written against. A conversation from before this (a Pi JSONL file) is copied into a store the first
  time it goes on, and the file is kept (`src/agent/import.ts`).
- **Prompt layers**: Pi's default system prompt is kept; Gooko appends its base layer (`src/prompt.ts`; a
  session's leaves out what is said of a memory it does not have), the person's `USER.md`, the assistant's
  `SOUL.md`/`AGENTS.md`, and per-conversation context. The date is not in the system prompt; it rides on the first
  message of the day.
- **Two-axis lifecycle**: process phase (`none | starting | ready | compacting | closing`) is tracked separately from
  turn runs (`Run[]`: `starting | streaming | settling`), with at most one active (`starting | streaming`) run per
  conversation while allowing concurrent `settling` runs (`src/conversation-runs.ts`, `src/conversations.ts`). Each run
  owns its `fromSeq`, `abortedBy`, and started hand-off keys; its participating actors and `decisionAnswerContinuation`
  are derived from `commands` rows bound to `run_id`.
- **Structured input origin & pending attention**: every command records `origin`, `intent`, structured `details`, and
  `run_id` in `commands`; non-chat prompt bodies carry only a hidden command-key marker (`<!--gooko:cmd <key>-->`) and
  owner chat carries none (`src/conversation-input.ts`, `src/store-commands.ts`). The agent keeps each message's command
  key beside it (`src/agent/transcript.ts`), so an entry is bound to its command exactly. Open blocking requests (`question`
  from `ask_user`, `secret` from `request_secret`, `update` from `request_update`) live in SQLite `attention`
  (`src/attention/`). `request_secret` and `request_update` return `terminate: true` on write so the turn stops
  cleanly. `ask_user` waits in its turn instead: the answer is the call's result and the turn goes on
  (`src/conversation-asks.ts`); owner `chat`/`handover` entering Pi's queue lets the card go (`superseded`, read next in
  the same run); after `ASK_WAIT_MS` (5 min), on drain or hold, or when its Pi exits, the card is parked: the turn
  shows as finished, its process may end, and the card stays open. When the question was all that was left to do, the
  call stays open in the conversation's store and the answer, however late, is still its result: the same turn goes on
  (`src/agent/rests.ts`). When something else comes first, or other calls of the round still run, the call returns
  `terminate: true` like the others, and an answer after that starts a new turn. With `keepWorking` the call does not
  wait at all: the agent goes on with what does not depend on the answer, any number of such cards stay open, and each
  answer is steered into the running turn or starts one. No answer is ever assumed for a person. Stop cancels open
  `question`/`update` items, and a restart keeps `question`/`secret` while retiring `update`. Input-vs-attention rules
  apply when Pi accepts an input (idle hand-off or persisted queued entry), with two-phase claim/commit for `answer`.
- **Status & unified background delivery**: conversation state (`running | waiting | idle`) is computed in one pure
  function from active runs and open attention (`src/attention/status.ts`). Background sources — assistant notes
  (`src/background/notes-source.ts`), finished background commands (`src/jobs/jobs.ts`), and PR follow-ups
  (`src/sessions/pr-follow.ts`) — register with `BackgroundPump` (`src/background/pump.ts`) instead of pushing prompts
  or maintaining separate retry loops. When a conversation is idle, has no open attention, and (for sessions) has a
  free turn slot (`src/gooko/wake-gate.ts`), `/gooko-wake` atomically acquires the slot and pulls/coalesces ready
  sources into one custom-message turn; unpersisted claims release on `send_message` error, settle, process exit, or
  boot reconciliation. A background command that ends while a turn runs does not wait for that: the turn's next tool
  result carries it (`tellEndedJobs`, `extensions/job-tools.ts`), and a turn with nothing left to do can wait for one
  with `job_status` (`wait_seconds`, `src/jobs/wait.ts`).
- **Waking assistants**: a session an assistant started and asked to report back writes an action note when it stops
  (work handed out in one turn waits for the rest of that turn's, at most 10 minutes; a word steered into work already
  running does not make it part of this turn's), and so does what any session sends it with `send_to_assistant`, which
  waits for no other work (an @ in a reply only shows a name); `BackgroundPump` wakes the assistant when ready. Notes
  that do not wake (a session failed to start, a stop it was waiting on) wait for the person's next message. A note on
  how a run ended also carries a card for the person, a line that opens on the run's reply with the pictures the reply
  shows under it, so the assistant says only what they need without opening it (`src/sessions/result-cards.ts`). Notes are brought up to date
  when claimed: one the person overtook by talking to the session directly wakes nobody, and `send_to_session` holds a
  message once to show what the person said there (`src/sessions/news.ts`; `docs/follow-ups.md` for follow-ups and the
  built-in daily routines).
- **Settle check** (opt-in, the owner's `settleCheck` setting, Settings → Projects): before a session's run that
  changed something (an `edit`, `write`, `bash` or similar call) settles with a closing reply, one model request
  without tools reads the person's request and the run (`extensions/settle-check.ts`) and looks only for a claim of
  completion the run does not back: part of a named set done, a stub in place of the real thing, no check run after the
  last change or a failed one, a finish condition not reached. On a concern it adds a hidden `gooko-settle-check`
  message and the run goes on once (Pi's `agent_before_settle`); at most once a run, never on a run that was stopped,
  failed or ended on a tool that waits for the person. It fails open: a timeout, an error or an answer it cannot read
  settles the run as before. The bridge asks the server (`settle_check`) at each settle, so the switch reaches running
  sessions; the request's cost is a `usage` entry of kind `settle-check`.
- **Teardown**: archiving a session and deleting an assistant invoke the same ordered subsystem cleanup list
  (`src/gooko/teardown.ts`).

## Client protocol

`src/protocol.ts` is the contract for both apps.

- The server stores raw session entries (Pi's JSON shape) in SQLite (`entries.entry`) and projects them on read/emit into a typed
  `ProjectedEntry` union (`hidden | user | assistant | tool_result | trigger | notice | compaction`, protocol `v12`)
  enriched with `commands` metadata, persisted `tool_duration_ms`, clean user text/attachments, structured `stop`
  reasons, owner `todo` (the `wrap_up` tool's, called right before the closing message and carried by it, else an older reply's hidden comment; its quick replies are offered
  in `Dock.next` while a tap still answers them, `src/dock-next.ts`, and the apps show them in place of the to-do line), deduplicated tool images, nested tool call traces, each tool call's step label (the verb,
  what it acted on and what it risks, worked out from the whole arguments by `src/shared/tool-step.ts`),
  and what an entry takes from the entries before it: how long a tool call and a message's thinking
  took (`src/shared/step-time.ts`), what a maintenance call changed for good (`src/shared/receipts.ts`, protocol `v13`)
  what an `ask_user` card got while its turn waited (`tool_result.answers`, with `AttentionItem.inTurn`, protocol
  `v14`)
  and what its turn has come to at it: how long it has taken (`turnMs`), its receipts joined and the calls a stop broke
  off (`EntryStop.brokenOff`; `src/shared/turn-tally.ts`, protocol `v17`), which the apps read off the turn's last entry,
  and what a system wake-up says in one line (`trigger.line`, a label and its values for the app to word, on a waiting
  message too: `src/shared/system-trigger.ts`; `lines` when several began one turn) and how a result card stands
  (`expanded`, `preview`: `src/run-card-view.ts`), both protocol `v17`
  (`src/entry-projection.ts`, `src/entry-projection-batch.ts`, `src/entry-projection-fit.ts`). Clients render projected fields without parsing raw entries, body comments, or
  regex-matching provider/system text, and idle reclaim or compaction never changes visible history.
- Client history caches (Desktop and iOS SQLite, schema `v5`) key cache invalidation on `historyGeneration` plus
  protocol version (`/p<version>`) and skip persisting frames when connected to a server on a different protocol version.
- The apps and the server are updated separately and nothing translates between two versions. While one side is
  behind, each app says which to update. An app from `MIN_CLIENT_PROTOCOL` on is sent conversations as they are: the
  server keeps what it sends additive for the apps of that window, checked against each version's frozen samples and
  closed sets of values (`test/protocol-window.test.ts`). An app below it is sent no conversation (it could not read
  it). The desktop app fills in what a server of that window leaves out
  (`apps/desktop/src/olderServer.ts`).
- Each projected entry is keyed by the Pi entry id (idempotent writes); streamed deltas go only to live clients; a
  stopped answer is stored as `aborted` with what was shown. What is streaming (`LiveDraft`, kept per run for
  snapshots, never stored) has the shape of a stored message (protocol `v13`): ordered `parts`, the thoughts and text
  being written and each running tool as a `tool_call` where it started. The server and the desktop app make it from
  the same `live` events with the same code (`src/shared/draft-parts.ts`). After a resume or a restart the server reconciles the
  tail with the agent (`get_entries`).
- Per conversation a client gets a snapshot, then numbered updates. A gap in `seq` or a new `epoch` means subscribe
  again. History pages are fetched separately.
- Rules both apps need are the server's, and it sends their outcome as fields; what depends on one window is the app's
  (the table in `docs/guardrails/protocol-and-projection.md`). The list of conversations goes as its changed rows
  (protocol `v19`, `src/server-conversations.ts`).
- Composer and blocking state (`queue`, `handoff`, `notes`, `attention`, `notices`) are delivered as one `Dock` object
  in snapshots and replaced whole on `gooko_dock` live events.
- Commands are serialized per conversation and carry an idempotency key; a command counts as sent only once the
  server has stored it. Stop (`abort`), steer, and structured card answers (`answer`, carrying `request` id and answers
  formatted server-side) are distinct commands. A person's message that no agent gets (a Stop took it out of the queue,
  the agent went away) stays in the snapshot's `unsent` until a device has it back or it is dismissed.
- Pairing: a short-lived one-time code plus the certificate fingerprint in a pairing link or QR code, or 6 digits to
  type, which prove the certificate through a password-authenticated key exchange (`src/pairing-code.ts`,
  `src/cpace.ts`; tries are counted in `src/accounts.ts`). Devices can be revoked, which disconnects them at once.

## Projects, sessions and worktrees

A project is a folder on the host (`~/.gooko/projects/<id>/project.json`) with one or more repository folders. The
first folder is the session's cwd; others are read-only references unless a worktree is made for them. Folders own
their base branch, worktree switch, files to copy, setup and archive scripts; scripts are read only from
`~/.gooko/projects/<id>/`, never from the repository. Each session gets its own block of ports and
`GOOKO_*` variables naming its folders; each person's Gooko and assistants get a block too, so a preview they start
never sits in a session's block. A session idle for six hours loses the background processes it left behind: its
own, and listeners on its block that no other conversation started (`src/reaper.ts`). Each process carries which Gooko
started it, so a second one on the same computer (the demo, a test run) and the installed one leave each other's alone;
only the one at `~/.gooko`, and only on a Mac, goes by a port alone. Background commands it started
with `start_job` (`src/jobs/jobs.ts`), and `bash` commands that ran for a minute and became one of those
(`extensions/bash-to-background.ts`: the same process, at most 10 of both kinds at once in a conversation), keep running until
they end, time out or the session is archived. Archiving runs each worktree's
archive script, checks for leftover processes and removes a worktree only when it has nothing uncommitted. See `src/projects.ts` and `src/sessions/layout.ts`.

## Routines

`src/routines/scheduler.ts`: one-shot, interval, 5-field cron and manual routines, each in its own time zone. A script can run
before the model (exit 2 skips the run without calling a model) or be the whole run; it runs in the routine's project,
assistant or Gooko folder, with the saved secrets the owner allows that routine as environment variables. A missed run is caught up once after a restart. Precheck scripts can read `$GOOKO_CURSOR` and write
`$GOOKO_CURSOR_NEXT` (`src/routines/run.ts`): the server promotes `cursor.next` to `cursor` only on skip (exit 2),
script-only exit 0, or a model run that succeeds or notifies, and discards it if the run fails before notifying.
Results go to a conversation, to findings only, or to the record.

## Further reading

| Topic | Doc |
|---|---|
| What Gooko takes from Pi instead of writing | `docs/pi-reuse.md` |
| Long conversations, compaction and memory | `docs/memory.md` |
| Follow-ups and the built-in daily routines | `docs/follow-ups.md` |
| Several people on one host | `docs/multi-user.md` |
| Self-update | `docs/update.md` |
| Tests and live checks | `docs/testing.md` |
| Prompt audit | `docs/prompt-audit.md` |
| Where ideas came from | `docs/research.md` |
