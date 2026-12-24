# The server on its own

Gooko's server runs without the desktop app on a Linux machine that stays on: a home server, a workstation or a VPS.
Your Mac and iPhone connect to it as they do to a host Mac. On a Mac the server comes with the app instead
([install.md](install.md)).

Agents have **full access** to the account the server runs as: its files, commands and logins ([SECURITY.md](../SECURITY.md)).
Give it an account of its own, or a machine whose contents you are willing to let an agent act on.

## Install

You need x86-64 or ARM64, a distribution with glibc and systemd (Debian 12, Ubuntu 22.04, Fedora or later; not Alpine),
and `curl`, `tar` and `flock` (util-linux). Git is wanted for coding sessions. As the account the server is to run as,
not root:

```bash
curl -fsSL https://github.com/yikZero/gooko/releases/latest/download/install-server.sh | sh
```

It downloads the package for the machine from the release, checks its SHA-256, puts it in `~/.gooko/server/release` and
starts it as a systemd user service. The package holds the server, its Node and Pi's search tools; nothing is
installed system-wide, and `~/.local/bin/gooko-server` links to its command. `GOOKO_VERSION=v1.2.3` in front of `sh`
installs that release, and `GOOKO_PACKAGE=<file>` a package already on the machine.

A user service stops at logout unless its account lingers. The installer turns that on, or says the one command an
administrator has to run (`sudo loginctl enable-linger <account>`).

Then sign in to a model provider, here or later in the app, and pair a device:

```bash
gooko-server auth login anthropic   # --api-key for a key
gooko-server pair                   # 6 digits and an address to type in the desktop app or on the iPhone
```

In the desktop app that is **Connect to another computer**. The code works once, within 10 minutes, and five wrong tries
end it. The command also prints a pairing link, which does the same without typing.

## Who can reach it

A new server listens on its own machine alone (`127.0.0.1:4801`). It never opens every address by itself, since the
machine may be on the public internet:

- **With a mesh VPN** (an address in `100.64.0.0/10`, as Tailscale gives out), `gooko-server pair` opens that address
  and shows it with the code. Nothing else to do.
- **On a private network**, choose the address first: `gooko-server listen 192.168.1.20`, then `gooko-server pair`.
- **Through an SSH tunnel**, the server stays closed. On your Mac `ssh -N -L 14801:127.0.0.1:4801 <server>`, and on the
  server `gooko-server pair --url wss://127.0.0.1:14801`.
- **Every address**: `gooko-server listen all`. Each device still needs a pairing, but do not put the port on the public
  internet.

`gooko-server listen` says where it listens, `gooko-server listen local` closes it again, and Settings → Computer &
devices → Allow other devices to connect does the same from a paired device. An address that is missing when the
machine boots (a VPN that starts later) is tried again until it is there. Clients pin the server's own certificate, so a
reverse proxy in front of it must pass TLS through, not end it.

## Look after it

```bash
gooko-server doctor                 # what is healthy and what is not, each with what to do
gooko-server service status         # also: restart [--no-block], logs [<lines>] [-f]
gooko-server update                 # to the newest release, when no conversation is running
gooko-server devices                # and: revoke <id>
```

**Update** beside the server in Settings → Updates & about updates it from a paired device. Either way the new
release is downloaded beside the running one, checked, started once on a copy of the data, and switched to; when it does not come up, the
release before is put back ([update.md](update.md#the-standalone-server)). Running the installer again repairs an install.

Settings go in `~/.gooko/server/gooko.env`, one `KEY=value` per line
([the variables](install.md#environment-variables)); `gooko-server service restart` applies them. The data is in `~/.gooko`, as
[on a Mac](install.md#where-your-data-lives). The master key of saved secrets is a file, `~/.gooko/server/vault.key`: back it
up apart from the data, or give the key in the environment.

To remove it: `gooko-server service uninstall`, then `rm -rf ~/.gooko` to delete the program and your data as well.

## What differs from a Mac

Conversations, memory, projects, worktrees, routines, push notifications and the apps work the same. The rest needs tools
of its own, found on the `PATH` of your login shell once the server restarts; `gooko-server doctor` has a line for most:

| Feature | Needs on Linux |
|---|---|
| Pull request follow-up | `gh`, signed in |
| Video in conversations, pictures for assistants | `ffmpeg` |
| HEIC photos from an iPhone | `heif-dec` or `heif-convert` (`libheif-examples`) |
| Browser and computer control | [cua-driver](https://cua.ai/docs/cua-driver) and a desktop session |

Keeping the computer awake, the Keychain and iOS simulators are a Mac's.

## In a container, or under another supervisor

There is no image to pull. `gooko-server run` is the server in the foreground: unpack `gooko-server-linux-<arch>.tar.gz`
from the release and run it as an account that is not root, with `~/.gooko` on a volume:

```dockerfile
FROM debian:12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git && useradd -m agent
ADD gooko-server-linux-x64.tar.gz /opt/
RUN ln -s /opt/gooko-server/gooko-server /usr/local/bin/gooko-server
USER agent
# Inside the container only: what is published decides who reaches it.
ENV GOOKO_BIND=0.0.0.0
VOLUME /home/agent/.gooko
CMD ["gooko-server", "run"]
```

Publish the port where only your devices reach it (`docker run --init -p 192.168.1.20:4801:4801 …`), and pair with that
address: `docker exec <container> gooko-server pair --url wss://192.168.1.20:4801`. Update by building with the newer
package. A supervisor that runs an unpacked package and starts it again when it exits can set
`GOOKO_SERVICE_RESTART=signal`: then `gooko-server update` works there too.
