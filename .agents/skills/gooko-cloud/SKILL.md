---
name: gooko-cloud
description: Work on Gooko without a Mac, from Linux or a cloud container - setup, running the desktop app on made-up data and taking screenshots of it, which checks work there. Use at the start of a session that does not run on macOS.
---

# Gooko without a Mac

## Set up

- Put the Node of `mise.toml` first on `PATH` before `pnpm install`. A container's default is often older, and then whole
  test files fail or are cancelled. Claude Code's cloud image has a Node 24 in `/opt/node24/bin`.
- `pnpm install --frozen-lockfile` also installs the git hooks, which hold you to the commit rule in `AGENTS.md`.
- A test that fails here and that your change does not touch: run that one file on `origin/main` in a worktree of its own
  before you look for the cause. As root, a test that takes a folder's permissions away fails on `main` too.

## See the desktop app

`pnpm demo` is the real app and server on made-up data, apart from `~/.gooko` (options: the header of
`scripts/demo/main.ts`). Run it in the background with a port to drive the window by:

```bash
xvfb-run -a pnpm demo --cdp 9333              # --lang zh-CN for Chinese
curl -s http://127.0.0.1:9333/json/version    # answers once the window is open
```

Connect with `agent-browser connect 9333`, or Playwright's `chromium.connectOverCDP("http://127.0.0.1:9333")` and its
first page, and click **Get started** (`开始使用`) once. For the theme set `localStorage["gooko.theme"]` to `light` or
`dark` and reload. After a change in `apps/desktop/src`, run `pnpm --filter @gooko/desktop exec vite build` and reload the
page; after any other, stop the demo with SIGINT and start it again.

Prefer it to a page with a mocked `window.gooko`: the mock has to be written again for every screen, and shows what you
made up instead of what the server sends. A mock is for a state the demo cannot reach.

The fonts are not a Mac's. Do not judge a line break or a pixel of alignment from these pictures, and do not use them in
the README (`.github/readme/README.md`).

## Checks that need a display or a Mac

- `xvfb-run -a pnpm verify:changed` gives the scroll lab the display it needs, when the change calls for it. One scenario:
  `xvfb-run -a pnpm test:scroll <name>`.
- iOS, with a Swift toolchain for Linux from swift.org on `PATH` (about 1 GB; unpack it outside the repository):

  ```bash
  swift-format lint --strict --parallel --recursive apps/ios
  swiftc -swift-version 6 -parse $(find apps/ios -name '*.swift')
  ```

  This finds formatting and syntax, not types: nothing here compiles SwiftUI or UIKit. Before you rename or remove a
  Swift member, search all of `apps/ios` for it, key paths (`\.name`) included. The `iOS tests` job of the pull request
  is the first thing that compiles it.
- `node scripts/server-package.mjs` is CI's `Linux server package` job. Run it here first after a change to how the server
  or an agent starts, or to what is bundled: `pnpm verify` does not see the package.
- Add to the "not verified" list of `pnpm verify:changed` what only a Mac shows and your change touches: the packaged
  app, Keychain, notifications, a simulator.
