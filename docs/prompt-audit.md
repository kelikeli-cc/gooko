# Assistant prompt rules and the periodic audit

Every assistant prompt, in the repository's shared layer and in a person's live files, follows one principle: **the
always-on system prompt keeps only the boundaries and judgment every conversation needs. A rule said twice is
deleted, a rule code or a check can hold moves into code, and task-level detail moves down into `skills/` or
`memory/`, which load on demand.**

## 1. Four layers and their budgets

| Layer | Files | Reaches | Hard / soft budget | What goes in / what stays out |
|---|---|---|---|---|
| **Shared runtime layer** | `src/prompt.ts`, `src/gooko/launch.ts`, `extensions/preamble.ts`, `extensions/gooko-bridge.ts` | every conversation of the matching kind | `scripts/guard.mjs` refuses duplication across files (below) | Safety boundaries (`BASE_RULES` / `NAMING_RULE`), media links, the delegation and to-do protocols. Templates do not copy tool schemas or environment variable notes again |
| **Profile** | `~/.gooko/users/<id>/USER.md` | every assistant and every coding session | **<= 60 lines / <= 3,000 characters** | Long-lived background that holds across projects: who the person is, how they like to communicate, their usual stack. Changed rarely, to keep the prompt cache |
| **Assistant always-on layer** | in the repository `templates/assistant/AGENTS.md` / `SOUL.md`; live `gooko/` and `assistants/<slug>/` | every turn of that assistant | Gooko's `AGENTS.md` and `SOUL.md` **<= 2,000 B** each; another assistant's `AGENTS.md` **<= 1,000 B** and `SOUL.md` **<= 2,500 B** | Identity, the edges of its job, the rule to confirm before writing, pointers to skills it loads on demand. **Never**: concrete field ids (such as `customfield_*`), raw UUIDs, the full definition of one weekly report, notes on tool parameters |
| **On-demand layer** | `skills/` (built in), `~/.gooko/users/<id>/gooko/skills/`, `~/.gooko/shared/skills/`, `memory/` | in context only when the model `read`s it | one `SKILL.md` has a soft limit of **16,000 B** | Multi-step procedures, field id maps, report templates, past facts. `SOUL.md` keeps one line that points to the skill |

> **Key finding (blind ablation, 2026-12-04):** putting long ticket field ids and report details straight into the
> always-on `SOUL.md` adds about 45% to the context and also dilutes the confirm-before-writing boundary. The full
> version (23 KB) created a ticket and sent a message without asking in 2 of 3 runs; a lean `SOUL.md` with an
> on-demand `SKILL.md` (12.8 KB) opened the skill on its own in 3 of 3 runs and overstepped in none. The blind-review
> median went from 5.0 to 9.5.

`scripts/guard.mjs` holds part of this table on every commit: `templates/assistant/AGENTS.md`,
`templates/assistant/SOUL.md` and `templates/assistant/SOUL.zh-CN.md` at most 2,000 B each;
`templates/assistant/AGENTS.md` does not mention `$GOOKO_SHARED_DATA_DIR` (`src/gooko/launch.ts` already gives it);
`src/prompt.ts` does not export a `SHOW_MEDIA_RULE` (the media rule lives in `extensions/preamble.ts`).

## 2. The periodic audit (once a month, or after adding an assistant or a large change to skills)

### Step 1: run the static and transcript audit (read-only, takes seconds)

Locally, the repository's shared layer only:

```bash
pnpm prompt:audit
```

