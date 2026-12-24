// What `ps` and `lsof` tell the reaper on a Mac (src/reaper.ts), read from /proc: this account's processes with the
// environment they were started with, and the TCP ports they listen on. Neither command is needed on the machine.
import { readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ListeningSocket, ProcessEntry } from "./reaper.ts";

const LISTEN = "0A";

/** This account's processes; one that ends while it is read is left out. */
function ownPids(): number[] {
  const uid = process.getuid?.();
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name) && name !== "1")
    .filter((name) => {
      try {
        return statSync(join("/proc", name)).uid === uid;
      } catch {
        return false;
      }
    })
    .map(Number);
}

/** The value of `name` in a process's `environ` (NUL between entries). */
const envValue = (environ: string, name: string) =>
  environ
    .split("\0")
    .find((entry) => entry.startsWith(`${name}=`))
    ?.slice(name.length + 1);

export function linuxProcesses(): ProcessEntry[] {
  const out: ProcessEntry[] = [];
  for (const pid of ownPids()) {
    try {
      const read = (file: string) => readFileSync(join("/proc", String(pid), file), "utf8");
      // `pid (name) state ppid pgrp …`: the name may hold spaces and parentheses.
      const stat = read("stat");
      const [, ppid, pgid] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const environ = read("environ");
      const conversationId = envValue(environ, "GOOKO_CONVERSATION");
      const instance = envValue(environ, "GOOKO_INSTANCE");
      out.push({
        pid,
        ppid: Number(ppid),
        pgid: Number(pgid),
        ...(conversationId ? { conversationId } : {}),
        ...(instance ? { instance } : {}),
        command: read("cmdline").replaceAll("\0", " ").trim().slice(0, 160),
        isUpdater: envValue(environ, "GOOKO_UPDATE_DETACHED") === "1",
      });
    } catch {
      // Ended meanwhile, or one that does not show its environment (set-user-id): not one a conversation left.
    }
  }
  return out;
}

export function linuxListening(): ListeningSocket[] {
  const ports = new Map<string, number>();
  for (const table of ["tcp", "tcp6"]) {
    let text = "";
    try {
      text = readFileSync(join("/proc", "net", table), "utf8");
    } catch {}
    for (const line of text.split("\n").slice(1)) {
      const [, local, , state, , , , , , inode] = line.trim().split(/\s+/);
      if (state === LISTEN && local && inode) ports.set(`socket:[${inode}]`, Number.parseInt(local.slice(local.lastIndexOf(":") + 1), 16));
    }
  }
  const out = new Map<string, ListeningSocket>();
  for (const pid of ownPids()) {
    let fds: string[] = [];
    try {
      fds = readdirSync(join("/proc", String(pid), "fd"));
    } catch {}
    for (const fd of fds) {
      try {
        const port = ports.get(readlinkSync(join("/proc", String(pid), "fd", fd)));
        if (port !== undefined) out.set(`${pid}:${port}`, { pid, port });
      } catch {}
    }
  }
  return [...out.values()];
}
