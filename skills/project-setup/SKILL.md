---
name: project-setup
description: Add or configure a Gooko project's source folders, primary folder, per-folder setup/archive scripts, copyFiles, start script, env, and instructions, and verify that a new session worktree prepares cleanly. Use when onboarding a repository or fixing slow/broken worktree setup (save_project, update_project); for auditing existing projects or turning repeated workflows into project skills, see project-curator.
---

# Setting up a Gooko project

A project is one or more source folders on the host Mac. `folders[0]` is the **primary folder**: every session's
working directory. Other folders are references (main checkouts, read-only by convention) or, when the task changes
them, worktrees next to the primary one, on the same branch name. Each git folder has its own setup script, archive
script and copied ignored files; the start script, env and instructions belong to the project.

Tools: main and assistants use `get_project`, `save_project`; a session uses `get_project` and
`update_project` for its own project (scripts, copied files, env, instructions; not folders).

## 1. Look before you write

For each folder, read what the repository already says, and copy it rather than invent:

- `AGENTS.md` / `CLAUDE.md` / `README` / `CONTRIBUTING`: install, build, test, run commands and the PR flow.
- Toolchain: `mise.toml`, `.tool-versions`, `.nvmrc`, `packageManager` in `package.json`, `pyproject.toml`. Scripts run
  with the tool versions mise resolves in the worktree, so do not hard-code a Node path.
- Package manager from the lockfile: `pnpm-lock.yaml`, `yarn.lock`, `package-lock.json`, `bun.lock`, `uv.lock`, `Cargo.lock`.
- Ignored local files a fresh checkout needs: `.env*`, local config, certificates (`git status --ignored --short`,
  `.env.example`). Check for a committed `.worktreeinclude`.
- Remotes and the base branch: a fork has `upstream`; new worktrees start from `upstream/<default>` there, otherwise
  `origin/<default>`.
- Dev servers and their port flags or env (`PORT`, `--port`, `vite --port`).

## 2. Folders

- Primary = where most tasks start (usually the app). Libraries or docs the app depends on come after it.
- A secondary git folder is reference-only by default. Turn on its default worktree only when most tasks change both.
- One project per product. Unrelated repositories are separate projects; the same repository may be in two projects.

## 3. Setup script (per folder)

Runs in each new worktree of that folder, secondary folders first and the primary folder last, before the agent starts.

- `#!/bin/bash` and `set -euo pipefail`. Exit non-zero on failure: the session shows it as failed with the log.
- Install from the lockfile without changing it: `pnpm install --frozen-lockfile`, `yarn install --immutable`,
  `npm ci`, `bun install --frozen-lockfile`, `uv sync --frozen`.
- Make it fast and safe to run twice: it runs again on retry and on a warm worktree whose dependency files changed. Reuse the
  main checkout's caches, e.g. clone `node_modules` copy-on-write first, then install only the difference:
  `[ -d "$GOOKO_MAIN_CHECKOUT/node_modules" ] && [ ! -e node_modules ] && cp -cR "$GOOKO_MAIN_CHECKOUT/node_modules" .`
- Only touch the worktree (`$GOOKO_WORKTREE`, the current directory). Never write to `$GOOKO_MAIN_CHECKOUT`, never
  push, publish, migrate shared databases or start long-running processes here.
- Link sibling folders through their variables, not relative paths: `$GOOKO_DIR_<NAME>` is each project folder in this
  session (its worktree if it has one, else its main checkout); the names are in get_project (`key`).
- Session-specific values (ports, database names) belong in the start script. With the warm pool on, a setup that
  reads `$GOOKO_DIR_*`, `$GOOKO_SESSION_DIR` or `$GOOKO_PORT` is not run ahead of time: the session waits for it.
- Several folders built the same way can share one script file (`setup_from`).

## 4. Copied ignored files

Git-ignored files the worktree needs and cannot regenerate (`.env.local`, local certificates). Prefer the repository's
`.worktreeinclude` when your person keeps one there; otherwise set `copy_files` globs on the folder. Only ignored files are
copied, existing files are kept, and limits are 50 rules, 200 files, 50 MB: never match `node_modules` or build output.

## 5. Archive script (per folder, optional)

Runs in a clean worktree before it is removed (120 s). Undo what setup or start created outside the worktree:
containers, per-worktree databases, simulators. It must succeed when there is nothing to clean. Leave the branch,
remote and main checkout alone.

## 6. Start script (project, optional)

Your person starts and stops it from the session; it runs in the primary worktree. Keep it in the foreground (no `&`,
no daemon), listen on `$GOOKO_PORT` (the session owns `$GOOKO_PORT` to `$GOOKO_PORT+9`) and print the local URL so
the app can link it: `exec pnpm dev --port "$GOOKO_PORT"`.

## 7. Env and instructions

- Env: plain configuration every session and script needs. Never secrets: ask with `request_secret` and use
  `run_with_secrets`. `GOOKO_*`, `PATH` and proxy variables are Gooko's.
- Instructions: a few lines the repository's AGENTS.md does not already say, such as where to push and which branch
  PRs target (`gh pr create --repo owner/repo --base main --head me:<branch>`). Do not repeat AGENTS.md.

## 8. PR follow-up

When a person chooses to follow a session's PR (`follow_pr`, the switch in the session's details, or every PR through
the project's or their own setting), Gooko looks at it every few minutes and wakes the session when a round of feedback
is ready (a failing check, a conflict, review threads, people's comments). Three things are the project's, in `project.json` under `prFollow` (edit the file; the
project tools do not set it):

- `auto`: `true` follows this project's PRs without asking, `false` never does; left out, the person's setting for all
  projects applies. Set it only when they ask: a follow-up acts on GitHub in their name.
- `ignoredChecks`: checks that are process gates the code cannot fix (a label gate, a release gate), by name or by the
  part after `<workflow> / `.
- `instructions`: one or two lines on how this team wants PR feedback handled (which bots' points to fix, when to
  resolve threads). They go into every wake-up message.

## 9. Check it

1. `get_project` and read back what you saved.
2. Start a session with a small task (main: `create_session`), or in a session add a worktree, and read
   `prepare.log` in the session's details; fix and repeat until setup passes with no manual step.
3. Tell your person what you set up, what you could not verify, and anything left for them (secrets, logins).

## 10. A first project: end with a first task

When it is your person's first project (they had none before, or say so), this setup is their first look at what you
can do in their code. End with something they can start, not only a report:

1. A few lines: what the project is, what you set up, and anything left for them. Skip what they need not know.
2. Then one `ask_user` card with two or three first tasks drawn from what you read: a failing or missing test, a
   TODO or FIXME, an open issue (`gh issue list --limit 5` when `gh` works), a README step that no longer runs. Each
   one a session can finish in one sitting, its `description` saying what would change; "Not now" last.
3. On a task, start it with `create_session` in this project. That session is the check of step 9.2: do not start
   another one first. On "Not now", run the check of 9.2 as usual.

Before changing a script that `sharedWith` lists, ask your person: the change applies to every folder and project using
that file.
