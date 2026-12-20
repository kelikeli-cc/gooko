# Recipe: Backlog Triage

Surface newly opened issues, stale unowned PRs, and unclaimed CI failures on the default branch for one project — without duplicating what Gooko's PR follow-up or `weekday-pr-review` already tracks.

## Division of Responsibility

| Watcher | Scope |
|---|---|
| `pr-follow` (built-in) | Coding sessions' own PRs that their person chose to follow (wakes the session on CI/review feedback) |
| `weekday-pr-review` (built-in) | Risk audit across all registered repos for PRs with commits in the last 24h |
| **Backlog Triage (this recipe)** | Project-level backlog not owned by an active session: unanswered issues, stale PRs, failing default-branch CI |

## When to Use / Skip

- **Use** on active GitHub repositories that receive external or async issues/PRs or run scheduled/main-branch CI.
- **Skip** on local-only repositories without a GitHub remote.
- **Needs** the GitHub CLI (`gh`), signed in (`gh auth status`), on the host: every check below reads through it. Without it, tell your person instead of saving the routine.

## Defaults

- **Cadence**: weekday mornings (`0 10 * * 1-5` or staggered e.g. `15 10 * * 1-5`).
- **Delivery**: `findings` (`notify_owner` only when something needs attention; leave `wake` off and set `time_sensitive: true` with a concrete `reason` only if default-branch CI or a release is broken).

## Reference `precheck_script`

Replace `acme/app` and `main` with the repository's actual slug and default branch:

```bash
#!/bin/bash
set -euo pipefail

REPO="acme/app"
DEFAULT_BRANCH="main"
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

{
  echo "== issues =="
  gh issue list --repo "$REPO" --state open --limit 20 \
    --json number,title,updatedAt,comments \
    --jq '.[] | "issue#\(.number):\(.updatedAt):comments=\(.comments | length):\(.title)"'
  echo "== prs =="
  gh pr list --repo "$REPO" --state open --limit 20 \
    --json number,title,updatedAt,headRefName,isDraft \
    --jq '.[] | "pr#\(.number):\(.updatedAt):draft=\(.isDraft):\(.headRefName):\(.title)"'
  echo "== ci =="
  gh run list --repo "$REPO" --branch "$DEFAULT_BRANCH" --limit 5 \
    --json databaseId,name,conclusion,status,headSha,createdAt \
    --jq '.[] | select(.conclusion == "failure" or .conclusion == "timed_out") | "run#\(.databaseId):\(.name):\(.conclusion):\(.headSha[0:7])"'
} > "$tmp"

cp "$tmp" "$GOOKO_CURSOR_NEXT"

if [ -f "$GOOKO_CURSOR" ] && cmp -s "$GOOKO_CURSOR" "$GOOKO_CURSOR_NEXT"; then
  exit 2
fi

cat "$tmp"
```

## Reference `prompt`

```text
Triage the GitHub backlog snapshot in <precheck-output> for this project (read-only).

Rules:
- Call `list_sessions` first so you know which PR branches already belong to active Gooko coding sessions (skip those unless blocked for days).
- Read project notes if listed in your brief for context on known flaky checks or ignored items.
- Inspect details read-only with `gh issue view` / `gh pr view` / `gh run view` only for items that look actionable.
- Never comment on, label, close, approve, or merge issues or PRs.
- Group actionable items concisely (1–2 lines each with links) into:
  1. Needs your decision (stale PRs, ready reviews, failing main CI)
  2. Likely flaky CI
  3. Unanswered issues
- Call `notify_owner` only if there is something worth your person's attention (set `time_sensitive: true` with `reason` only if the default branch build/release is broken). Otherwise end quietly without calling `notify_owner`.
```
