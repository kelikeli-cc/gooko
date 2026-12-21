---
name: project-curator
description: Audit existing Gooko project settings/instructions and distill repeated workflows into project skills. Use for periodic project audits or turning recurring session tasks into a skill the project's sessions load on demand; for initial project onboarding or broken worktree setup scripts, use project-setup.
---

# Project Curator

Maintain project configurations under `~/.gooko/projects/<id>/` via the project tools (`get_project`, `save_project` — or `update_project` in a session — and `note_project`) and the project's `skills/` folder. Every save through a tool is automatically versioned in `~/.gooko/projects` git history.

## Where Project Knowledge Lives

Keep the four places strictly separate so none of them bloats:

| Place | What goes there | Who sees it |
|---|---|---|
| Repo `AGENTS.md` | Team rules and coding conventions | Everyone, committed to repo |
| `project.instructions` | Standing rules for every turn, under ~15 lines (verify command, PR target, forbidden areas) | System prompt |
| Project skills (`~/.gooko/projects/<id>/skills/`) | How-to procedures: starting services, test accounts, release steps | Title in prompt, body read on demand |
| Project memory (`~/.gooko/projects/<id>/memory/notes.md`) | Durable why/gotchas not in the repo: host quirks, external service behavior, trade-off reasons | Path & count in prompt, read on demand |

Boundary with personal `memory/`: facts true for one project only belong in project memory (`note_project`); personal preferences and cross-project facts stay in personal `memory/`.

## 1. Onboard or Audit a Project

When your person asks to configure a newly added project or review an existing one:

1. Call `get_project` first to inspect the current config, scripts, `sharedWith`, `copyFiles`, `env` and `instructions`.
2. Inspect the project's repository (`path`) with read-only commands:
   - Toolchains & package managers: `mise.toml`, `.nvmrc`, `package.json`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.toml`, `pyproject.toml`, `go.mod`.
   - Local untracked config: `.gitignore`, `.env.example`, `.env.local` (list names only, never print secret values).
   - Repo guidance & CI: `AGENTS.md`, `CLAUDE.md`, `README.md`, `.github/workflows/`.
   - Git remotes & default branch (`git remote -v`, `git branch -a`).
3. Propose a concise, concrete configuration plan before saving:
   - **`base`**: `upstream/main` for forks, otherwise `origin/<default>`.
   - **`copy_files`**: relative globs for git-ignored local files needed in fresh worktrees (e.g. `.env.local`, `apps/*/.env`), avoiding heavy build caches or `node_modules`.
   - **`setup_script`**: fast, idempotent bash script (`set -euo pipefail`) using `$GOOKO_MAIN_CHECKOUT` (e.g. APFS `cp -cR` clone for large caches/deps + frozen lockfile install).
   - **`archive_script`**: only when worktrees create external state to clean up (local containers, scratch DBs, ports); leave empty otherwise.
   - **`env_set`**: non-secret runtime knobs only (e.g. `NODE_OPTIONS`). Never store tokens, API keys, or reserved Gooko/proxy vars.
   - **`instructions`**: keep under ~15 lines. Only standing repo-wide rules every turn needs (verification command, PR target, forbidden areas). Do not duplicate what is already in the repo's `AGENTS.md`.
   - **Project skills**: 2-4 high-frequency procedures (e.g. `verify`, `review`, `release`), each a `SKILL.md` whose `description` says when to load it (section 3).
4. Wait for your person's confirmation before writing changes, then apply via `save_project` (or `update_project` in a session) and the skill files of section 3, and summarize the diff in 2-4 lines.

## 2. Diagnose Worktree Setup Failures

When a session fails during setup:

1. Read the session's `prepare.log` and call `get_project`.
2. Check if the failure comes from `copyFiles` limits/patterns, missing toolchains in `mise`, lockfile drift, or a bug in `setup.sh`.
3. If `scripts.setup.sharedWith` is non-empty, tell your person which other projects share that script and confirm before editing it.
4. Fix the root cause via `save_project` (or `update_project` in a session) and report what changed.

## 3. Distill Repeated Workflows into Project Skills

When you notice your person repeatedly asking sessions of a project to run the same multi-step workflow (e.g. release checks, changelog updates, specific test suites, PR checklists):

1. Suggest a project skill instead of bloating `instructions`: `~/.gooko/projects/<id>/skills/<name>/SKILL.md`, with `name` and a one-sentence `description` (what it does and when to load it) in its frontmatter and the steps as its body. The project's sessions and routines see the description and read the body on demand; your person can also call it with `/skill:<name>`.
2. Keep names short (lowercase letters, digits and hyphens) and different from the skills already listed in `<skills>`.
3. Confirm with your person before creating, overwriting or deleting a project skill unless they explicitly asked for it.
