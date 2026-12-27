# One API for the apps: names, types and errors (protocol 20)

> No issue · Status: in progress (P1 and P2 done)

## Background

The apps talk to the server over one WebSocket: a request is `{ t: "request", key, method, params }`, and
`src/shared/methods.ts` says for each of the 104 methods who answers it and who may call it. That table works. What
does not:

| Today | What it costs |
|---|---|
| `client.request<T>(method, params)` takes `T` on trust; the desktop app repeats result types of its own | A changed answer compiles and fails on screen |
| Six methods carry a second method in `op` or `action` (`model_auth`, `members`, `server_update`, `session_run_script`, `session_setup_action`, `update_queue`), and `assistant_memory` answers two shapes | Access and the refusal while restarting are per method, so what is inside is checked by hand (`src/gooko/requests.ts`, `src/model-auth/requests.ts`) |
| An error is a string | An app cannot tell "no permission" from "restarting" from "sign in first" |
| `src/access.ts` finds IDs by the names of params and passes a request that has none of them | A param renamed in one place only skips the check without a sound |
| Names follow no rule (`get_x`, `x_status`, `list_x`, `x_runs`, `toggle_x` that sets) | Each new one is a guess |

## Goals and non-goals

- Every method is `domain.verb` or `domain.resource.verb`, with one table of names, params, results, access and what
  happens while the server restarts.
- The compiler ties a call in the desktop app and its handler on the server to the same types.
- An error has a code an app can act on, over the WebSocket and over `/v1/*`.
- An ID in a request cannot go unchecked.
- **No compatibility.** The server and both apps move to protocol 20 together (agreed 2026-12-27): no old names, no old
  error shape, no window of older versions.
- Not here:
  - **The agents' tools** (`src/gooko/dialog.ts`, `src/shared/bridge-methods.ts`, `extensions/`, `skills/`). Eleven
    share a name with a method (`create_session`, `save_schedule`, `get_project`). They are what the model reads
    and what stored conversations contain: they stay as they are, and so do the parity goldens (one drops a field, see P3).
  - **Frames other than `request` and `response`** (`snapshot`, `entry_updated`, `command`, pairing …) and their
    `conversation` field. Both sides already have types for them.
  - A schema library or code generation, and `/local/update`, which only the server's own command calls.

## Decisions

| # | Decision | Why / what was given up |
|---|---|---|
| D1 | Rename all methods, in one pull request | Few people use Gooko now, so it never gets cheaper. Half renamed is worse than not at all |
| D2 | One version, everywhere: `MIN_CLIENT_PROTOCOL` goes, and an app of another version (or of none) gets `welcome`, may call only `server.update.*` and `devices.revoke`, and is sent nothing else; it shows the notice that says which side to update | Replaces I8 of `docs/guardrails/protocol-and-projection.md`. Today only opening a chat is held back, and lists go to every socket. What it takes out is listed in P3. Given up: an iPhone that waits for TestFlight shows no chats until it is updated |
| D3 | `server.update.*` and `devices.revoke` keep their names and shapes from protocol 20 on | Not old code kept alive, only a promise for later: with it, a newer app can still update a server that is behind. It does not help this once, so P4 updates the server first |
| D4 | Types only; the server still reads params with `makeParamHelpers`, whose field names are checked against the contract | A type says nothing about what arrives. A schema library would check both at once, for a dependency and a rewrite of every handler |
| D5 | Handlers become maps from method to function, not `switch` | In a `switch` over a generic method TypeScript cannot tie each `case` to its result. `src/server.ts` already does this for its own methods |
| D6 | The table names every ID param and its kind. A needed one that is missing is `invalid_params`; someone else's gets the answer of one that does not exist, `not_found` unless the table's note says otherwise | Fails closed, where today it fails open |
| D7 | `whileRestarting: "refuse" \| "allow"` replaces `mutating`, stated for every method | A verb does not tell: `conversations.draft.save` and `sessions.script.stop` must work while the server waits to restart, or a draft is lost and what it waits for cannot be stopped. One check stands in front of the handlers in `src/gooko/requests.ts`. What `src/server.ts` answers itself is all `allow`, as today, and a test holds it there |
| D8 | `error: { code, message }`. No `retryable`, no `details` | Whether to offer "Try again" follows from the code and the method (below); nothing would read `details` today. Either can be added when something needs it |
| D9 | `failed` instead of `internal`, and its message stays as written | Much of it is useful as it is: Git refusing a push, a full disk. Only the stack stays on the server |
| D10 | On and off is one method, `setEnabled` | `toggle_*` never toggled: it took the state |

