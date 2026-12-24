# Install

## Install the app

You need a Mac that stays on (the **host**), Apple silicon, macOS 15 or later, and an account with a model provider Pi
supports.

1. Download `Gooko.dmg` from [Releases](https://github.com/yikZero/gooko/releases), open it and drag Gooko to
   Applications.
2. Open Gooko and choose **Get started**, then **Install**. The app copies the server it carries
   (`Gooko Server.app`, checked with `codesign`) to `~/.gooko/server/`, writes a LaunchAgent that runs it with its own
   Node, starts it and waits until it answers, then connects to it. macOS says a background item was added: the
   server starts at login and restarts after a crash.
3. First-run setup walks through what is still missing, one step at a time: Apple's command line tools (Git), the
   network (a direct connection or an HTTP proxy), a model sign-in and a test message. A step that is already done
   is not shown, and the network step only when this Mac seems to need a proxy (see Network below). Git and the
   sign-in can be skipped; a skipped step stays in Settings → General under **Continue setup**.

To run the server on a Linux machine without the app, see [server.md](server.md).

Other Macs connect to this host by pairing (see Connect the apps below). The app updates itself from Releases (`docs/update.md`).

## Tools some features need

The app carries the server, its Node and Pi's search tools: conversations, memory, routines and the apps work with
nothing else installed. Some features use tools of their own. First-run setup offers to install Git, and Settings →
Updates & about → System status checks for Git and has a line for each tool in the table below but Xcode and the
Android SDK (for `gh`, whether it is signed in); Settings → Browser & computer use installs cua-driver. The other tools
are used when they are found on the server's `PATH`, which it takes from your login shell when it starts
(`src/login-path.ts`): a tool installed later is found once the server restarts.

| Feature | Needs |
|---|---|
| Coding sessions in Git projects, versioned memory | Git (Apple's command line tools: `xcode-select --install`) |
| Pull request follow-up (GitHub only) | [GitHub CLI](https://cli.github.com) (`gh`), signed in |
| Computer control | [cua-driver](https://github.com/trycua/cua) (Settings → Browser & computer use installs it), with Accessibility and Screen Recording allowed |
| Browser control (a dedicated Chrome per person) | cua-driver and Google Chrome |
| Reminders, Calendar and Shortcuts (Settings → Integrations, off by default) | The server on a Mac, with access to them allowed when macOS asks |
| Agents testing web pages and Electron apps | [agent-browser](https://github.com/vercel-labs/agent-browser) |
| Agents testing on simulators and devices | [agent-device](https://github.com/callstack/agent-device); Xcode for iOS simulators, the Android SDK for Android |
| Video in conversations (previews, frames for the model) | `ffmpeg` and `ffprobe` |

## Where your data lives

Everything Gooko keeps is in `~/.gooko` (`src/home.ts`, `src/people.ts`):

| Path | What |
|---|---|
| `server/` | the database (`app.sqlite`), the log (`logs/gooko.log`), the TLS certificate, `gooko.env`, the app's installed copy of the server |
| `pi/` | Gooko's own Pi: model sign-ins (`auth.json`), settings |
| `sessions/` | one folder per conversation with the store of its agent |
| `users/<id>/` | each person's things: `USER.md`, their assistants' homes (`SOUL.md`, `AGENTS.md`, `memory/`, `skills/`), MCP sign-ins (`pi/mcp-auth.json`), saved secrets (`secrets.vault.json`), the keys of their SSH servers (`known_hosts`) |
| `projects/<id>/` | each project's `project.json`, its memory and its skills |
| `shared/` | skills and data shared by everyone on the host |
| `files/`, `uploads/` | files and pictures sent in conversations |
| `scratch/` | working folders of conversations outside a project |
| `settings.json` | host-wide settings |

Saved secrets are sealed under a master key that is, on a Mac, one item in your login Keychain: a generic password
with the service `gooko.vault` and the account `master-key-v1` (`src/vault/master-key.ts`). `GOOKO_VAULT_KEY` or
`GOOKO_VAULT_KEY_FILE` (below) put it elsewhere. Without the key, saved secrets cannot be opened.

The dedicated browser keeps one Chrome profile per person in
`~/Library/Application Support/CuaDriver/BrowserProfiles/<id>` (`src/browser-control.ts`).

## Uninstall the app

1. In the app: Settings → Computer & devices → Advanced → **Remove background service**. It stops the service, removes its LaunchAgent
   (`~/Library/LaunchAgents/com.yikzero.gooko.server.plist`) and the copy of the server in `~/.gooko/server/`, and
   keeps your data. The label comes from `apps/desktop/electron/identity.json`.
2. Quit Gooko and move it from Applications to the Trash.
3. To delete your data as well: `rm -rf ~/.gooko`, and the Keychain item:
   `security delete-generic-password -s gooko.vault -a master-key-v1` (repeat with `master-key-v2` and so on if you
   rotated the key). Delete the key only together with the data.

A server installed from a checkout is removed with `scripts/launchd.sh uninstall` (end of this page).

## What Gooko connects to

- **Model providers**, through Gooko's Pi, with the sign-ins you set up, and through the HTTP proxy if you set one.
- **MCP servers** you add.
- **GitHub**, through `git` and `gh`, when you use Git projects and pull request features. A server installed from a
  checkout updates with `git fetch` from the checkout's remote (`docs/update.md`).
- **The desktop app's update feed**: `https://github.com/yikZero/gooko/releases/latest/download/latest.json`
  (`gookoReleaseFeed` in `apps/desktop/package.json`), read by a packaged app 30 seconds after it starts and every
  6 hours while it runs (`apps/desktop/electron/updater.ts`), and the download it names. `GOOKO_RELEASE_FEED` in the
  app's environment replaces the address; set to an empty value, it turns the check off
  (`apps/desktop/electron/public-release.ts`).
- **A server on its own** ([server.md](server.md)) reads `server.json` of the latest release on GitHub when you check for
  updates or start one, and downloads the package it names.
- **Link previews**: when you point at a link in a conversation, the desktop app fetches that page's title, image and
  icon, without cookies and never from a private network address (`apps/desktop/electron/link-preview.ts`).
- **Test connection** in the proxy setting checks `api.anthropic.com`, `api.openai.com`,
  `generativelanguage.googleapis.com` and `github.com` when you press it (`src/proxy-check.ts`).
- **Apple's push service** (`api.push.apple.com`), only if you set up push notifications for the iOS app with an APNs
  key of your own (`node src/cli.ts push setup`, `src/push/`).

Gooko itself has no analytics or crash reporting. It starts its Pi with `PI_SKIP_VERSION_CHECK=1` (`src/home.ts`), so
that Pi does not check for its own updates. What a model provider, an MCP server or a tool an agent runs does on its
own is up to them.

## Environment variables

Settings for the server go in `~/.gooko/server/gooko.env`, one `KEY=value` per line, read when the service starts:
restart it after a change (Settings → Computer & devices → Advanced → Repair background service, or `scripts/launchd.sh restart`).

| Variable | Meaning | Default |
|---|---|---|
| `GOOKO_HTTP_PROXY` | HTTP proxy for model requests; while set, Settings shows it and cannot change it | none (Settings) |
| `GOOKO_PORT` | port of the client API (wss) | `4801` |
| `GOOKO_BIND` | address it listens on, instead of the host setting below; while set, Settings shows it and cannot change it, and pairing does not change it | none: the setting (`127.0.0.1` until you let other devices in; a Linux server: [server.md](server.md#who-can-reach-it)) |
| `GOOKO_IDLE_MINUTES` | a conversation's Pi process is stopped after this long idle | `30` |
| `GOOKO_LONG_TERM_IDLE_MINUTES` | the same for the long-lived conversations of Gooko and the assistants | `65` |
| `GOOKO_MAX_PROCESSES` | Pi processes at once; at the limit the least recently used idle one is stopped | `8` |
| `GOOKO_MAX_RUNNING_SESSIONS` | coding sessions running at once, per person; more wait their turn | `3` |
| `GOOKO_MODEL` | model (`provider/model`) used instead of the one chosen in Settings | none |
| `GOOKO_PUBLIC_URLS` | extra addresses for pairing links, comma-separated (`wss://host:4801`); Settings → Computer & devices → Advanced → Remote access URLs does the same | none |
| `GOOKO_SERVER_FEED` | another feed than the latest release's for a server on its own to update from (`https://…/server.json`) | none |
| `GOOKO_REQUIRE_MOUNT` | a volume that must be mounted before the server starts (code on an external drive); launchd tries again until it is | none |
| `GOOKO_VAULT_KEY` | the vault master key (64 hex digits) instead of the Keychain | none |
| `GOOKO_VAULT_KEY_FILE` | a file holding that key (mode 600; relative to `~/.gooko/server/`) | `server/vault.key` if it exists, else the Keychain |
| `GOOKO_CUA_DRIVER_BIN` | path of `cua-driver` when it is not in `/Applications/CuaDriver.app`, `/opt/homebrew/bin`, `/usr/local/bin` or on `PATH` | none |

`GOOKO_HOME` (default `~/.gooko`) moves all of the above, `gooko.env` included, so it is not read from that file: the
install (`scripts/launchd.sh install`, or the app) writes it into the LaunchAgent from its own environment.

## Install from source

For development, or to run a version that is not released yet. To use Gooko, install the app (top of this page).

### What you need

- A Mac that stays on (the **host**), Apple silicon, macOS 15 or later. Gooko is developed and tested on macOS 26.
- Node.js 24.14 or later and pnpm 12 (`mise install` in the repository sets both up from `mise.toml`).
- Git, and optionally the GitHub CLI (`gh auth login`) for pull request features.
- An account with a model provider Pi supports (Anthropic, OpenAI, Google and others), by subscription or API key.

### 1. Get the code

```bash
git clone https://github.com/yikZero/gooko.git ~/Code/gooko
cd ~/Code/gooko
pnpm install
```

### 2. Network

Gooko connects to model providers and GitHub directly. First-run setup asks about an HTTP proxy only when there is a
reason: macOS's network settings have a proxy turned on (`scutil --proxy`), the server was started with
`HTTPS_PROXY`, `HTTP_PROXY` or `ALL_PROXY` set, or the test message could not reach the provider. The step offers
the system's proxy, another address or none, and Gooko's proxy setting stays empty unless you choose one there.
Without such a reason setup goes straight to the sign-in. Either way the proxy is in Settings → Computer & devices → HTTP
proxy. Once one is set, model requests always go through it, and so do the commands a conversation runs; a switch
under Advanced, off unless you turn it on, sends Gooko's own requests (GitHub checks, updates, push notifications) through
it too.

Set it on the host instead only when you sign in from a terminal before the app is connected (step 3), or the proxy
needs a user and password:

```bash
mkdir -p ~/.gooko/server
echo 'GOOKO_HTTP_PROXY=http://192.168.1.1:7890' >> ~/.gooko/server/gooko.env   # guard: example
```

While that line is there the app shows the address and cannot change it (the switch still works); remove it and
restart the service to manage the proxy in the app.

### 3. Log in to a model provider

Gooko has its own Pi with its own logins in `~/.gooko/pi`, apart from any Pi you use yourself. Log in from the app
(Settings → Models & providers) once it is connected, or now from a terminal:

```bash
node src/cli.ts auth login anthropic     # a browser sign-in; --api-key for an API key, --no-browser to pick another way
node src/cli.ts auth status              # what is signed in, and the provider ids
node src/cli.ts auth logout anthropic
```

If Pi is signed in on this Mac already, `node src/cli.ts auth link-pi` makes Gooko use those sign-ins instead of its
own (`~/.gooko/pi/auth.json` becomes a link to Pi's; signing out in either signs out both). `auth unlink-pi` undoes it.

### 4. Start the server

```bash
scripts/launchd.sh install     # a LaunchAgent: starts at login, restarts after a crash
scripts/launchd.sh status
scripts/launchd.sh logs
```

KeepAlive restarts the server when it exits, but not when `launchctl bootout` unloads it: restart it with
`scripts/launchd.sh restart` (`launchctl kickstart -k`) instead. When the app's own server is unloaded, the desktop app
loads it again the next time it checks it (at start and on the pairing and Settings screens), unless it is
`launchctl disable`d or being installed, removed or updated (installs and the updater hold
`~/.gooko/server/update/update.lock`). A checkout's service is not loaded again by the app: `scripts/launchd.sh install`
does that. To keep the server stopped without uninstalling: `launchctl disable gui/$(id -u)/<label>` and then
`launchctl bootout` it; `launchctl enable` it again before the next install, which cannot load a disabled service.

`pnpm serve` runs it in the foreground instead. Settings for the service go in `~/.gooko/server/gooko.env`
(`KEY=value` lines; see Environment variables above).

A packaged app (`pnpm desktop:package`) carries the server, its own Node and Pi's search tools: on a Mac where no
server runs, **Get started → Install** sets that copy up as the background service, with no
checkout, Node or pnpm. It copies `Gooko Server.app` to `~/.gooko/server/` and writes the same LaunchAgent; Settings
→ Computer & devices → Advanced → Remove background service takes it away again (the data stays), and Repair background service
there installs it again. A service installed from a checkout is never touched by the app.

The first time the owner connects on the host, the app walks through what is still missing: Apple's command line
tools (git), the network (only when a proxy seems needed), a model sign-in and a test message. Anything skipped
stays in Settings → General.

### 5. Connect the apps

- **Desktop app on the host**: `pnpm desktop:dev` (or a packaged build, `pnpm desktop:package`), then choose
  **Get started**.
- **Other devices**: type the 6-digit pairing code the host shows, or scan its QR code with the phone. The desktop app
  shows both (Settings → Computer & devices → Pair new device); in a terminal on the host:

  ```bash
  node src/cli.ts pair
  ```

  A Mac on the same network is found by itself while its code can be used; for any other host, type the address shown
  with the code too. A code works once, within 10 minutes. The command also prints a pairing link, which does the same
  without typing.

  A new install listens on the host alone (`127.0.0.1`), so nothing else on the network can reach it until you want
  another device to. Making a pairing code for another device (either way above, or inviting a member) turns on the
  host setting `listenOnNetwork` (`~/.gooko/settings.json`), and the server then listens on every interface, at once
  and without dropping the apps already connected. The host's own app ("Get started") does not turn it on. Turn it
  off again in Settings → Computer & devices (Allow other devices to connect) to keep the server to the host; devices paired before can't connect while it
  is off. Settings that do not say, or that do not read, keep the server to the host too. `GOOKO_BIND` in `gooko.env`
  overrides the setting; when it keeps the server on `127.0.0.1`, a pairing code is refused with that reason unless a
  remote access URL (below) leads to the host.

  Devices outside your LAN need a private network to the host. A mesh VPN address in `100.64.0.0/10` (the range most
  mesh VPNs hand out) is found by itself: new pairing links carry it, and a device paired before learns it the next time it connects. Any
  other way in (a WireGuard address, a tunnel, your own domain) goes in Settings → Computer & devices → Advanced → Remote
  access URLs.
- **iPhone**: build it yourself, see `apps/ios/README.md`.

### When something is wrong

```bash
node src/cli.ts doctor            # what is healthy and what is not, each with what to do
node src/cli.ts doctor --export diagnostics.json
```

The export is one file to share when asking for help: no keys, sign-ins, addresses or folder names, and only the
problem lines of the log (read it before you share it). The app shows the same checks in Settings → Updates & about
→ System status, and **Export diagnostics** there writes the same file. The optional tools (the GitHub CLI and
whether it is signed in, agent-browser, agent-device, cua-driver, a browser it can use, ffmpeg) have a line each, marked `--`:
a missing one says which feature is off and how to get it, and never makes `doctor` fail.
The terminal's view can differ from the service's (its `PATH`, its environment); the app's is the service's.

### Updating

`node src/cli.ts update --by 03:00` pulls the latest `main` beside the running install, checks it, waits until no
conversation is running (at the latest 03:00), switches over and rolls back if the new version does not come up.
See `docs/update.md`.

### Uninstall

```bash
scripts/launchd.sh uninstall
```

Your data stays in `~/.gooko` (conversations, memory, settings, logins); delete it yourself if you want it gone.
