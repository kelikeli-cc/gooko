---
name: routine-recipes
description: Instantiate proven project monitoring routines (dependency security audits, issue/PR/CI backlog triage) using Gooko's two-phase cursor prechecks, dry-run verification, and low-noise findings delivery. Use when your person asks to watch a project's dependencies, security advisories, CI failures, or issue/PR backlog on a schedule.
---

# Routine Recipes

Instantiate a tailored, read-only background routine for a project from the reference recipes in this directory:

- [dependency-security.md](dependency-security.md): high/critical dependency vulnerabilities and Dependabot alerts.
- [backlog-triage.md](backlog-triage.md): open issues, stale unowned PRs, and failing default-branch CI.

## Instantiation Workflow

1. **Inspect the project first**: call `get_project` and check the repository (`path`) with read-only commands (`git remote -v`, lockfiles, `.github/workflows/`, `notes` path if `notes.count > 0`) so you adapt the script to the actual toolchain and repo slug. Check the tools the recipe calls as the routine will find them (`command -v gh` and `gh auth status`, the package manager): when one is missing or signed out, tell your person what it is for and how to get it, and do not install it or sign in yourself.
2. **Draft disabled first**: read the chosen recipe file, adapt its `precheck_script` and `prompt`, and save it with `save_schedule` using `enabled: false`, `project: <id>`, and `delivery: "findings"`.
3. **Dry-run the precheck**: call `run_schedule` with `id` and `precheck_only: true` (0 tokens, disposable `$GOOKO_ROUTINE_DIR` copy) to confirm it exits `0` or `2` cleanly within 30 seconds and does not error on missing tools or auth.
4. **Confirm before enabling**: show your person the schedule cadence, what the precheck checks, the dry-run result, and any secrets they need to allow in Settings → Schedules. Enable it (`save_schedule` with `enabled: true`) only after they confirm.

## Shared Rules Across All Recipes

- **Two-phase cursor (`$GOOKO_CURSOR` / `$GOOKO_CURSOR_NEXT`)**: read the last committed state from `$GOOKO_CURSOR` and write the new state to `$GOOKO_CURSOR_NEXT`. Never overwrite `$GOOKO_CURSOR` directly inside `precheck_script` — Gooko promotes `cursor.next` to `cursor` only after the run succeeds or notifies (or on exit `2` / script-only exit `0`), and discards it if the model fails before notifying.
- **30-second precheck budget**: `precheck_script` times out after 30 seconds when paired with a `prompt`. Keep expensive code analysis in the model step and only compute compact change signals in the precheck.
- **Runs in the main checkout**: a project routine's scripts and model run start in the project's own folder, on whatever branch is checked out there, with no worktree and no ports of its own. Read what you need from the remote (`gh`, `git fetch` + `git show origin/<branch>:<file>`) when the branch matters; never switch branches or start servers there.
- **Read-only by default**: routines never edit repository files, open PRs, or push commits. When something needs fixing, report the evidence and suggest opening a coding session.
- **Low-noise delivery**: stay silent (`exit 2` in precheck, or finish without `notify_owner` in the model) when nothing actionable changed. Leave `wake` off unless the target conversation should act immediately, and reserve `time_sensitive: true` (with a concrete `reason`) for active production breakage.
- **Instantiation is a fork**: once saved, the routine is an ordinary schedule that your person owns and can customize freely.
