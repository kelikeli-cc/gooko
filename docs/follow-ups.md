# Follow-ups and the built-in routines

Gooko has one mechanism for acting on its own: routines (`src/routines/`). Something an assistant promised to look at
again, the morning brief and the daytime check are all routines, differing only in kind and default settings. There
is no separate store of leads and no separate patrol.

## Follow-ups (`kind: "watch"`)

A follow-up waits on something that has not happened yet: a reply, a review, a release, an email.

- **Who creates one**: the assistant in a conversation. When it promises to look again, it calls
  `save_schedule(kind: "watch")`, writes how to check into `prompt` (the command, link or integration it would use
  then) and the earliest time a result could exist into `run_at`. If it cannot say how to check on this machine, it
  creates nothing and promises nothing. Gooko and every assistant can create one; the nightly memory tidy-up cannot. A
  person can create one too in Settings → Schedules, with the type **Follow-up**.
- **When it checks**: from `runAt` on. After a check that finds nothing, the next one comes
  `clamp(now − runAt, 1 day, 3 days)` later: days 0, 1, 2, 4, 7, 10 and 13 (`nextWatchCheck`, defined in
  `src/routines/cron.ts` and re-exported from `src/routines/scheduler.ts`).
- **When it ends**:
  - A run calls `notify_owner`: on news, or on finding that it cannot be checked from here, it says so with that tool
    and the follow-up ends.
  - `untilAt` passes (by default 14 days after the first check, at most 60 days): it ends and leaves a line in the
    conversation that created it saying nothing came of it.
  - Ending means turning off. The record stays under **Ended** on the Schedules page, where it can be opened again or
    deleted.
- **Attached to a task**: when `save_schedule` carries `task` (a task id; one of the person's tasks that is
  not done), the result, or "nothing came by the last day", becomes that task's to-do, and a task set aside for
  later comes back with it. While the follow-up is on, the server does not finish the task by itself, neither after a
  week nor for a merged PR. Finishing the task turns the follow-up off. `task: "none"` detaches
  it.
- **Permissions**: the same as any other routine, with no extra read-only restriction. The run's prompt asks it to
  check and change nothing; a secret still needs the person's approval one by one (`src/routines/secrets.ts`).
- **Where the result goes**: always "notify only on a finding", through the usual notification routing
  (`src/push/routing.ts`): the desktop first, the phone if it stays unread, and silently on the phone during quiet
  hours.

## Following a session's pull request

Separate from routines: a coding session can have Gooko follow its open pull request (`src/sessions/pr-follow.ts`, a
`BackgroundSource`). A follow-up acts on GitHub in the person's name (it pushes, answers and resolves threads), so it is
opt-in: per pull request (saying yes to one PR does not follow another opened later in another of the session's
worktrees), or for every PR, which the person chooses once.

