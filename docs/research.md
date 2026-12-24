# Research notes

Sources looked at while shaping Gooko, with what was taken from each. The decisions themselves are in
`docs/architecture.md`.

## Agent workstations

| Source | What it does | Taken into Gooko |
|---|---|---|
| Codex desktop app: [local environments](https://learn.chatgpt.com/docs/environments/local-environment), [worktrees](https://learn.chatgpt.com/docs/environments/git-worktrees) | Per-project setup script that runs when a worktree is created; a chat starts Local or in a Worktree from a chosen base branch; worktrees detached by default; `.worktreeinclude` copies ignored files; old worktrees snapshotted and pruned | Project = folder with a setup script, env and instructions; new-session row: project, worktree on/off, base branch; archive moves worktrees aside instead of deleting |
| Codex CLI `--add-dir` | Extra writable roots next to `--cd` | "Extra folders" on a session (other projects it may change) |
| Grok Build CLI ([reference](https://docs.x.ai/build/cli/reference)) | One working directory per session (`--cwd`), others referenced with `@` | Confirms one cwd per session; extra folders are told to the agent |
| Cindy ([desktop screenshot](https://cindy.app/product/showcase/desktop-feedback-en.webp)) | Sidebar: New, the assistant as a teammate with its last message, pinned sessions, sessions grouped by folder with relative times; conversation in the middle; files panel on the right | The sidebar and page layout |
| An earlier private tool | Slack-driven task orchestration with in-app verification | Its launchd service, worktree preparation and simulator handling |

## Agent harnesses

| Source | What it does | Taken into Gooko |
|---|---|---|
| [oh-my-pi](https://github.com/can1357/oh-my-pi) (a fork of Pi; read 2026-12-21) | An advisor model that reads a run and sends notes back; a benchmark of small tasks with a planted trap, scored from the tool calls; a per-tool error count in its statistics; rules on tests and on agent-written pull requests | The settle check of a session, once and at the end of a run, through Pi's own `agent_before_settle` (`extensions/settle-check.ts`); the behaviour benchmark (`evals/`, `docs/testing.md`); what fails in `scripts/usage-report.mjs`; the test rule in `AGENTS.md` and `REVIEW.md`, the agent paragraph in `CONTRIBUTING.md`. Ideas only: no code or prompt text was copied |

## UI kit

- Base UI (`@base-ui/react`, [llms.txt](https://base-ui.com/llms.txt)): unstyled components with the behavior
  (focus, keys, floating, dismissal) and state as data attributes; Gooko styles them with StyleX
  (`docs/design-system.md` §8, `.agents/skills/gooko-ui/SKILL.md`). The component docs ship in the package, under
  `node_modules/@base-ui/react/docs/`.
- affectUI (until 2026-12): the first look of the window came from its App Shell and AI Chat screens and its free and
  Pro components; they were replaced by Base UI and StyleX.

## Device and browser automation

- [agent-device](https://agent-device.dev) (Callstack): simulators, emulators, physical devices, macOS and web through
  accessibility snapshots with refs; CLI, MCP and Node API. Pinned in `mise.toml`.
- [agent-browser](https://agent-browser.dev): browser and Electron (CDP) automation with bundled skills
  (`core`, `electron`, `dogfood`); from Homebrew on the host, its own Chrome via `agent-browser install`.
