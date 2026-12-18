# Guardrails

One page of invariants per module: the rules that span files, that no compiler or lint rule checks, and that cause an
outage or a silent drift when broken. A page is not a tour of the code. It names what must stay true, what to check
before a change, and the tests that fail when it does not. Each page is at most 180 lines (`scripts/guard.mjs`).

Read the page before changing the files in its row.

| Module | Read before changing | Page |
| --- | --- | --- |
| Protocol and projection | `src/protocol.ts`, `src/entry-projection.ts`, a client's history cache or merge | [protocol-and-projection.md](./protocol-and-projection.md) |
| Files and security | `src/files/`, the desktop file proxy or OS bridge, the iOS file cache | [files-and-security.md](./files-and-security.md) |
| Runs and attention | `src/conversation-runs.ts`, `src/attention/`, `src/background/`, `src/gooko/wake-gate.ts` | [runs-and-attention.md](./runs-and-attention.md) |
| Push and presence | `src/push/`, desktop presence, the iOS notification service extension | [push-and-presence.md](./push-and-presence.md) |
| Scroll and chat list | `apps/desktop/src/views/Conversation.tsx`, the iOS chat list | [scroll-and-chat-list.md](./scroll-and-chat-list.md) |
| Electron and updater | `apps/desktop/electron/`, `src/update/`, `scripts/launchd.sh` | [electron-and-updater.md](./electron-and-updater.md) |

## Keeping a page true

- A page changes in the same commit as the code that changes an invariant. A constant quoted on a page is the code's
  value, not a target.
- An invariant that a type, a test or a lint rule comes to enforce leaves the page; the page keeps what only a reader
  can check.
- A new page gets a row here. The guard fails when a page is missing from the table or a link does not resolve.
