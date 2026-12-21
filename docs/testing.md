# Testing Gooko

## Verification layers (zero API quota, runs locally and in CI)

| Command | Layer | What it checks |
|---|---|---|
| `pnpm verify:changed` | What a change calls for | Runs `pnpm verify` and the rows below that the changed paths call for, from the table in `scripts/verify-changed.mjs` (CI's path filter reads the same table). It compares with `origin/main`: the branch's commits, the working tree and untracked files (`--base <ref>` for another base, `--list` to only say what would run). Every check that applies runs, also after one failed. A check the machine cannot run (the iOS tests off a Mac, the Tear models without Bun) is listed as not verified and does not fail the run. |
| `pnpm verify` | Static + Unit + PBT | `tsc` (server + desktop), Biome, `scripts/guard.mjs`, `scripts/i18n.mjs check`, `pnpm knip`, `scripts/prompt-audit.mjs --strict`, and all `test/*.test.ts` (including Tear property tests for push crypto, media SHA/Markdown scanning, i18n, and desktop state reducers). Each test has 60 s (`--test-timeout`; the slowest take about 5), and a file ends when its tests have (`--test-force-exit`, so a timer or socket left open cannot keep it alive): a test that hangs fails by name instead of stalling the run, whose output would stop at the file before it. |
| `pnpm test:e2e` | Real Pi E2E | Runs real `pi --mode rpc` + real WSS + real SQLite against the zero-quota scripted provider (`test/fixtures/scripted-provider-ext.ts`): `test/e2e/protocol.test.ts` (multi-client sync, idempotency, reconnect, abort, `kill -9` recovery, pairing), `test/e2e/tool-execution.test.ts` (real tool loop), `test/e2e/subagent.test.ts` (the `subagent` tool's child runs, parallel calls, a general subagent's own bash, an explore subagent refused a write), `test/e2e/compaction.test.ts` (an extension-requested compaction and a message sent meanwhile) and `test/e2e/queue.test.ts` (steer and follow-ups behind a running turn, edits through Pi's `clear_queue`). `test/e2e/prompt-wire.test.ts` runs a whole Gooko whose model is a stand-in for Anthropic's API (`test/e2e/prompt-lab.ts`, `test/fixtures/mock-anthropic.ts`) and reads every request off the wire: each kind of conversation (main, another assistant, a session, a session Gooko opened, a routine run, a memory capture) is sent every part it should have once (profile, soul, memory index, skills, project instructions, the repository's `AGENTS.md`, MCP servers by the way they load), and a turn, a tool call, a tool search, a new Pi process, a changed profile, an added MCP server and a compaction all leave the next request reading the prompt cache. |
| `pnpm test:scroll` | Scroll lab | The real desktop `Conversation` in a hidden Electron window (`apps/desktop/src/scrollLab`): a made-up history, turns replayed the way the host streams them, and real wheel gestures over CDP. Each scenario checks what the reader sees: following the bottom (within 2px), or the row they read not moving (under 1px) through streaming, steps closing and the turn folding, opening a past turn's steps, sending while reading, the jump-to-bottom button, leaving and coming back, resizing, older pages arriving (also at scrollTop 0), a long conversation reopened. About 1.5 minutes. |
| `pnpm test:tear` | Tear MBT | Deterministic state-machine exploration (every `test/models/*.tear.ts`: protocol sync, history paging, push routing, the message queue, the wake gate, attention, the background pump, conversation runs) with concurrency, virtual time, fault injection, automatic shrinking, and `tpbt1_` replay tokens. Needs Bun 1.4.5 (CI's) on `PATH`: 1.3 has no `node:sqlite`. |
| `pnpm test:macos` | macOS-only tests | Focused subset of `test/*.test.ts` requiring macOS host tools (`sips`, `plutil`, `xcrun clang`, `launchd.sh`, `ffmpeg`, Electron ASAR). |
| `pnpm guard:tests` | Anti-tampering guard | Blocks deleted tests, net decreases in test counts, and non-platform `.skip`/`.only`/`.todo` markers; warns on decreased assertions or new manual mocks. CI runs this from the PR base commit. |
| `pnpm verify:ios` | iOS Unit + TearPBT | `pnpm ios:lint` (swift-format, `apps/ios/.swift-format`, `--strict`), then `xcodegen generate` + `xcodebuild test` (`scripts/ios-test.sh`) on a simulator of its own, "Gooko Tests" (an `iPhone 17 Pro`, created on first run and shut down after; the unsigned test build never replaces the signed app `pnpm ios:sim` installs, so its Keychain pairing stays; extra arguments such as `-only-testing:GookoTests/ChatScrollLabTests` go to `xcodebuild`), including `ConversationReducerPropertyTests` via Swift `TearPBT` and the iOS scroll lab (`GookoTests/ChatScrollLabTests.swift`: the real `ChatHistoryController` in a window on a clock the test steps a frame at a time, turns replayed as the host streams them, every commit and frame checked for following the bottom and the row read holding (both within one physical pixel), text drawn and rows not overlapping, through sending, reading earlier, steps closing, the keyboard, a queued message, stopping, rotation and window resizes, older pages, a cached open and a fresh snapshot, pictures and text size changing, compaction, and a 140-paragraph answer streamed and read twice with the bitmap memory it holds measured; about 10 seconds; `TEST_RUNNER_GOOKO_LAB_SHOTS=<dir>` saves screenshots). `pnpm ios:format` rewrites the Swift to match; the pre-commit hook does it for staged Swift files. |
| `pnpm test:mutation` | Stryker baseline | Mutation testing over the 5 highest-risk modules (`stryker.config.mjs`) with `PBT_FAILURE_DIR=none`. Run weekly by Nightly or on demand (not a PR gate). |

A Gooko session's `TMPDIR` has a `:` in it, which splits a `PATH` entry: tests put throwaway folders under `/tmp` then (`tmpRoot` in `test/helpers.ts`), and `scripts/launchd.sh` refuses to change the real service under a `HOME` that is not the account's own.

## CI layout

- Every job sets up through `.github/actions/setup`: pnpm from `packageManager`, Node from `mise.toml` (the version development runs and the desktop app ships, not the newest one `engines.node` allows), then Bun and zsh when the job asks.
- **`.github/workflows/ci.yml`**:
  - `Plan` (`ubuntu-slim`): asks `scripts/verify-changed.mjs --github-output` which macOS jobs the changed paths call for. A pull request is compared with its base, a push to `main` with the commit `main` was on before; a manual run runs everything.
  - `Static checks`, `Unit tests (1/2, 2/2)` and `E2E and model tests` (`ubuntu-latest`): every push to `main` and every PR — `pnpm check`, `pnpm licenses:check`, the base commit's `scripts/guard-tests.mjs`, `gitleaks` over the new commits, and actionlint and zizmor over `.github`; the unit tests; `pnpm test:e2e` and `pnpm test:tear`.
  - `macOS tests and desktop app` (`macos-26`) and `iOS tests` (`xcode-27`): only when the plan turns them on. The iOS job runs `scripts/ios-test.sh` one test at a time with Xcode's compilation cache (per Xcode build, saved from `main` only) and uploads the `.xcresult` when a test fails.
  - `CI result`: the single required status check (and what a release tag needs: its commit's, or that of the pull request it was merged from with the same tree, `docs/releases/README.md`). It passes when every job passed, `macOS tests and desktop app` and `iOS tests` may be left out by the plan, and a cancelled run fails it.
- **`.github/workflows/nightly.yml`** (`ubuntu-latest`), each part a job of its own: every night `main` is at a commit no nightly run has verified yet, the unit tests at `PBT_PROFILE=nightly` (1,000 cases/property), the real-Pi e2e tests, 2,000-run Tear models and a secret scan of the whole history; on Sundays the Stryker mutation baseline (about an hour). A scheduled failure opens an issue, or comments on the open one.
- **`.github/dependabot.yml`**: one grouped pull request a month for the SHA-pinned actions, releases a week old at least. The pinned binaries the workflows download (gitleaks, actionlint, zizmor, XcodeGen) are bumped by hand, with their checksums.

## Live spikes (host Mac only, manual before release)

The spikes run real Pi children against Gooko's own Pi login; **never run them in CI or on a throwaway verification branch on a production Mac** without cleaning up what they create.

| Spike (`pnpm spike:…`) | What it checks | Side effects |
|---|---|---|
| `protocol` (`spikes/protocol.ts`) | Live-model check of the client protocol (CI equivalent: `test/e2e/protocol.test.ts`) | temp store and port; session folders `~/.gooko/sessions/p0-4-*` |
| `remote` (`spikes/remote.ts`, run on another Mac with `GOOKO_SPIKE_SSH` and `GOOKO_SPIKE_EXTRA_URL`) | Pairing over pinned TLS, every address of the host, rate limit, revocation | **the live server**: pairs a "remote spike" device and revokes it; leaves its address rate-limited for 10 minutes |
| `host` (`spikes/host.ts`) | Idle reclaim, process cap, running-session cap, never two children per conversation | temp store; `~/.gooko/sessions/p1-*` |
| `gooko` (`spikes/gooko.ts`) | Main conversation and sessions: worktree + setup, wake-up, notes, memory, archive safety, trash ledger, projects | temp Gooko home in `$TMPDIR` |
| `mcp` (`spikes/mcp-live.ts`) | MCP changes reach a running conversation | temp Gooko home in `$TMPDIR`, removed unless `--keep` |
| `devices` (`spikes/devices.ts`) | A session drives a page with agent-browser and the iOS simulator with agent-device and saves evidence | temp home; boots and shuts down "Gooko iPhone" |
| `cua-policy` (`spikes/cua-policy.ts`) | Gooko's cua-driver policy on the installed driver (no model) | throwaway daemon on its own socket in `$TMPDIR` |
| `update` (`spikes/update.ts`) | Self-update on a throwaway install cloned from HEAD (no model) | temp folder in `$TMPDIR` |

## Desktop app

- `pnpm --filter @gooko/desktop check` (types) and `npx vite build`.
- `pnpm desktop:shots`: five pages in light/dark × zh-CN/en through agent-browser over CDP, into `/tmp/gooko-shots`.
- Packaged app: `pnpm --filter @gooko/desktop package` + `node apps/desktop/scripts/app-smoke.mjs`.

## Sessions testing their own work

Every conversation has `agent-device` and `agent-browser` on PATH when they are installed on the host, the `device-testing` skill (`skills/`), agent-browser's own skills, and `$GOOKO_EVIDENCE_DIR` for screenshots. For repository development, see `.agents/skills/gooko-verify/SKILL.md`.