## The rules

They go into a spec of their own in `docs/`, listed in the guardrails table of `AGENTS.md`, in the pull request that
makes them true (P3). Before that they would describe an API that is not there.

### Names

- `<domain>.<verb>` or `<domain>.<resource>.<verb>`: lower case, `camelCase` inside a part, the verb last.
- Reading: `list` a collection, `get` one thing or a state; `search`, `check`, `probe`, `preview` for what they say.
- Writing: `create`, `save` (new or changed, whole), `update` (only the fields given), `delete` (gone), `remove` (taken
  off a list, the thing stays), `set<Field>`, `start` / `stop` / `cancel`.
- Never a second method in a param. A param may choose how (`sessions.pr.merge` with `method: "squash"`), not what.

### Params and results

- `camelCase`. The thing the domain is about is `id`; anything else is `<kind>Id` (`conversationId`, `projectId`,
  `scheduleId`). In `conversations.*` and `sessions.*`, `id` is the conversation. Integrations go by `name`.
- A result is an object, never a bare list: `{ skills: [...] }`.
- A moment is `…At` in milliseconds; a length has its unit (`timeoutMinutes`, `durationMs`).
- A write answers with the new state when nothing pushes it (settings, devices, members, secrets, automation), and
  with `{}` or the new `id` when a frame does (conversations, tasks, projects).

### Errors

| Code | HTTP | When | "Try again" |
|---|---|---|---|
| `invalid_params` | 400 | A field is missing or wrong; an unknown method | |
| `unauthorized` | 401 | The device's token is not valid (HTTP; a socket is closed instead) | |
| `forbidden` | 403 | Only the admin may | |
| `not_found` | 404 | Not there, or someone else's: the two are never told apart | |
| `conflict` | 409 | Not in this state: the name is taken, the task is not ready | |
| `too_large` | 413 | A file over the limit | |
| `rate_limited` | 429 | Too many at once | yes |
| `restarting` | 503 | The server is about to restart and takes nothing new | yes |
| `not_configured` | 409 | Something has to be set up first: no account, no driver, not a Mac | |
| `unavailable` | 503 | Something it depends on does not answer now | yes |
| `timeout` | 504 | It took too long | reads only |
| `failed` | 500 | Everything else; the message says what | |

- A write that timed out may have happened: an app never offers to do it again (`sessions.pr.merge`). One function
  decides this in each app, from the code and whether the method is a read.
- The message is for a person, in their language, and says what to do. An app shows it and never searches it.
- The apps' own errors take the same shape: no answer in time is `timeout`, no connection is `unavailable`.
- `ClientError` without a code is `failed`. Codes are given where an app or a person acts on them, not on all of the
  460 or so call sites.
- HTTP answers `{ error: { code, message } }`. A conversation that is someone else's becomes 404 there too (an upload
  says 403 today).

## Approach

### The table (`src/shared/methods.ts`)

```ts
"schedules.runs.get": {
  area: "routines",
  access: "self",                 // or "owner"
  ids: { runId: "run" },          // conversation, project, schedule, run, device, files, folders, or "handler"
  whileRestarting: "allow",
},
```

- A kind says the form too: `run` is a number, `files` and `folders` are lists, the rest is text. An optional ID is written
  `"projectId?"`, and `null` counts as absent (both apps send `conversationId: null` when no chat is in view).
- `"handler"` means the handler checks it (`tasks.complete`): written down, so a test can go through them.
- `ids` is typed by the contract: a param called `id`, `ids`, `…Id`, `…Ids` or `extraDirs` that
  the table leaves out does not compile.
- Two that differ are kinds of their own: `schedules.save` takes the ID of a new schedule (`scheduleOrNew`),
  `conversations.search` the one of a project that was removed (`projectOrRemoved`).
- Rules that hang on more than an ID stay in `src/access.ts` by method name: shared integrations, and which settings a
  member may change. Those names are typed `RequestMethod`, so the rename cannot miss one.

### The contract (`src/shared/rpc-contracts.ts`)

```ts
export interface RpcContracts {
  "schedules.runs.get": { params: { runId: number }; result: { run: ScheduleRunDetail } };
}
```

