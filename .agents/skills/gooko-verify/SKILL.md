---
name: gooko-verify
description: Run Gooko's deterministic verification suite, write adversarial property/model tests, and escalate cleanly after repeated failures. Use before finishing any non-trivial change or when reviewing risky stateful/protocol code.
---

# Gooko Verification

Verify finished work at the end with deterministic tools rather than step-by-step micro-checking. Never weaken or delete existing tests to make a check pass (`scripts/guard-tests.mjs` blocks test tampering).

## 1. Standard end-of-task verification

Run from the repository root:

```bash
pnpm verify:changed  # pnpm verify, plus what the changed paths call for; --list only says what would run
```

It compares with `origin/main` (the branch's commits, the working tree, untracked files; `--base <ref>` for another base) and takes which paths call for which check from the table in `scripts/verify-changed.mjs`, the one CI's path filter reads. What it runs, each also a command of its own:

```bash
pnpm verify          # types (server + desktop), biome, guard.mjs, i18n, knip, prompt-audit, unit + PBT tests
node scripts/guard-tests.mjs  # anti-tampering diff check on test files
pnpm test:e2e        # zero-quota real Pi E2E: protocol, tool loop, subagent, compaction, queue
pnpm test:tear       # Tear MBT stateful models (test/models/); needs Bun 1.4.5, CI's: 1.3 has no node:sqlite
pnpm test:scroll     # the real desktop conversation in a hidden Electron window
pnpm verify:ios      # swift-format, then the iOS unit tests on a simulator of their own
```

A check it lists as not verified on this machine did not run: say so in your summary instead of calling the change verified.

## 2. Adversarial & independent verification

For high-risk changes (protocol sync, push routing, message queue, access control, migrations):

- Prefer a separate verification pass (fresh context reading only the spec and diff) to write property tests (`@anomaly/tear/pbt/node` or Swift `TearPBT`) or extend a Tear model (`test/models/*.tear.ts`).
- Prove every new guard or model check catches a planted bug (`tear test <file> --plant-bug` or temporarily breaking the target check, confirming failure + minimal counterexample, then reverting).
- Never use real model APIs, `~/.gooko`, real Keychain, `launchd`, or real APNs in automated tests; use temp `GOOKO_HOME`, `memoryKeyStore()`, and `test/fixtures/scripted-provider-ext.ts`.

## 3. Reading failures and three-strike escalation

- **Property failures** print `PBT_REPLAY=tpbt2_...` (or `tpbt1_...`): replay that single failing case before changing code, and pin the minimal input with `.example([...])` once fixed.
- **Model failures** print `tear test <file> --replay tpbt1_...`: rerun with `--twice` to confirm determinism before fixing.
- **Three-strike rule**: if 3 consecutive automated fix attempts still fail the same check, stop iterating and report the minimal counterexample, replay command, and hypothesis to the maintainer instead of weakening assertions or adding mocks.
