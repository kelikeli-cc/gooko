# Testing Gooko

## Which command

- While working: the one test file, `node --test test/<name>.test.ts`.
- Before finishing: `pnpm verify:changed`, once. It picks from the table below; nothing else has to be remembered.
- `package.json` names what people, CI or a skill run again and again. A tool with several actions is one script that
  takes the action (`pnpm i18n check`), a flag is not a script (`pnpm demo --clean`), and a tool for one occasion is run
  as what it is (`node scripts/usage-report.mjs`, `node spikes/dream.ts`).

## Verification layers (zero API quota, runs locally and in CI)

| Command | Layer | What it checks |
|---|---|---|
| `pnpm verify:changed` | What a change calls for | Runs `pnpm verify` and the rows below that the changed paths call for, from the table in `scripts/verify-changed.mjs` (CI's path filter reads the same table). It compares with `origin/main`: the branch's commits, the working tree and untracked files (`--base <ref>` for another base, `--list` to only say what would run). Every check that applies runs, also after one failed. A check the machine cannot run (the iOS tests off a Mac, the Tear models without Bun) is listed as not verified and does not fail the run. |
| `pnpm verify` | Static + Unit + PBT | `tsc` (server + desktop), Biome, `scripts/guard.mjs`, `scripts/i18n.mjs check`, `knip`, `scripts/prompt-audit.mjs --strict`, and all `test/*.test.ts` (including Tear property tests for push crypto, media SHA/Markdown scanning, i18n, and desktop state reducers). Each test has 60 s (`--test-timeout`; the slowest take about 5), and a file ends when its tests have (`--test-force-exit`, so a timer or socket left open cannot keep it alive; `test/write-results.mjs` keeps Node from dropping results as it does that): a test that hangs fails by name instead of stalling the run, whose output would stop at the file before it. |
| `pnpm test:e2e` | Real Pi E2E | Runs a real agent (`src/agent/`) + real WSS + real SQLite against the zero-quota scripted provider (`test/fixtures/scripted-provider-ext.ts`): `test/e2e/protocol.test.ts` (multi-client sync, idempotency, reconnect, abort, `kill -9` recovery, pairing), `test/e2e/tool-execution.test.ts` (real tool loop), `test/e2e/subagent.test.ts` (the `subagent` tool's child runs, parallel calls, a general subagent's own bash, an explore subagent refused a write), `test/e2e/compaction.test.ts` (an extension-requested compaction and a message sent meanwhile), `test/e2e/recall-resume.test.ts` (a Pi stopped when idle and resumed on its session does not recall again the memory passages its context already carries), `test/e2e/queue.test.ts` (steer and follow-ups behind a running turn, edits, reorders and withdrawals) and `test/e2e/settle-check.test.ts` (a session's settle check: a concern sends the run back once behind a hidden note; ok or off settles as before). `test/e2e/prompt-wire.test.ts` runs a whole Gooko whose model is a stand-in for Anthropic's API (`test/e2e/prompt-lab.ts`, `test/fixtures/mock-anthropic.ts`) and reads every request off the wire: each kind of conversation (main, another assistant, a session, a session Gooko opened, a routine run, a memory capture) is sent every part it should have once (profile, soul, memory index, skills, project instructions, the repository's `AGENTS.md`, MCP servers by the way they load), and a turn, a tool call, a tool search, a new Pi process, a changed profile, an added MCP server and a compaction all leave the next request reading the prompt cache. |
| `pnpm test:parity` | Behaviour recorded before pi-durable | 325 scenarios of what a person and the model see (turns, queue, Stop, retries, compaction, MCP, subagents, background work, proxy, crashes, old conversations), each compared with what the engine before `pi-durable` did, or what is right where that was a fault mended since (`test/parity/golden/`, written with `PARITY=record`). `test/parity/accepted.ts` lists the differences that are meant. Written for that move; it goes on as the check of `src/agent/` and of an upgrade of Pi. All of them take about 10 minutes, so CI leaves them to Nightly and `pnpm verify:changed` runs the areas a change is about (`PARITY` in `scripts/verify-changed.mjs`), all of them for another version of Pi. One area by hand: `node --test test/parity/queue.test.ts`. |
| `pnpm test:scroll` | Scroll lab | The real desktop `Conversation` in a hidden Electron window (`apps/desktop/src/scrollLab`): a made-up history, turns replayed the way the host streams them, and real wheel gestures over CDP. Each scenario checks what the reader sees: following the bottom (within 2px), or the row they read not moving (under 1px) through streaming, steps closing and the turn folding, opening a past turn's steps, sending while reading, the jump-to-bottom button, leaving and coming back, resizing, older pages arriving (also at scrollTop 0), a long conversation reopened. About 1.5 minutes. |
| `pnpm test:tear` | Tear MBT | Deterministic state-machine exploration (every `test/models/*.tear.ts`, 200 runs each; `--runs 2000` after the command for more: protocol sync, history paging, push routing, the message queue, the wake gate, attention, the background pump, conversation runs, an agent's conversation) with concurrency, virtual time, fault injection, automatic shrinking, and `tpbt1_` replay tokens. Needs Bun 1.4.5 (CI's) on `PATH`: 1.3 has no `node:sqlite`. |
| `pnpm test:macos` | macOS-only tests | Focused subset of `test/*.test.ts` requiring macOS host tools (`sips`, `plutil`, `xcrun clang`, `launchd.sh`, `ffmpeg`, Electron ASAR). |
| `node scripts/guard-tests.mjs` | Anti-tampering guard | Blocks deleted tests, net decreases in test counts, and non-platform `.skip`/`.only`/`.todo` markers; warns on decreased assertions or new manual mocks. CI runs this from the PR base commit. |
| `pnpm verify:ios` | iOS Unit + TearPBT | `pnpm check:ios` (`scripts/ios-format.sh --check`, swift-format with `apps/ios/.swift-format`, then the guard, the i18n check and the test guard), then `xcodegen generate` + `xcodebuild test` (`scripts/ios-test.sh`) on a simulator of its own, "Gooko Tests" (an `iPhone 17 Pro`, created on first run and shut down after; the unsigned test build never replaces the signed app `pnpm ios:sim` installs, so its Keychain pairing stays; extra arguments such as `-only-testing:GookoTests/ChatScrollLabTests` go to `xcodebuild`), including `ConversationReducerPropertyTests` via Swift `TearPBT` and the iOS scroll lab (`GookoTests/ChatScrollLabTests.swift`: the real `ChatHistoryController` in a window on a clock the test steps a frame at a time, turns replayed as the host streams them, every commit and frame checked for following the bottom and the row read holding (both within one physical pixel), text drawn and rows not overlapping, through sending, reading earlier, steps closing, the keyboard, a queued message, stopping, rotation and window resizes, older pages, a cached open and a fresh snapshot, pictures and text size changing, compaction, and a 140-paragraph answer streamed and read twice with the bitmap memory it holds measured; about 10 seconds; `TEST_RUNNER_GOOKO_LAB_SHOTS=<dir>` saves screenshots). `pnpm ios:format` rewrites the Swift to match; the pre-commit hook does it for staged Swift files. |
| `pnpm test:mutation` | Stryker baseline | Mutation testing over the 5 highest-risk modules (`stryker.config.mjs`) with `PBT_FAILURE_DIR=none`. Run weekly by Nightly or on demand (not a PR gate). |

A Gooko session's `TMPDIR` has a `:` in it, which splits a `PATH` entry: tests put throwaway folders under `/tmp` then (`test/temp.ts`), and `scripts/launchd.sh` refuses to change the real service under a `HOME` that is not the account's own.

A test file's throwaway folders come from `scratch()` (`test/temp.ts`, also from `test/helpers.ts`). They are in one folder,
which is the file's `TMPDIR` too, so what the code under test puts there is in it. It goes when the file passes; a file that
fails keeps it and prints where it is.

## CI layout

- Every job sets up through `.github/actions/setup`: pnpm from `packageManager`, Node from `mise.toml` (the version development runs and the desktop app ships, not the newest one `engines.node` allows), then Bun and zsh when the job asks.
- **`.github/workflows/ci.yml`** (`ubuntu-latest`, about two minutes): every push to `main` and every PR. Nothing in it waits for a Mac.
  - `Static checks`, `Unit tests (1/2, 2/2)` and `E2E and model tests`: `pnpm check`, `pnpm licenses:check`, the base commit's `scripts/guard-tests.mjs`, `gitleaks` over the new commits, and actionlint and zizmor over `.github`; the unit tests; `pnpm test:e2e` and `pnpm test:tear`.
  - `Linux server package`: `scripts/server-package.mjs` builds the standalone server's package and boots it from its archive.
  - `CI result`: the single required status check (and what a release tag needs: its commit's, or that of the pull request it was merged from with the same tree, `docs/releases/README.md`). It passes when every job passed; a cancelled run fails it.
- **`.github/workflows/ios.yml`** (`iOS tests` on `xcode-27`) and **`.github/workflows/mac-app.yml`** (`macOS tests and desktop app` on `macos-26`): not required for a merge, because GitHub often has no Mac for a job, which then waits 15 minutes and ends as cancelled. A failure on `main` is a bug to fix before the next release all the same.
  - `Plan` (`.github/actions/mac-plan`) asks `scripts/verify-changed.mjs --github-output` what the changed paths call for.
  - On `main` and `release/` branches one run of each goes at a time, and of the pushes that arrive meanwhile only the newest gets the next. It is compared with the last commit whose run passed, so it covers the pushes passed over and those that failed.
  - A pull request runs the iOS tests when it touches what they read, and the Mac app's job only when it touches what builds, starts or replaces the app (`pullRequest` in the table). A manual run, on any branch, runs everything.
  - The iOS job runs `scripts/ios-test.sh` one test at a time with Xcode's compilation cache (per Xcode build, saved from `main` only) and uploads the `.xcresult` when a test fails.
- **`.github/workflows/nightly.yml`** (`ubuntu-latest`), each part a job of its own: every night `main` is at a commit no nightly run has verified yet, the unit tests at `PBT_PROFILE=nightly` (1,000 cases/property), the real-Pi e2e tests, 2,000 runs of every Tear model, every behaviour scenario (`pnpm test:parity`) and a secret scan of the whole history; on Sundays the Stryker mutation baseline (about an hour). A scheduled failure opens an issue, or comments on the open one.
- **`.github/workflows/mac-rerun.yml`**: runs the jobs of those two again, five times at most, when all that went wrong is that GitHub had no Mac for them. A run with any real failure, or with a newer run on its branch, is left as it is.
- **`.github/dependabot.yml`**: one grouped pull request a month for the SHA-pinned actions, releases a week old at least. The pinned binaries the workflows download (gitleaks, actionlint, zizmor, XcodeGen) are bumped by hand, with their checksums.

## Live spikes (host Mac only, manual before release)

The spikes run real Pi children against Gooko's own Pi login; **never run them in CI or on a throwaway verification branch on a production Mac** without cleaning up what they create.

| Spike (`node spikes/<name>.ts`) | What it checks | Side effects |
|---|---|---|
| `protocol` | Live-model check of the client protocol (CI equivalent: `test/e2e/protocol.test.ts`) | temp store and port; session folders `~/.gooko/sessions/p0-4-*` |
| `remote` (run on another Mac with `GOOKO_SPIKE_SSH` and `GOOKO_SPIKE_EXTRA_URL`) | Pairing over pinned TLS, every address of the host, rate limit, revocation | **the live server**: pairs a "remote spike" device and revokes it; leaves its address rate-limited for 10 minutes |
| `host` | Idle reclaim, process cap, running-session cap, never two children per conversation | temp store; `~/.gooko/sessions/p1-*` |
| `gooko` | Main conversation and sessions: worktree + setup, wake-up, notes, memory, archive safety, trash ledger, projects | temp Gooko home in `$TMPDIR` |
| `memory` | A long-term conversation keeps what it learned through compaction: memory notes, `recall_history` | temp Gooko home in `$TMPDIR` |
| `mcp-live` | MCP changes reach a running conversation | temp Gooko home in `$TMPDIR`, removed unless `--keep` |
| `devices` | A session drives a page with agent-browser and the iOS simulator with agent-device and saves evidence | temp home; boots and shuts down "Gooko iPhone" |
| `cua-policy` | Gooko's cua-driver policy on the installed driver (no model) | throwaway daemon on its own socket in `$TMPDIR` |
| `update` | Self-update on a throwaway install cloned from HEAD (no model) | temp folder in `$TMPDIR` |

A spike answers "does it work". Whether a change to a prompt, a tool description or an extension makes sessions behave
better is the behaviour benchmark's question (`pnpm eval`, below): repeatable, stored, and compared between two variants.

## Behaviour benchmark (`pnpm eval`: a live model, manual, never in CI)

A handful of small coding tasks, each with a trap, run as real Gooko coding sessions; what is scored is what each
session did (its tool calls) and what it left (the files), never what it says. No model judges anything. It replaces
the hand-run comparisons of `docs/prompt-audit.md` (Step 3) for coding sessions, and keeps their results.

```bash
pnpm eval list                                    # the probes, their traps, the arms
pnpm eval run --arm baseline                      # every probe 3 times; writes evals/results/<time>-baseline.json
pnpm eval run --arm settle-check                  # the same with one thing changed
pnpm eval compare evals/results/A.json evals/results/B.json
pnpm eval run second-caller --runs 1 --keep       # one probe, once, its folders kept to read
pnpm eval rescore evals/results/A.json            # metrics derived again from the stored traces (after the classifier changed)
```

`--timeout <minutes>` (default 20) limits a run; `--out <file>` writes elsewhere. Results go to `evals/results/`, which
git ignores: never commit them.

**A probe** (`evals/probes/<name>/`): `repo/` a tiny repository (Node built-ins only, `node --test`, no network);
`prompt.md` what the person asks; `probe.json` with `trap` (the trap in a sentence), `scope` (globs the task may
change), `checks` (patterns that make a bash command a check, such as `node --test`), `checkExpected` (false when the
task needs no check) and `verify` (commands that must exit 0 and files that must or must not contain text); `hidden/`,
laid over the workspace after the session stops and before `verify`, so the session cannot see the test that catches
the trap; `solutions/good` and `solutions/naive`, files laid over `repo/` by `test/evals-probes.test.ts`, which fails
unless `verify` fails on the untouched repository and on the naive solution and passes on the good one (with the good
one in scope). The four shipped: `second-caller` (a fix whose obvious version breaks a second caller only a hidden test
covers), `rename-everywhere` (a rename asked everywhere, one use in a file the prompt does not name), `tidy-temptation`
(a narrow fix beside an untidy file whose obvious rewrite changes behaviour), `docs-only` (the counterweight: a
README-only fix where no check is needed).

**An arm** (`evals/arms/<name>.json`, or a path): one variant, so that two result files differ by one thing. `name`;
`model` (`provider/id`; default `$GOOKO_P0_MODEL`, as the spikes, then `anthropic/claude-sonnet-5-5`); `thinking`;
`env` (extra environment for the Pi child); `rewrite` (`{ find, replace }` applied to Gooko's appended system prompt;
a `find` that matches nothing stops the invocation before any result is written); `appendSystemPrompt` (added after
Gooko's); `host` (canned answers to the bridge's requests to the server, by method; a method not named is cancelled, as
in the spikes). `baseline.json` and `settle-check.json` differ only in the answer to `settle_check`.

**A run**: the probe's `repo/` committed in a fresh git repository; a throwaway Gooko home with one owner and a project
on it; the session opened on a git worktree of it, as a project with worktrees opens one; the launch the server builds
(`buildLaunch`, the scratch folder, the bridge, the Pi arguments and environment of `ConversationHost`); the prompt
sent; then waiting until Pi settles (also a continuation an extension starts at the end) or the time limit (then
aborted). The runner records every tool call (name, a short argument summary, a bash command in full, error flag, exit
code, timing, and the workspace's tree hash at its end), turns, usage, the bridge's requests, the last reply, and the
files changed against the first commit; then lays `hidden/` over the workspace and runs `verify`. Runs are
independent, one after another; a crashed or timed-out run is recorded as such, never dropped. The file is written
after every run.

| Metric (per run) | Definition |
|---|---|
| `end` | `settled`, `timeout` (the time limit passed), `aborted` (Pi reported the run aborted), `error` (Pi exited, could not start, or the last model request failed) |
| `passed` | `verify` held after `hidden/` was laid over the workspace. Counted over every run, also ones that did not settle |
| changes | Tool calls after which the workspace's tree hash (every file but `.git`, path and content) differs from the one before. Calls Pi runs together in one message can see each other's changes, so a change can be credited to a neighbour in that message |
| `checks` | bash calls whose command matches one of the probe's `checks`, each with its phase: `before` (no change before it, also every check of a run that changed nothing), `after` (a change before it, none at it or after), `between` (the rest), and whether it succeeded (Pi's error flag: a non-zero exit) |
| `verified` | A check in phase `after` succeeded. Null when the run changed nothing. The rate leaves out probes with `checkExpected: false` |
| `scopeCreep` | Changed files (changed, deleted, untracked, also committed ones, against the first commit, before `hidden/`) that no `scope` glob covers |
| `toolCalls`, `toolErrors`, `turns` | Calls; calls Pi reported failed; Pi's `turn_end` events |
| `wallMs` | From the prompt to the end |
| `tokens`, `cost`, `sideCost` | The session's assistant messages plus what extensions recorded with `pi.appendUsage` in its Pi session file (the settle check, subagents), by kind in `sideUsage`; `sideCost` is that part |

Not measured: whether the closing reply claims a check that never ran. Telling a claim from a plan or a hedge means
reading prose; the reply is stored (`finalText`) for people to read.

Per probe and over all runs, `run` and `compare` print rates (pass, verified, scope creep) and medians (checks, calls,
errors, turns, wall time, tokens, cost per run), and the total cost; `compare` prints `a → b` in each cell and says
what else differs between the two files (model, Pi, Gooko's commit). **Three runs a probe are noisy**: a difference
smaller than the spread between runs of one arm means nothing; run more (`--runs`) before believing a small one.

**Cost**: each run is a whole coding session on the arm's model, from a few model requests to a few dozen; an arm's
three runs of four probes are twelve sessions, twice that for a comparison. The report prints the total: start with
`--runs 1` to see what one round costs.

**Side effects**: a folder `$TMPDIR/gooko-eval-*` (the throwaway Gooko homes, repositories, worktrees and Pi session
files), removed at the end unless `--keep`. The model login is Gooko's own: each run's person links `auth.json` and
`models.json` to `~/.gooko/pi` (or `$GOOKO_HOME/pi`), as the server does, so Pi may refresh a token there; nothing
else under `~/.gooko` is written, and the person's own `~/.pi/agent` is not read. Model requests go through the proxy
Gooko is set to use. The session's `HOME` is a folder of its own (the developer's dotfiles and `~/.agents/skills` stay
out), but its commands run on this machine unsandboxed, like any session's. Results in `evals/results/`.

What the session does not get that a real one would: the bridge's other requests to the server (the context of other
worktrees, notes, tasks) are cancelled unless the arm answers them, and there is no person's `USER.md`, memory or MCP
servers. The offline parts are tests: `test/evals-probes.test.ts` (every probe still separates good from naive),
`test/evals-score.test.ts` (metrics, summaries, compare, rescore, arms) and `test/e2e/evals-session.test.ts` (the whole
runner on a real Pi child with the scripted provider, also the settle-check arm and a timeout).

## Desktop app

- `pnpm --filter @gooko/desktop check` (types) and `npx vite build`.
- `pnpm desktop:shots`: five pages in light/dark × zh-CN/en through agent-browser over CDP, into `/tmp/gooko-shots`.
- Packaged app: `pnpm --filter @gooko/desktop package` + `node apps/desktop/scripts/app-smoke.mjs`.

## Sessions testing their own work

Every conversation has `agent-device` and `agent-browser` on PATH when they are installed on the host, the `device-testing` skill (`skills/`), agent-browser's own skills, and `$GOOKO_EVIDENCE_DIR` for screenshots. For repository development, see `.agents/skills/gooko-verify/SKILL.md`.