- The compiler holds its keys to those of the table, both ways.
- `client.request("schedules.runs.get", { runId })` knows its result, with no `<T>`.
- The settings answer is put together in three places (`userContext` in `src/access.ts`, `listenAddress` in
  `src/server.ts`): its handler returns its part, and the contract types the whole that is sent.
- The result types the desktop app had for itself are in `src/shared/rpc-results.ts`, one of each.

### iOS

- An enum `RpcMethod` with the methods the app calls. `ClientMessage.request` takes it instead of a string, so the
  requests sent past `AppState.request` (`ReplySender.swift`, background, push, unpairing) cannot be missed;
  `scripts/guard.mjs` checks each against the table.
- Types cannot reach Swift, so every answer the iPhone app decodes gets a sample in
  `test/fixtures/protocol-samples.json`, typed by the contract on the server's side and decoded in
  `apps/ios/GookoTests/ProtocolSamplesTests.swift`.

### What checks what

| Check | Holds |
|---|---|
| `tsc` | Table and contract have the same methods; every method has a handler with its result; every ID param has a kind |
| Biome (`scripts/biome/request-frame.grit`) | No request frame built by hand: `requestFrame` types its params, for the window and the main process |
| `scripts/guard.mjs` | The form of a name; no param called `op` or `action`; the iOS enum; one protocol number in both apps |
| Tests | Below |
| Review (`REVIEW.md`) | The right domain and verb, the right code, a message that helps |

No lint rule against `throw new Error` in handlers: such an error arrives as `failed` with its text, and is no danger.

## Phases

`main` can be released after each of them. P1 and P2 do not change what goes over the wire.

- [x] **P1 Types.** The contract for today's names, handler maps (`src/gooko/answers.ts`), typed `client.request`, the
      desktop app's own copies gone. Request frames are built in one place (`src/shared/request-frame.ts`), which a
      Biome rule holds. `VariedMethod` in the contract is only for the three methods whose answer depends on their
      params: it goes with them in P3.
- [x] **P2 Safety.** `ids` and `whileRestarting` in the table for today's names, with today's behaviour; `authorize`
      fails closed; error codes inside the server (`src/shared/error-codes.ts`, `errorCode` in
      `src/client-errors.ts`), not sent yet. `session_run_script` and `model_auth` keep their own restart check until P3
      splits them. `toggle_skill` took any ID, another person's project skill too: it answers `not_found`. The whole
      table is gone through in `test/access-table.test.ts`.
