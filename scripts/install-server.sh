#!/bin/sh
# Installs or repairs the Gooko server on a Linux machine of its own (docs/server.md), as the account that runs this:
#   curl -fsSL https://github.com/yikZero/gooko/releases/latest/download/install-server.sh | sh
# Downloads the package for this machine, checks its SHA-256, and lets its own `gooko-server service install` put it in
# ~/.gooko/server/release and start it with systemd. No root. The server listens on this machine alone until you pair a
# device.
# Env: GOOKO_VERSION=v1.2.3 (another release than the latest), GOOKO_PACKAGE=<file.tar.gz> (a package already here).
set -eu

# In a function, called on the last line: a download that breaks off runs nothing.
main() {
  releases="https://github.com/yikZero/gooko/releases"
  say() { printf '%s\n' "$*" >&2; }
  fail() { say "error: $*"; exit 1; }
  need() { command -v "$1" >/dev/null 2>&1 || fail "$1 is needed; install the package $2 first"; }

  [ "$(uname -s)" = Linux ] || fail "this installs the server on Linux; on a Mac it comes with the Gooko app"
  case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) fail "there is no Gooko server for $(uname -m), only for x86-64 and ARM64" ;;
  esac
  # The bundled Node needs glibc: Alpine and other musl systems cannot run it.
  if ! getconf GNU_LIBC_VERSION >/dev/null 2>&1; then
    fail "the Gooko server needs a Linux with glibc (Debian, Ubuntu, Fedora…), not musl (Alpine)"
  fi
  need tar tar
  need sha256sum coreutils
  need flock util-linux
  command -v git >/dev/null 2>&1 || say "note: git is not installed; Gooko runs without it, but can version nothing and add no Git project"

  # Not in /tmp: servers often mount it so that nothing in it can run.
  state="${GOOKO_HOME:-$HOME/.gooko}/server"
  (umask 077 && mkdir -p "$state")
  tmp="$(mktemp -d "$state/install.XXXXXX")"
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 130' INT TERM

  if [ -n "${GOOKO_PACKAGE:-}" ]; then
    package="$GOOKO_PACKAGE"
  else
    need curl curl
    name="gooko-server-linux-$arch.tar.gz"
    if [ -n "${GOOKO_VERSION:-}" ]; then from="$releases/download/$GOOKO_VERSION"; else from="$releases/latest/download"; fi
    package="$tmp/$name"
    say "Downloading $from/$name"
    for file in "$name" "$name.sha256"; do
      curl --fail --location --proto '=https' --retry 3 --progress-bar --output "$tmp/$file" "$from/$file" || fail "couldn't download $from/$file"
    done
    (cd "$tmp" && sha256sum --check --status "$name.sha256") || fail "the package does not match its SHA-256; try again"
  fi
  tar -xzf "$package" -C "$tmp" --no-same-owner
  [ -x "$tmp/gooko-server/gooko-server" ] || fail "$package is not a Gooko server package"
  "$tmp/gooko-server/gooko-server" service install
}

main "$@"
