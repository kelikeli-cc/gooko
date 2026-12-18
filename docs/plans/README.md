# Feature plans (`docs/plans/`)

Only plans that are open or in progress live here. What a shipped module does is described in `docs/<topic>.md`
(`docs/memory.md`, `docs/multi-user.md`, `docs/update.md` …); a finished plan moves to `docs/history/`.

## When a change needs a plan

| Size | What to do |
|---|---|
| Small change, bug fix, one session's work | No plan file: an issue, a PR, a commit |
| Data model, protocol across apps, phased delivery, architecture trade-offs, or work reviewed across sessions or models | A plan in `docs/plans/` |

## Rules

`scripts/guard.mjs` checks the name and place (`YYYY-MM-DD-<slug>.md`, no plans in `docs/` itself or in other
folders). What it cannot check:

- **One feature, one file**: background, decisions, approach, review outcomes, phases and the verification list stay in
  the same file; name the issue on the first line (`Issue #xx`).
- **Close it out**: when the feature has landed, write the lasting description into `docs/<topic>.md`, then move the
  plan to `docs/history/`.

## Template

```markdown
# <Feature>

> Issue #xx · Status: discussing / in progress (P1 done)

## Goals and non-goals

## Decisions

| # | Decision | Why / what was given up |
|---|---|---|
| D1 | | |

## Approach

- Data, protocol and file changes
- Concurrency, several people, failure and rollback

## Phases

- [ ] P1: …

## Verification

- Unit tests: …
- Live checks: …
```
