# Gooko

An agent workstation on Pi: a server (`src/`), an Electron app (`apps/desktop`) and an iOS app (`apps/ios`).
If `AGENTS.local.md` exists next to this file, read it too: it holds the maintainer's own machines and deploy steps
and is not in git. Reviewing a change: `REVIEW.md`. Working without a Mac, as in a cloud container:
`.agents/skills/gooko-cloud/SKILL.md`, first.

> *Rules are good servants, but poor masters — question them boldly, change them with care.*

## Done means

- `pnpm verify:changed` passes. It runs `pnpm verify` and what the changed paths call for: the real-Pi E2E tests and
  the Tear models, the scroll lab, the iOS tests. The table is `scripts/verify-changed.mjs`, which CI's path filter
  reads too. A check this machine cannot run (the iOS tests off a Mac) it lists as not verified: repeat that list when
  you report the work. Reading failures: `.agents/skills/gooko-verify/SKILL.md`.
- A bug fix comes with a test or a Tear replay token that fails without the fix.
- Never delete a test, weaken its assertions or add `skip`/`only` to get green (`scripts/guard-tests.mjs`). A test that
  is wrong is changed in a commit saying why (`Test-Change-Approved: <reason>`).
- A new test names the failure it catches: something that would go wrong for a person or a caller. The suite only
  grows, so do not add one that reads source text, that pins wording nothing parses (a prompt sentence, a label, a
  default), or that holds again at another level what a test already holds.
- Test files and titles say what they test, never a plan's numbering (`-p5`, `P0-1`, `D16`): the plan is gone later.
- Commits and pull requests are in English; a commit is `type: description`, without a tool's attribution or a link to a
  session (`scripts/commit-msg.mjs`), whatever your tool adds by default.

## Guardrails

Before changing one of these, read its page: the invariants no compiler or lint rule checks.

| Changing | Page |
| --- | --- |
| `src/protocol.ts`, `src/entry-projection.ts`, a client's history cache or merge | `docs/guardrails/protocol-and-projection.md` |
| A request of the apps: `src/shared/methods.ts`, `src/shared/rpc-contracts.ts`, an error they are shown | `docs/api.md` |
| `src/files/`, the desktop file proxy or OS bridge, the iOS file cache | `docs/guardrails/files-and-security.md` |
| `src/conversation-runs.ts`, `src/agent/`, `src/attention/`, `src/background/`, `src/jobs/`, `src/gooko/wake-gate.ts` | `docs/guardrails/runs-and-attention.md` |
| `src/push/`, desktop presence, the iOS notification service extension | `docs/guardrails/push-and-presence.md` |
| `apps/desktop/src/views/Conversation.tsx`, the iOS chat list | `docs/guardrails/scroll-and-chat-list.md` |
| `apps/desktop/electron/`, `src/update/`, `scripts/launchd.sh` | `docs/guardrails/electron-and-updater.md` |

## Boundaries

- **Ask first:** changing a decision in `docs/architecture.md`, adding a dependency, anything that deletes user data
  (worktrees, sessions, anything in `~/.gooko` a run of yours did not create), deploying while sessions run.
- **Never:** put tokens in files, logs, prompts or chat (saved secrets are sealed in the vault, `src/vault`, under a
  master key in the Keychain or the environment); read a person's own Pi directory (`~/.pi/agent`; Gooko's Pi is
  `~/.gooko/pi`), except linking its `auth.json` when the owner chooses to use the host's Pi sign-ins
  (`src/model-auth/pi-link.ts`, nothing else of it); send model traffic around the configured proxy, or what the
  server sends itself (git, gh, updates, APNs) when the owner set `httpProxyScope` to `all`.
- **Generic code:** no names of people, machines, home networks, employers or their projects in tracked files
  (`scripts/guard.mjs`); examples use `alice`, `acme/app`, `/Users/me`, `host.local`, `192.168.1.x`, `@example.com`.
- **Skills:** those for work on this repository are in `.agents/skills/`; `skills/` is what Gooko's own assistants load.
