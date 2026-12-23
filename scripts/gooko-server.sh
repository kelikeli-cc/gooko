#!/bin/sh
# `gooko-server`, the command of the standalone server's package (scripts/server-package.mjs puts it at the package's
# top; docs/server.md). `run` is the server itself, in the foreground: what the systemd service starts, and what a
# container or another supervisor runs. Everything else is src/cli.ts.
set -eu
self="$0"
# ~/.local/bin/gooko-server is a link to it.
while [ -h "$self" ]; do
  target="$(readlink "$self")"
  case "$target" in
    /*) self="$target" ;;
    *) self="$(dirname "$self")/$target" ;;
  esac
done
root="$(cd "$(dirname "$self")" && pwd -P)"
# The same settings for the server and for a command about it: its port, its proxy, where it listens.
env_file="${GOOKO_HOME:-$HOME/.gooko}/server/gooko.env"
if [ -f "$env_file" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$env_file"
  set +a
fi
if [ "${1:-}" != "run" ]; then
  exec "$root/node" "$root/server/src/cli.ts" "$@"
fi
# rg and fd, which Pi's tools use.
PATH="$root/bin:${PATH:-/usr/local/bin:/usr/bin:/bin}"
export PATH
cd "$root/server"
exec "$root/node" src/main.ts