- [ ] **P3 Protocol 20.** One pull request, one commit for each step:
      1. **Names and params** on the server and in the desktop app, with the split methods. The compiler does not see:
         `apps/desktop/electron/outgoing.ts` (watches `save_draft` for the main process's drafts),
         `scripts/usage-report.mjs` (reads the table with a regular expression; counts under old names stay under
         them), `spikes/`, and names in comments, docs and `docs/guardrails/`.
      2. **The iPhone app**: enum, params, errors.
      3. **Errors** on the wire and over `/v1/*`, `src/export/http.ts` included. Everything that reads one as text:
         `apps/desktop/electron/file-upload.ts`, `apps/desktop/electron/server-requests.ts`,
         `apps/desktop/src/files/fileSource.ts`, `apps/ios/Gooko/Network/PinnedHTTPSClient.swift`. The bare
         "malformed or unsupported request" in `src/server.ts` becomes `invalid_params`.
      4. **What D2 takes out**: `apps/desktop/src/olderServer.ts` and where it is asked, `hostTakesQuotes` on iOS, the
         older branch in `src/server-conversations.ts`, `ConversationInfo.runStartedAt` (the server's own
         `runStartedAt` stays), `snapshot.interrupted` with its line in one parity golden, the frozen fixtures `p16` to
         `p19` with the iOS test and the `scripts/verify-changed.mjs` rule that read them,
         `test/protocol-window.test.ts`. Tests that say `hello` without a protocol say it.
      5. **The rules**: the spec, the guard and Biome rules, `docs/architecture.md`, `docs/multi-user.md`,
         `docs/update.md`, the guardrail page.
- [ ] **P4 Release.** A server that follows `main` can take P3 as soon as it is merged, so the release is made at once
      and nobody updates before it is out:
      1. publish the desktop and server release and upload to TestFlight;
      2. back up, then update the server, while the apps still speak protocol 19: from the app, or with
         `node src/cli.ts update` or `gooko-server update`. A Mac whose server came with the app updates the app there
         first, which brings the server along;
      3. the desktop apps, then the iPhone.

      On a host Mac that needs Gooko's proxy to reach GitHub, download the new desktop app before step 2: the old one
      cannot ask the new server for the proxy.

If P3 has to be taken back: the previous release of both apps and the server of the backup. No data changes its form, so
nothing in the database has to go back.

## Verification

- **Access**, one test over the whole table: for each method with an ID of a kind, another person's ID is answered like
  one that does not exist, and a missing one with `invalid_params`. For each `"handler"` one that members may call, a case
  with another person's ID that changes nothing; a method without a case fails the test. Each member against each
  `owner` method: `forbidden`.
- **Restarting**: every `refuse` method answers `restarting`; saving a draft, stopping a script and cancelling a sign-in
  work; `src/server.ts` answers no `refuse` method.
- **Errors**: a sample of each code, decoded by both apps; no stack in any; each `/v1/*` answer with its status.
- **Names**: no old name is left as a method in `src/`, `apps/` or `test/`; the agents' tools are unchanged,
  and so is `test/parity/` but for the field P3 names.
- **Another version**: an app of protocol 19 gets the notice, no lists and no crash, and so does this one with a server of
  19. A client of protocol 21 can ask for and start the server's update, and call nothing else.
- `pnpm verify:changed`, with the iOS tests and the scroll lab.
- By hand, with real data: open a chat, send, stop, queue a message; every settings page; a routine run; a wrong model
  key; an upload that is too large; pairing a new device; on the iPhone a push while the app is closed.

## All methods

Written from the table and the handlers of 2026-12-27: 104 methods become 128. `id?` is optional. "By the handler" is
read from the code, and proven by the tests of P2. The last column is today's behaviour, unchanged; `conversations.setModel`
and the queue are refused further in today (`src/conversations.ts`).

These answer an unknown ID without an error, and go on doing so: `mcp.import` skips it; `mcp.login.get` and
`mcp.login.cancel` say that the sign-in has ended.

**Conversations**

| Now | v20 | IDs it names | While restarting |
|---|---|---|---|
| `search` | `conversations.search` | conversationId?: conversation, projectId?: project (a removed one is allowed) | allowed |
| `conversation_records` | `conversations.records.list` | id: conversation | allowed |
| `history_around` | `conversations.history.getAround` | id: conversation | allowed |
| `mark_read` | `conversations.markRead` | id: conversation | allowed |
| `set_model` | `conversations.setModel` | id: conversation | refused |
| `save_draft` | `conversations.draft.save` | id: conversation, fileIds?: file | allowed |
| `dismiss_interrupted` | `conversations.unsent.dismiss` | id: conversation | allowed |
| `update_queue` (edit) | `conversations.queue.edit` | id: conversation, itemId: by the handler, fileIds?: file | refused |
| `update_queue` (delete) | `conversations.queue.delete` | id: conversation, itemId: by the handler | refused |
| `update_queue` (reorder) | `conversations.queue.reorder` | id: conversation, itemIds: by the handler | refused |
| `update_queue` (steer_now) | `conversations.queue.sendNow` | id: conversation, itemId: by the handler | refused |
| `update_queue` (clear_all) | `conversations.queue.clear` | id: conversation | refused |
| `list_jobs` | `jobs.list` | conversationId: conversation | allowed |
| `stop_job` | `jobs.stop` | conversationId: conversation, id: by the handler | refused |

**Tasks with code (sessions)**

| Now | v20 | IDs it names | While restarting |
|---|---|---|---|
| `create_session` | `sessions.create` | projectId?: project, assistantConversationId?: conversation, extraDirs?: folder, fileIds?: file | refused |
| `rename_session` | `sessions.rename` | id: conversation | allowed |
| `session_info` | `sessions.get` | id: conversation | allowed |
| `session_diff` | `sessions.diff.get` | id: conversation | allowed |
| `session_setup_action` (retry) | `sessions.setup.retry` | id: conversation | refused |
| `session_setup_action` (skip) | `sessions.setup.skip` | id: conversation | refused |
| `session_setup_action` (cancel) | `sessions.setup.cancel` | id: conversation | refused |
| `session_run_script` (status) | `sessions.script.get` | id: conversation | allowed |
| `session_run_script` (start) | `sessions.script.start` | id: conversation | refused |
| `session_run_script` (stop) | `sessions.script.stop` | id: conversation | allowed |
| `session_merge_pr` | `sessions.pr.merge` | id: conversation | refused |
| `session_pr_follow` | `sessions.pr.setFollowed` | id: conversation | refused |
| `session_sync_base` | `sessions.base.sync` | id: conversation | refused |
| `session_add_worktree` | `sessions.worktrees.add` | id: conversation | refused |

**Tasks and suggestions**

| Now | v20 | IDs it names | While restarting |
|---|---|---|---|
| `task_done` | `tasks.complete` | id: by the handler | refused |
| `task_reopen` | `tasks.reopen` | id: by the handler | refused |
| `task_park` | `tasks.park` | id: by the handler | refused |
| `task_unpark` | `tasks.unpark` | id: by the handler | refused |
| `task_history` | `tasks.history.list` | none | allowed |
| `suggestion_accept` | `suggestions.accept` | id: by the handler | refused |
| `suggestion_dismiss` | `suggestions.dismiss` | id: by the handler | refused |

**Assistants**

| Now | v20 | IDs it names | While restarting |
|---|---|---|---|
| `save_assistant` | `assistants.save` | id?: by the handler | refused |
| `delete_assistant` | `assistants.delete` | id: by the handler | refused |
| `assistant_profile` | `assistants.profile.get` | conversationId: conversation | allowed |
| `save_assistant_profile` | `assistants.profile.save` | conversationId: conversation | refused |
| `assistant_memory` (without file) | `assistants.memory.list` | conversationId: conversation | allowed |
| `assistant_memory` (with file) | `assistants.memory.get` | conversationId: conversation | allowed |
| `design_avatars` | `assistants.avatars.suggest` | none | allowed |

**Projects**

| Now | v20 | IDs it names | While restarting |
|---|---|---|---|
| `browse` | `projects.browse` | none | allowed |
| `get_project` | `projects.get` | id: project | allowed |
| `save_project` | `projects.save` | id?: project | refused |
| `remove_project` | `projects.remove` | id: project | refused |
| `project_branches` | `projects.branches.list` | id: project | allowed |
| `project_copy_preview` | `projects.copyFiles.preview` | id: project | allowed |
| `set_project_secrets` | `projects.secrets.set` | id: project | refused |

**Scheduled tasks**

| Now | v20 | IDs it names | While restarting |
|---|---|---|---|
| `list_schedules` | `schedules.list` | none | allowed |
| `save_schedule` | `schedules.save` | id?: schedule, or new, projectId?: project, assistantId?: by the handler | refused |
| `delete_schedule` | `schedules.delete` | id: schedule | refused |
| `run_schedule` | `schedules.run` | id: schedule | refused |
| `set_schedule_enabled` | `schedules.setEnabled` | id: schedule | refused |
| `schedule_runs` | `schedules.runs.list` | id: schedule | allowed |
| `schedule_run` | `schedules.runs.get` | runId: run | allowed |
| `schedule_history` | `schedules.runs.listRecent` | none | allowed |
| `allow_schedule_secrets` | `schedules.secrets.allow` | id: schedule | refused |

**Skills**

| Now | v20 | IDs it names | While restarting |
|---|---|---|---|
| `list_skills` | `skills.list` | none | allowed |
| `get_skill` | `skills.get` | id: by the handler | allowed |
| `save_skill` | `skills.save` | projectId?: project, previousId?: by the handler | refused |
| `delete_skill` | `skills.delete` | id: by the handler | refused |
| `toggle_skill` | `skills.setEnabled` | id: by the handler | refused |

**Integrations (MCP) and Mac apps**

| Now | v20 | IDs it names | While restarting |
|---|---|---|---|
| `list_mcp` | `mcp.list` | none | allowed |
| `save_mcp` | `mcp.save` | none (by name) | refused |
| `delete_mcp` | `mcp.delete` | none (by name) | refused |
| `toggle_mcp` | `mcp.setEnabled` | none (by name) | refused |
| `probe_mcp` | `mcp.probe` | none | allowed |
| `discover_mcp` | `mcp.discover` | none | allowed |
| `parse_mcp_import` | `mcp.parseImport` | none | allowed |
| `import_mcp` | `mcp.import` | ids?: by the handler | refused |
| `mcp_login_start` | `mcp.login.start` | none (by name) | refused |
| `mcp_login_complete` | `mcp.login.complete` | loginId: by the handler | allowed |
| `mcp_login_status` | `mcp.login.get` | loginId: by the handler | allowed |
| `mcp_login_cancel` | `mcp.login.cancel` | loginId: by the handler | allowed |
| `mcp_logout` | `mcp.logout` | none (by name) | refused |
| `dismiss_mcp_signin` | `mcp.login.dismiss` | conversationId: conversation | allowed |
| `get_mac_apps` | `macApps.get` | none | allowed |
| `save_mac_apps` | `macApps.update` | none | refused |
| `grant_mac_app` | `macApps.grant` | none | refused |
| `distrust_shortcut` | `macApps.shortcuts.distrust` | id: by the handler | refused |

**Models**

| Now | v20 | IDs it names | While restarting |
|---|---|---|---|
| `list_models` | `models.list` | none | allowed |
| `model_auth` (test) | `models.test` | none | allowed |
| `model_auth` (list) | `models.auth.list` | none | allowed |
| `model_auth` (start) | `models.auth.start` | none | refused |
| `model_auth` (status) | `models.auth.get` | loginId: by the handler | allowed |
| `model_auth` (answer) | `models.auth.answer` | loginId, promptId: by the handler | allowed |
| `model_auth` (cancel) | `models.auth.cancel` | loginId: by the handler | allowed |
| `model_auth` (logout) | `models.auth.logout` | none | refused |
| `model_auth` (link_pi) | `models.auth.linkPi` | none | refused |
| `model_auth` (unlink_pi) | `models.auth.unlinkPi` | none | refused |

**Secrets**

| Now | v20 | IDs it names | While restarting |
|---|---|---|---|
| `list_secrets` | `secrets.list` | conversationId?: conversation | allowed |
| `submit_secret` | `secrets.submit` | conversationId?: conversation, projectId?: project, scheduleId?: schedule, requestId?: by the handler | refused |
| `cancel_secret_request` | `secrets.requests.cancel` | conversationId: conversation, requestId?: by the handler | refused |
| `delete_secret` | `secrets.delete` | conversationId?: conversation | refused |
| `revoke_conversation_secrets` | `secrets.revoke` | conversationId?: conversation | refused |

**Settings, setup, browser and computer**

| Now | v20 | IDs it names | While restarting |
|---|---|---|---|
| `get_settings` | `settings.get` | none | allowed |
| `save_settings` | `settings.update` | none | refused |
| `get_automation_status` | `automation.get` | none | allowed |
| `save_automation_settings` | `automation.update` | none | refused |
| `check_proxy` | `proxy.check` | none | allowed |
| `setup_status` | `setup.get` | none | allowed |
| `setup_skip` | `setup.setSkipped` | none | allowed |
| `setup_model` | `setup.setModel` | none | refused |
| `setup_doctor` | `setup.diagnose` | none | allowed |
| `onboarding_status` | `onboarding.get` | none | allowed |
| `dismiss_onboarding` | `onboarding.dismiss` | none | refused |
| `browser_open_login` | `browser.openLogin` | none | allowed |
| `browser_stop` | `browser.stop` | none | allowed |
| `computer_install` | `computer.install` | none | refused |
| `computer_grant` | `computer.grant` | none | refused |

**Devices, people and this connection**

| Now | v20 | IDs it names | While restarting |
|---|---|---|---|
| `create_pairing` | `devices.createPairing` | none | allowed |
| `rename_device` | `devices.rename` | id: device | refused |
| `revoke_device` | `devices.revoke` | id: device | refused |
| `list_machines` | `machines.list` | none | allowed |
| `members` (list) | `members.list` | none | allowed |
| `members` (create) | `members.create` | none | allowed |
| `members` (invite) | `members.invite` | id: by the handler | allowed |
| `members` (rename) | `members.rename` | id: by the handler | allowed |
| `members` (enable, disable) | `members.setEnabled` | id: by the handler | allowed |
| `register_push` | `push.register` | none | refused |
| `test_push` | `push.test` | deviceId?: device | allowed |
| `set_client_state` | `client.setState` | conversationId?: conversation | allowed |
| `server_update` (state) | `server.update.get` | none | allowed |
| `server_update` (check) | `server.update.check` | none | allowed |
| `server_update` (start) | `server.update.start` | requestId?: by the handler | allowed |
| `server_update` (pending) | `server.update.getPending` | requestId: by the handler | allowed |
| `update_proxy` | `server.update.getProxy` | none | allowed |
