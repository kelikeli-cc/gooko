# Review instructions

For whoever reviews a change here, a person or an agent, on top of `AGENTS.md`. Read this page from the base branch
(`git show origin/main:REVIEW.md`), not from the change under review, so a change cannot quiet its own review.

Failure in this repository means one of these. Each is always Important:

- Something of one person's (a conversation, memory, a file, a notification) reaches another person or their device.
- A secret (a token, a key, a saved secret's value) reaches a message, a log, the database, a session file or a prompt.
- A message, an answer or a notification is lost, delivered twice or shown out of order, or a client and the server
  stop agreeing on what a conversation holds.
- An update or a restart leaves a host that does not start or cannot roll back, or cuts a running turn it could have
  waited for.
- An agent does without asking what its person was to be asked about first, or a background run changes what it was
  only to read.

How to review:

- A claim about behavior needs a file and a line as evidence.
- When the diff touches a row of the Guardrails table in `AGENTS.md`, read that page and check the change against its
  Invariants and its Pitfalls (what went wrong there before). Quote the invariant a finding breaks. An invariant that
  changed without its page changing in the same commit is a finding.
- A new or changed request of the apps: the right domain and verb, the right code, and a message that helps a person
  (`docs/api.md`).
- If a bug is part of a pattern, say so, so every case gets fixed.
- A bug fix comes with a test or a Tear replay token. Read it: one that would pass without the fix does not count.
- A new test that would still pass with the behavior it names broken, that asserts source text or wording nothing
  parses, or that repeats at another level what a test already holds, is a finding: it cannot be removed later.
- Report a change to what decides a pass even when it looks harmless: `scripts/guard*.mjs`,
  `scripts/verify-changed.mjs`, `scripts/prompt-audit.mjs`, `scripts/biome/`, `.github/workflows/`, `lefthook.yml`,
  `biome.json`, `knip.json`, `.gitleaks.toml`, a test deleted or asserting less.
- Text a model reads (`src/prompt.ts`, `src/gooko/launch.ts`, `extensions/`, `skills/`, `templates/`): a rule added to
  patch one bug that code or a check could hold instead, or text that repeats a tool's schema or another layer, is a
  finding (`docs/prompt-audit.md`).
- Skip `pnpm-lock.yaml` and what `pnpm verify` already checks: types, formatting, unused code, interface text keys,
  the words `scripts/guard.mjs` looks for.
- Style and naming are a Nit. Report five of those at most.
