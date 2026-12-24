<div align="center">

<img src=".github/readme/logo.png" alt="" width="96">

# Gooko

**AI agents that live on your own computer, and keep working while you’re away.**

[Download](https://github.com/yikZero/gooko/releases/latest) · [Install guide](docs/install.md) · [Security](SECURITY.md) · English · [简体中文](README.zh-CN.md)

</div>

<!-- Waiting for its picture, see .github/readme/README.md
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/en/chat-dark.png">
    <img src=".github/readme/en/chat-light.png" alt="Gooko on the Mac: the assistants and tasks on the left, a conversation with a fixed bug and a message from home on the right" width="960">
  </picture>
</p>
-->

Gooko puts a personal assistant and your coding agents on a computer you keep on, and gives you one place to talk to
them. They remember, work in the background, and tell you when something needs you. It is built on
[Pi](https://github.com/earendil-works/pi) and uses the model providers you already have.

## What you get

### An assistant that remembers

One long conversation, not a new chat every time. Gooko has a personality you can edit, keeps notes on what matters and
tidies them at night. Add more assistants for other parts of your life, each with its own memory.

### Coding sessions that end in a pull request

Hand over a bug or an idea, and a session works on it in its own Git worktree. Read the changes, answer its questions,
and let it follow the pull request until it is merged, through failing checks and review comments. Pull requests work
with GitHub.

<!-- Waiting for its picture, see .github/readme/README.md
<p align="center">
  <img src=".github/readme/en/session.png" alt="A coding session: what was wrong and how it was fixed, beside its pull request with all checks passing" width="800">
</p>
-->

### One list of what needs you

A question to answer, a pull request to merge, a draft to read: everything that waits for you is in one place. What is
still running stays out of the way, and the rest can wait until the day you choose.

<!-- Waiting for its picture, see .github/readme/README.md
<p align="center">
  <img src=".github/readme/en/tasks.png" alt="The task list: three things waiting for an answer or a review, one new reply, two suggestions, one session running" width="800">
</p>
-->

### And also

- **Routines.** “Every morning”, “every Friday at ten”: ask in plain words. It runs in the background and reports back.
- **Everything findable.** Search a chat’s messages, pictures, files and links, by word or by day.
- **Files where you talk.** Pictures, video, Markdown, tables and code open in place. Quote any passage to reply to it.
- **Your other devices.** Work from another Mac over your own network. Several people can share one host, each with
  their own assistants and data.
- **Computer and browser control** on the host, if you allow it.
- **On the iPhone.** Share to any assistant, reply from a notification, and pick up a chat from your Mac with Handoff.
  The iOS app is not distributed yet: you [build it yourself](apps/ios/README.md).

<!-- Waiting for its picture, see .github/readme/README.md
<p align="center">
  <img src=".github/readme/en/ios-chat.png" alt="A conversation with Gooko on the iPhone" width="280">
  &nbsp;&nbsp;
  <img src=".github/readme/en/ios-tasks.png" alt="The task list on the iPhone" width="280">
</p>
-->

## Install

**On a Mac** with Apple silicon and macOS 15 or later:

1. Download `Gooko.dmg` from [Releases](https://github.com/yikZero/gooko/releases/latest) and drag Gooko to Applications.
2. Open it, choose **Get started**, then **Install**. This sets up the server as a background service.
3. Sign in to a model provider: Anthropic, OpenAI, Google or another that Pi supports.

The app keeps itself up to date.

**On a Linux machine** that stays on, the server runs without the app, and your Mac connects to it:

```bash
curl -fsSL https://github.com/yikZero/gooko/releases/latest/download/install-server.sh | sh
```

See [docs/server.md](docs/server.md) for the next steps. Some features use tools of their own, such as Git or the GitHub
CLI: [the list](docs/install.md#tools-some-features-need).

Gooko signs in the ways Pi offers: your account in the browser, an API key, or a Pi already set up on the computer.
Whether a subscription may be used from an app like Gooko is up to each provider; check the terms of yours.

## Before you run it

Agents in Gooko have **full access** to the files, commands and logins of the account they run as, as a coding agent in
a terminal does. There is no sandbox. Your conversations and memory stay on your computer; what a request needs is sent
to the model provider you chose. Read [SECURITY.md](SECURITY.md) first.

Gooko is in early development and changes often.

## How it fits together

The **server** runs on the computer you keep on. It holds the conversations, memory and projects, and gives every
conversation its own Pi agent. The **apps** for Mac and iPhone are windows onto it: close them and the work goes on. They
connect over your own network, encrypted, and each device is paired once.

## Documentation

| I want to | Read |
|---|---|
| Install or remove Gooko, or see where my data lives | [docs/install.md](docs/install.md) |
| Run the server on Linux | [docs/server.md](docs/server.md) |
| Know how updates work | [docs/update.md](docs/update.md) |
| Understand what it remembers | [docs/memory.md](docs/memory.md) |
| Know how it follows up on tasks | [docs/follow-ups.md](docs/follow-ups.md) |
| Share one host with other people | [docs/multi-user.md](docs/multi-user.md) |
| Build the iOS app | [apps/ios/README.md](apps/ios/README.md) |
| See how the pieces fit | [docs/architecture.md](docs/architecture.md) |

## Contributing

Issues and pull requests are welcome; please open an issue before a large change. Start with
[CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). `pnpm demo` opens the app with made-up
data, without a sign-in.

## License

[Apache License 2.0](LICENSE). The Gooko name, icon and characters are not covered: see [TRADEMARKS.md](TRADEMARKS.md),
which also says what a fork changes. Some interface components and icons have their own licenses: see [NOTICE](NOTICE).
