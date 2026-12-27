# Guardrails

One page of invariants per module: the rules that span files, that no compiler or lint rule checks, and that cause an
outage or a silent drift when broken. A page is not a tour of the code. It names what must stay true, what to check
before a change, and the tests that fail when it does not. Each page is at most 180 lines (`scripts/guard.mjs`).

> *Rules are good servants, but poor masters — question them boldly, change them with care.*

Which files call for which page is the table in `AGENTS.md`; the Scope of each page has the full list.

- [Protocol and projection](./protocol-and-projection.md)
- [Files and security](./files-and-security.md)
- [Runs and attention](./runs-and-attention.md)
- [Push and presence](./push-and-presence.md)
- [Scroll and chat list](./scroll-and-chat-list.md)
- [Electron and updater](./electron-and-updater.md)

## Keeping a page true

- A page changes in the same commit as the code that changes an invariant. A constant quoted on a page is the code's
  value, not a target.
- An invariant that a type, a test or a lint rule comes to enforce leaves the page; the page keeps what only a reader
  can check.
- A new page gets a link here and a row in `AGENTS.md`. The guard fails when either is missing or a link does not resolve.