- **Turning it on**: the person flips **Follow this PR** in the session's details (`sessions.pr.setFollowed`), or tells the
  agent, which calls `follow_pr`. When the agent has opened a PR, the tool's description has it end that turn by asking,
  with `wrap_up` quick replies such as "Follow this PR" / "Not now" in the person's language; on yes it calls
  `follow_pr`. It asks once per PR, not after later pushes. Gooko does not watch the agent's commands for a PR: one the
  agent forgot to ask about is not followed until the person says so.
  `follow_pr` looks the PR up at once: without an open PR nothing is turned on and the agent says so. The PRs chosen
  are kept by address (`approved`): `follow_pr` adds the PR it names (the agent passes the address `gh pr create`
  printed; without one, the session's open PRs), the switch the PR shown beside it (a client that does not say: the
  session's own PR). Turned on before a PR was opened, the open PRs the next look finds are the ones chosen. Switched
  off beside one of several PRs followed, only that one stops; a PR followed again starts from a first look.
- **Every PR, without asking**: a switch in Settings → Projects (each person's own, `autoFollowPrs`, off by default), and
  in a project's settings "Default / On / Off" (`prFollow.auto` in `project.json`, which wins). Then, after each turn,
  Gooko looks for open PRs on the session's branches and takes them up by itself (`#takeUp`), and one its badge shows as
  open is taken up when the badge is read: so also the PRs open when it was switched on, and a draft once it is ready
  for review. Never one another account opened (a colleague's branch checked out to review), nor one the person stopped
  following (`declined`: by the switch or `unfollow_pr`) until they turn it on again; `unfollow_pr` without an address
  is a no to all of the session's (`declinedAll`), as the PR may have been opened a moment ago. What is on a PR a day old at most
  is news, as reviews may have come while the turn that opened it ran. The agent is told not to ask
  (`GOOKO_PR_FOLLOW=auto`, read when its process starts).
- **A PR that stalls**: a followed one nothing moved on for two working days (no push, no word) is handed over once more
  for that head, if something the session could settle stands in its way: a failing check, a conflict, an open review
  thread (`stalledFeedback`). One that only waits for a review or a merge wakes nobody; the morning brief says whom or
  what it waits for, and does so for the person's open PRs that no session follows too.
- **What it watches**: from the moment it is turned on (what is on the PR already is not news), a failing check, a
  merge conflict, reviews and comments of the repository's people, and review threads. A round is handed over when the
  head's checks finished and nobody wrote for 5 minutes, at the latest 20 minutes after its first item
  (`src/projects/pr-watch.ts`). The session is woken with one message to handle it as the `pr-feedback` skill says: at
  most 8 times a day, 15 minutes apart; rounds of bots' threads alone at most twice per PR. A project adds its rules
  in `project.json` `prFollow`.
- **Cost**: only followed sessions are looked at: every 3 minutes, and a followed session without a known open PR is
  asked for one every 15 minutes and after each of its turns. A session nobody chose to follow is never looked for a PR,
  but a PR its badge shows as open is still read every 15 minutes at most (one batched query, `refreshBadges`), so a
  merge on GitHub still shows and still finishes its task; nothing is done about that PR.
- **After the merge** (`src/tasks/tasks.ts` `prMerged`, `src/tasks/cleanup.ts`): once the session's PR is merged and no
  other it follows is open, its task is finished by the server, without a notification, a to-do left on it
  (most often the ask to merge) included. Not one that asks its person for an answer, that they set aside for later, or
  that a follow-up looks after or just wrote its finding on. Another turn in the session opens the task again. Its folder is put away a day after its last word and
  its end; the local branch goes too, unless another PR of it is open, followed or not (`hasOpenPr` asks GitHub for its
  other worktrees). Nothing is followed while a task is finished.
- **When it ends**: `unfollow_pr` (named, that PR alone), the switch, or the PR found merged or closed with no other
  followed PR open or still to be looked at (one chosen a moment ago).
  A round not yet sent is dropped then. A chosen PR that none of the session's folders is on any more is read by its
  address, so its end is seen too.
- **State**: `pr-follow:<session>` in the kv table, with `on: true` or `on: false` written out. A state from before
  following was opt-in (no `on`) is upgraded once at start: followed if it had looked at a PR and was not switched off,
  otherwise not. A followed state from before PRs were chosen one by one (no `approved`) follows the PRs it had looked at.

## Daily notification limit

`ScheduleInfo.notifyLimit` is how many notifications one routine may send in a day. An assistant sets it with
`save_schedule`'s `notify_limit`; the interface has no control for it yet, and a save without it keeps the old value.

Once the limit is reached, `notify_owner` in a run does not send. The note goes into a small file of that person's
instead (`src/routines/held.ts`: one line each, dropped after 48 hours, at most 20). Every routine run can read it
through `$GOOKO_HELD_NOTES`. The built-in morning brief takes the whole file when it starts (moves it into this run's
directory), checks that each note still holds and includes those that do; notes held while it runs wait for the next
brief. There is no queue, and no other code needs to know about it.

## Pause all

Each person can pause all of their own scheduled tasks (the switch in Settings → Schedules, stored as
`routinesPaused` in their personal settings). While paused, a repeating task lets its times pass and does not catch up
with a burst after resuming; one-off tasks and follow-ups stay pending and run after resuming; running a task by hand
is not affected. An assistant is told about the pause by `list_schedules` and when it saves a task.
A task whose model's login has expired stays due instead, and runs once after the owner signs in again
(`src/model-auth/live.ts`).

## Built-in routines

Like "Weekday PR review" and "Weekly profile and project check-up", these are created for the owner, off by default,
and turned on in Settings → Schedules (`BUILTIN_SCHEDULES`, `src/routines/builtins.ts`):

| Routine | When | What it does | Limit |
|---|---|---|---|
| Morning brief | daily at 09:30 | What needs you today: who waits on your reply, what is due soon, which tasks wait on you. Sends nothing when there is nothing | 1 a day |
| Daytime check | daily at 11:10, 15:10 and 19:10 | Whether a connected app has something waiting on you; it goes into **Suggestions** on the Tasks page. It notifies only for what cannot wait until tomorrow | 2 a day |

Both only read: integrations, `gh` and the task list. They send no messages, post no comments and change nothing; a
step they could take becomes a suggestion (`suggest_task`), not part of a notification. They see only the apps that
are already connected. Work in another assistant's area goes on that assistant's list (`list`), so starting it opens a
session of that assistant; only Gooko and its routines may name another.

The daytime check keeps no record of what it has said. The server allows one suggestion per source and refuses, with
the reason, a suggestion for a source that is already a task, for one the person dismissed (for a quiet period), and
for one whose earlier suggestion went unanswered, until that source moves again (`src/tasks/suggestions.ts`); the check notifies only for the suggestions it newly
made. A suggestion that no longer holds (they replied, the ticket closed) is withdrawn by its next run.

When a built-in's prompt changes, a copy nobody edited takes the new prompt at the next start (recognized by the hash
of its old prompt, `refreshBuiltinPrompts`); a copy the person edited is left alone.

The database records which built-ins were created (`schedules_builtin_seeded`): one that was deleted is not created
again, and a new one is created at the next start. Members get none yet.
