# Gooko

**Put your AI to work.** Gooko runs AI agents on a Mac or Linux machine you keep on (the host) and lets you work
with them from the desktop app: a long-lived personal assistant with memory, coding sessions in your projects and
their own Git worktrees, and routines that run while you are away.

It is built on [Pi](https://github.com/earendil-works/pi): every conversation is a Pi agent with Pi's tools, skills,
MCP servers and model providers, and Gooko adds what a multi-device, always-on assistant needs around it.

**Status:** the macOS desktop app is released. The iOS app's source is in `apps/ios`; it is not distributed yet, so
to use it you build it yourself ([apps/ios/README.md](apps/ios/README.md)).

## What it does

- **Your own assistant.** One long-lived conversation with a personality (`SOUL.md`), memory it keeps tidy, and
  skills. Add more assistants for other areas.
- **Coding sessions.** Start a session in a project, optionally in its own worktree with your setup script already
  run. Gooko tracks branches, uncommitted changes, pull requests and checks, and follows a PR until it is merged.
  Pull request features work with GitHub only, through the GitHub CLI.
- **Routines.** Ask for something to happen every morning or every Friday; it runs in the background and reports back.
- **From other devices.** The desktop app on another Mac (and the iOS app, if you build it) connects to the host over
  your LAN or a private network, with pinned TLS and per-device tokens. Several people can share one host, each with
  their own assistants and data.
- **Computer and browser control** on the host, when you allow it.

## Install

Gooko is in early development.

1. Download `Gooko.dmg` from [Releases](https://github.com/yikZero/gooko/releases), open it and drag Gooko to
   Applications.
2. Open Gooko and choose **Get started**, then **Install and start**: the server inside the app is set up as a
   background service on this Mac.
3. Follow the first-run setup: command line tools, a model sign-in and a test message (and a proxy, when this Mac
   seems to need one).

You need an Apple silicon Mac with macOS 15 or later that stays on, and an account with a model provider Pi supports
(Anthropic, OpenAI, Google and others). The app keeps itself up to date from Releases. More, including where your
data lives and how to uninstall: [docs/install.md](docs/install.md), which also covers installing from source for
development.

Gooko signs in to model providers the ways Pi offers: an account sign-in in the browser (for some providers, the one
that uses your paid plan), an API key, or the sign-ins of a Pi already set up on the Mac. Whether a subscription may be
used from a third-party client such as Gooko is set by each provider's terms; check them for the account you use.

The app carries the server, its Node and Pi's search tools: conversations, memory, routines and the apps work with
nothing else installed. Some features use tools of their own. First-run setup offers to install Git, and Settings →
Updates & about → System status checks for Git and has a line for each tool in the table below but Xcode and the
Android SDK (for `gh`, whether it is signed in); Settings → Browser & computer use installs cua-driver. The other tools
are used when they are found on the server's `PATH`, which it takes from your login shell when it starts: a tool
installed later is found once the server restarts.

| Feature | Needs |
|---|---|
| Coding sessions in Git projects, versioned memory | Git (Apple's command line tools: `xcode-select --install`) |
| Pull request follow-up (GitHub only) | [GitHub CLI](https://cli.github.com) (`gh`), signed in |
| Computer control | [cua-driver](https://github.com/trycua/cua) (Settings → Browser & computer use installs it), with Accessibility and Screen Recording allowed |
| Browser control (a dedicated Chrome per person) | cua-driver and Google Chrome |
| Reminders and Calendar (Settings → Integrations, off by default) | The server on a Mac, with access to them allowed when macOS asks |
| Agents testing web pages and Electron apps | [agent-browser](https://github.com/vercel-labs/agent-browser) |
| Agents testing on simulators and devices | [agent-device](https://github.com/callstack/agent-device); Xcode for iOS simulators, the Android SDK for Android |
| Video in conversations (previews, frames for the model) | `ffmpeg` and `ffprobe` |

### On a Linux server

The server also runs on its own, without the app, on a Linux machine that stays on; your Mac connects to it:

```bash
curl -fsSL https://github.com/yikZero/gooko/releases/latest/download/install-server.sh | sh
```

It listens on that machine alone until you choose how your devices reach it: [docs/server.md](docs/server.md).

## Security

Agents in Gooko have **full access** to the host user's files, commands and logins, as a coding agent in a terminal
does. There is no sandbox. Read [SECURITY.md](SECURITY.md) before you run it.

## Documentation

- [docs/install.md](docs/install.md): installing the app, where data lives, uninstalling, installing from source
- [docs/server.md](docs/server.md): the server on a Linux machine of its own
- [docs/architecture.md](docs/architecture.md): how the pieces fit
- [docs/update.md](docs/update.md): how the app and the server update
- [docs/memory.md](docs/memory.md): how long-lived conversations keep their memory
- [docs/multi-user.md](docs/multi-user.md): several people on one host
- [docs/follow-ups.md](docs/follow-ups.md): follow-ups and the built-in routines
- [apps/ios/README.md](apps/ios/README.md): building the iOS app
- For contributors: [docs/testing.md](docs/testing.md) (the tests), [docs/guardrails/README.md](docs/guardrails/README.md)
  (invariants to read before changing certain areas), [docs/design-system.md](docs/design-system.md) (interface),
  [docs/i18n.md](docs/i18n.md) (interface text and languages), [docs/prompt-audit.md](docs/prompt-audit.md) (the
  prompts models read)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

Apache License 2.0, see [LICENSE](LICENSE). The Gooko name, icon and characters are not covered: see
[TRADEMARKS.md](TRADEMARKS.md), which also lists what a fork changes to publish its own build. Some vendored UI
components and the icons are under their own licenses: see [NOTICE](NOTICE).