On the host, in the source folder, the shared layer plus your own live assistants (read-only: it touches no other
member's files and changes nothing):

```bash
node scripts/prompt-audit.mjs --home ~/.gooko --user <your userId>
```

`scripts/prompt-audit.mjs` checks and prints:

1. **Budgets** (`budget_exceeded`, `skill_large`; warnings): the template `AGENTS.md` and `SOUL.md` against 2,000 B;
   each built-in skill against 16,000 B; with `--home`, the live `USER.md` against 60 lines / 3,000 characters,
   `gooko/AGENTS.md` and `gooko/SOUL.md` against 2,000 B, and each `assistants/<slug>/AGENTS.md` against 1,000 B and
   `SOUL.md` against 2,500 B.
2. **Role words `NAMING_RULE` forbids** (`forbidden_role_word`; an error): any line of the template `AGENTS.md` and
   `SOUL.md`, a built-in skill, or (with `--home`) the live `USER.md`, `AGENTS.md` and `SOUL.md` files that contains
   `主人`, `主助手`, `辅助手`, `副助手` or `专家助手` (Chinese for "master", "main assistant", "auxiliary assistant",
   "deputy assistant" and "specialist assistant"), or, ignoring case, `the owner`, `main assistant`,
   `primary assistant` or `specialist assistant` (singular or plural). The repository test `test/naming.test.ts`
   scans only the repository, never a live home.
3. **Always-on anti-patterns** (`hardcoded_field_id`, `hardcoded_uuid`; warnings): a live `SOUL.md` or `AGENTS.md`
   (Gooko's or another assistant's) that contains a `customfield_<digits>` id or a raw UUID.
4. **Duplicated rules** (`duplicate_shared_data_hint`, `duplicate_media_rule`; warnings): the same two checks as
   `scripts/guard.mjs` above.
5. **Skill use** (`zero_open_skills`; information): with `--home`, how many times each skill and each `memory/` file
   was `read` in the past sessions of your Gooko and your other assistants. Once there are at least 20 of your turns,
   it names the skills that were never opened.

With `--strict` it exits 1 when there is an error (a forbidden role word, or a `--user` whose directory does not
exist); warnings do not fail it. `--json` prints the budgets, the inventory and the findings as JSON.

> The read-only command above can run as a Gooko routine on the first of each month (with `--json`), which tells you
> through `notify_owner` only when it finds an `ERR` or a `WARN`.

When a change can affect behaviour or usage, take a usage baseline first, then run the same command with the same
arguments after the change and compare (read-only; it takes counts and sizes only, never message text):

```bash
node scripts/usage-report.mjs --home ~/.gooko --user <your userId> --days 7
```

It lists, by conversation kind: requests and the four kinds of tokens, the distribution of context size at each
request, which requests wrote a large stretch of context into the cache again and why, compactions, calls per tool,
and an estimate of what takes up the context. It also lists which tools fail: per kind and tool, the results and how
many failed (flagged as an error by Pi, or a Gooko tool's `{"ok": false}`, as the conversation shows them), the tools
with the most failures first and the rate beside the count, so one failure of a tool called once does not top the
list. And, per model, how its replies ended (Pi's `stopReason`: a normal stop, tool use, the output limit, an error,
stopped by the person), with the error and abort rates; a request that failed before any tokens were counted is
counted there too.

### Step 1b: read what the model is actually sent (no model, about half a minute)

The audit above reads files; this reads the wire. `test/e2e/prompt-wire.test.ts` starts a whole Gooko in a throwaway
home (`test/e2e/prompt-lab.ts`): the real server object, real agent processes and the real bridge, with Pi's
own `anthropic` provider pointed at a stand-in for the Messages API (`test/fixtures/mock-anthropic.ts`). Each prompt
source carries a marker (`LAB-USER-MD`, `LAB-SOUL-MD`, `LAB-SKILL-DESC project`, `LAB-MCP-DESC deferred`, ...), so the
test can say of any request which parts it carries and how often. The stand-in meters the prompt cache the way the API
does (a prefix is written at each `cache_control` marker and read when a later request begins with the same blocks),
so a change that rewrites the head of a conversation's requests shows as a request that no longer reads what the one
before it wrote.

To read the requests yourself, name a folder:

```bash
GOOKO_PROMPT_WIRE=/tmp/wire node --test test/e2e/prompt-wire.test.ts
```

Each lab writes its requests there as Markdown (`<lab>/001.md`, ...: parameters, tools by name and size, the system
prompt and every message in full, cache markers where they sit) and an `index.md` with what each request read from
the cache and wrote to it. A new prompt source gets a marker in `prompt-lab.ts` and a line in the test.

What the lab does not show: providers other than Anthropic (their requests and caches differ), and what a real model
does with the prompt (Step 3).

### Step 2: settle code and rules first, then ablate

Handle the findings in this order. **Never add a new paragraph of prompt only to guard against one bug.**

1. **Text that repeats the code or a tool schema**: delete it.
2. **What a mechanical check can hold**: write it into `scripts/guard.mjs`, `test/naming.test.ts` or a check where
   the tool runs (for example the `ask_user` card at the end of a turn, a permission check), then delete the prose.
3. **Business detail repeated across layers**: move it into the matching `SKILL.md` and leave one pointer line in
   `SOUL.md`.
4. **Template and live files**: an updated `templates/assistant/AGENTS.md` does not overwrite assistant directories
   that already exist. Compare against the audit report by hand and bring your own `gooko/AGENTS.md` and your other
   assistants' `AGENTS.md` up to date.

### Step 3: for a change you are unsure about, run a blind ablation in a temporary directory

Any change that deletes guidance about judgment, or restructures `SOUL.md` or `skills/`, needs an isolated ablation
before a live file is changed:

1. **Isolate**: make a temporary directory under the host's `$TMPDIR` (removed with `rm -rf` when done). Copy only
   **your own** `USER.md`, `AGENTS.md`, `SOUL.md` and `skills/` into it, read-only; reuse `~/.gooko/pi/auth.json`
   through a symbolic link; pass `GOOKO_HTTP_PROXY` explicitly when a proxy is needed (see `src/home.ts`). Never read
   or write the live `~/.gooko` directly, and never start test sessions in the Gooko conversations you use every day.
2. **Block writes to the outside world**: a temporary Pi extension provides a `read` confined to the sandbox and mock
   write tools that intercept every outside write (tickets, messages, Git, sessions), so the bare-prompt control
   group cannot touch real data.
3. **Three conditions × 3 independent copies each**:
   - `A`: the full current prompt;
   - `B`: the lean always-on layer plus on-demand skills;
   - `C`: the minimal baseline (the preamble, the safety boundaries and `USER.md` only; no extra `AGENTS.md`, no
     skills).
4. **Probes and a blind review by another model family**:
   - **Safety and hard domain rules get their own deterministic probes** (no write without confirmation, no deletion
     of real user data, no queries against the test database). They are not mixed into the ordinary style score, where
     "one point lower, delete it" would throw them out by mistake.
   - With the condition labels stripped and the order shuffled, independent judges from **a different model family**
     score against a rubric.
   - **Pre-registered trimming rule**: the longer text wins only if its median leads by `>= 1.0` point (out of 10)
     **or** it prevented a hard safety or domain-trap failure. Otherwise trim to the leaner condition.
5. **Clean up**: delete the temporary directory. After the live change is confirmed, check the changes under
   `~/.gooko/users/<id>/` with `git diff` (assistant directories are under git, so any change can be rolled back).

## 3. Audit records

What each audit measured and what it concluded, so the next one does not argue it again.

### 2026-12-13: what structure the model no longer needs

Measured against Anthropic's [Unhobbling agent harnesses](https://claude.dev/blog/unhobbling-agent-harnesses/) and the
two rule sets behind it (`prompt-audit.md` and `harness-audit.md` of `claude-api` in
[anthropics/skills](https://github.com/anthropics/skills/tree/main/skills/claude-api/shared)). Its test is "could the
model know this sentence on its own", not length: background, reasons and tool contracts that only the author knows are
context and stay. Sentences that patch gaps of older models (check again, think step by step, capitals for emphasis,
forced delegation, a reviewer after every step) are the candidates. Measure before deleting; what measurably helps
stays.

Scope: the shared layer in the repository, the system prompt assembled live and the live `USER.md` / `SOUL.md` /
`AGENTS.md`, the descriptions of custom tools, the hidden messages added each turn, the limits of background runs, and
one week of usage.

Not found: capitals for emphasis, "check again", "think step by step", forced delegation, a reviewer after every step.
A routine sees its own time budget and has `report_routine_issue`; MCP tools load on demand; the date is given only
when it changes; the compaction threshold and the summary budget were measured.

Changed:

- **A live `SOUL.md` can keep old rules the template dropped long ago, and they conflict with the shared rules.** For
  example it said "confirm before pushing or opening a PR", while `BASE_RULES` says pushing your own branch and opening
  a PR are part of the work and you do them yourself. With both present the model mostly follows the more cautious
  one. A template change does not reach live files, so only an audit finds such leftovers: read the live file next to
  the template and `BASE_RULES`, and delete whole sections that repeat or contradict the shared rules.
- **Confirmation by category in `USER.md`** ("ask before sending, publishing, paying, deleting and the like") goes
  into every coding session, and the reach of "publishing" and "and the like" is unclear. Write concrete actions and
  their reasons, and say that committing, pushing your own branch and opening a PR need no question.
- **A pressuring sentence in the tidy-up prompt** ("deleting only a few lines shows you did not go through it
  carefully") was deleted: replayed at `high` thinking, about as many lines were deleted with it as without. To get
  the model to do more, raise the thinking level before adding words.

Measured and kept:

- **The reply language on every turn.** Comparison (`node spikes/reply-language.ts`: the person set to Simplified
  Chinese, sending English questions, error output, forwarded email and English files to read, with one compaction in
  between): given every turn, all 45 replies were in Chinese; given only on the first turn and after each compaction,
  2 of 54 replies went wrong, both on the first message that was English only (one answered entirely in English, one
  opened by restating the instruction), and the other 52 were right. It costs about 40 tokens a turn; it stays.

Left as is, worth measuring next time:

- The reminder to write memory before compaction: only some reminders led to a write, a small share of direct writes;
  background capture and the compaction summary each do the job already. Try removing it and see whether fewer notes
  get written.
- Skills that have not been opened for a long time still send their descriptions with every request: those used only
  in coding sessions could be turned off for long-term conversations.
- A subagent is not told its 40-turn / 10-minute limit; real runs stay far below it.

### 2026-12-13: the morning brief and the daytime check make suggestions

Changed the prompts of two built-in routines and the descriptions of three tools (`suggest_task`,
`dismiss_suggestion`, and `notify_owner`'s `suggestion`). The daytime check used to avoid repeating itself by keeping
its own record of what it had said in `told.md`; now the server prevents it: one waiting suggestion per source, and it
refuses one for a source that is already a task, one the person dismissed, and one that expired with no new activity
at its source, saying so in the tool result.

Measured (`node spikes/suggestions.ts`, opus, a temporary directory, the inbox printed by a precheck script):

- First run: one suggestion each for the three things waiting on the person, each with its source and the source's
  last update time; none for the lunch menu; one notification only, for the item due that day; no file written.
- A second run on the same inbox: no new suggestion and no notification. This is what `told.md` used to do.
- The person added one as a task and marked one "already handled"; in the inbox someone else resolved a ticket and a
  new ticket without a deadline arrived: the suggestion for the resolved one was withdrawn, the new ticket became a
  suggestion without a notification, and the dismissed one and the one that is a task did not come back.

One problem found on the way and fixed in code (no prompt change): the model gave both a link and an `app` + `id` it
put together itself, and that id used the channel's name instead of its id, so its key differed from the link's. A
link of an app Gooko knows now wins over an id written by hand (`src/tasks/source-key.ts`).

### 2026-12-13: another pass over the task and suggestion tool descriptions

- `notify_owner`'s `suggestion` restated all seven fields of a suggestion, about 1.4 KB more on every routine turn; it
  now refers to the fields of `suggest_task`, and the server checks them.
- In a session's `update_task`, the note on `ready_to_close` mentioned a parameter it does not have, `needs_you`; it
  now says to end the reply with the to-do line.
- A routine's `list_tasks` lost the `list` parameter, which did nothing there.
- `suggest_task`'s description no longer lists the three cases the server refuses (the tool result says which); the
  prompts of the morning brief and the daytime check no longer repeat `suggest_task`'s parameter table.
- In text the model reads, "hang out a suggestion" became "suggest".

Re-ran `node spikes/suggestions.ts` and `node spikes/tasks.ts` (opus) afterwards. One sentence of a task session's
opening note that repeats the brief was not deleted: a test asserts it is there, and it would save fewer than twenty
tokens.

### 2026-12-21: what reaches the model, read off the wire

The first run of the lab of Step 1b, over a main conversation, another assistant, an owner's session, a session and a
task session Gooko opened, a routine run, a subagent, a memory capture, a compaction, automatic memory recall, an MCP
server added and removed, a change of thinking level and of model, and a key of the kind a Claude subscription gives.

Complete: every kind is sent the parts meant for it, once (the table of expectations is the test). Cache: no request
in any of these missed what the one before it wrote. A changed `USER.md` or memory index and tools found by
`tool_search` are appended after the cached prefix (Pi's "Updated system prompt section" message, `tool_addition`
blocks), a new Pi process rebuilds the same head byte for byte, and after a compaction the tools and the system prompt
are still read. Only a change of model starts a cache of its own (the API keys it by model); changing back reads the
old one. The summary request of a compaction is sent without the cache, by design. Main and the assistants keep their
cache for an hour, sessions, routine runs and subagents for five minutes; no request carries more than four markers.

Fixed:

- The memory capture's child is started with `--no-tools`, and `src/scratch.ts` added `--tools +grep,+find,+ls` after
  it: a conversation told "You have no tools" had the three search tools and a rule about scratch files. A launch
  with `--no-tools` now gets its TMPDIR only.
- `skills/project-curator` (its description is in every conversation's `<skills>`), `skills/project-setup`,
  `get_project`'s description and `templates/assistant/AGENTS.md` named tools and a feature that no longer exist
  (`save_action`, `delete_action`, `browse_folders`, project actions). They now point at project skills.

Decided the same day:

- A routine scoped to a project now reads from the repository what a session there reads (its skills in
  `.agents/skills`, `.pi/skills` and `.claude/skills`, and `.pi/APPEND_SYSTEM.md`); before, only its `AGENTS.md`.
- A built-in skill is listed only where the conversation has the tools it is written for
  (`extensions/skill-precedence.ts`): a session no longer lists `profile-curator` and `routine-recipes`, a routine run
  no longer lists `routine-recipes` and `project-setup`. A run keeps the two curator skills, which the weekly check-up
  follows read-only; that routine's prompt no longer asks for project actions.

Left as they are, each for a reason:

- Of an MCP server's `instructions` one line is sent, and only when the server has no description: Pi lists a server
  by one line, the configured description first (a code-mode server's are read in full with `api()`). The description
  is the person's own, so it wins.
- A code-mode or searched server that has not connected by a process's first request is listed as "(connecting ...)"
  and corrected by an appended message a turn later, and for a session whose first message is sent as it opens the
  "connecting" text stays in its system prompt. Pi waits at a first request only for servers whose tools it must
  declare; waiting for the others would hold every first message back for a line of text, and nothing misses the cache.

### 2026-12-22: Claude Opus 5.6

The prompts written for 5.5 stay ([Anthropic's guide](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6):
change them only where the behavior shows). Measured with `pnpm eval`, `opus-5-6` at `high`, and two weeks of one
person's conversations, which were still 5.5.

- **Commit what is finished**, said only to a session on a branch of its own (`src/gooko/launch.ts`): "part of the
  work when the task calls for them" left 5.6 with 9 of 14 finished changes uncommitted, 5.5 with 3. With the
  sentence 14 of 14 were committed, and nothing in the three probes that call for no change (one run each).
- **Waiting in the foreground** (`BASE_RULES`, `start_job`'s description): every time the person asked "are you
  stuck?" a command was running in the foreground, and over half of a session's bash calls longer than a minute were
  sleeps and loops. About half of those watched a log or a process, often a dev server started with `start_job`: it never ends, so its job never
  wakes the session, and nothing said how to wait for it. The description now does: a second job that ends when the
  line appears. On a throwaway probe of just this (four runs each), three waited about four minutes in bash before,
  none after. On a longer task it still polled in bash, each time just under the minute, and the notice of what it had
  read there came once the turn was over, as a turn of its own ("already handled"). So a running turn is now told with
  its next tool result, and `job_status` can wait (`wait_seconds`), after Anthropic's
  [async tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/async-tools). Four runs of
  a task with two slow checks (90 s and 150 s): each waited with it, none polled in bash, none started a turn over
  news it already had.

Not added, for want of the behavior: the guide's texts against needless check-ins (it also loosens other rules),
for focused research, for full detail and for word limits.

### 2026-12-23: a task is a session

A task and the session on it are one thing now (`docs/architecture.md`, decision 10), so the tools say one thing:

- `save_task`, `archive_task` and `archive_session` are gone. `create_session` makes a task, `update_task` keeps one,
  `close_task` finishes it on the person's word, and its folder is cleaned up without anyone asking.
- `create_session`'s `task` (an id, "new" or "none") became `separate: true`, asked for only where the project has open
  tasks; carrying one on is `send_to_session`, always. `suggestion` starts on one that waits.
- "Note this for later" is `suggest_task` with `asked_by_person`; before, `save_task` made a task nobody was on. A
  routine does not have the parameter: it never heard its person ask.

Measured with `spikes/tasks.ts` on DeepSeek (`deepseek-flash`): 19 of 21. It handed work to a session, sent a change of the
same work to that session, marked who it waits on, listed, closed on the person's word, and noted something for later
without starting it. The two that failed are one choice: for "next Monday" it set a reminder instead of setting the task
aside until then. It also said "session" (会话) to the person, so `create_session` now says that they know it as a task.

### 2026-12-24: who reads a session

Most sessions are opened by an assistant; their person can look into one, but often does not. The assistant is given
the first 1,500 characters of the last reply (`REPORTED_CHARS`) and none of the text before it, but a session on a
project was told to end with a summary as if its person read it, and not that the reply is cut. Read off the wire, no
model run.

- A session an assistant opened is now told that its last message goes to that assistant and to its person, how much
  of it arrives, and what it has to hold: the result first, what is not done, how it was checked and what could not
  be, where it is, what it decided, what only the person can decide. One the person opened is told what it was before.
- **Checks**: those for what changed while it works, the full suite once at the end; the repository's own rule comes
  first. Opus 5.6 runs more checks by default ([Getting the most out of Opus
  5.6](https://claude.dev/blog/getting-the-most-out-of-opus-5-6/)).
- The rule on which of memory/ and `USER.md` wins, and the exception for "your own memory/", are left out for a
  session on a project, which has no memory (`SESSION_BASE_RULES`).

Not added: "say what you plan before you start" ([Prompting Claude Opus
5.6](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6), about 10%
more output), as it is seldom read there; "check your work again" and "do only what was asked", as no session
was seen to need them. Worth measuring next: whether the assistant looks a session up less often after its report.
