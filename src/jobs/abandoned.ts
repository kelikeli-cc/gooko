// Commands the bash tool of an agent was running when the agent was killed: each has a process group of its own
// (extensions/bash-to-background.ts), so it lives on with nobody to read it. One the server took over is a job and stays.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { exitPath, killCommand, readExit, recordPath } from "./command.ts";

/** Ends the commands of this folder of logs that run and have no record. Only while no agent of the conversation is at work. */
export function endAbandonedCommands(dir: string): void {
  if (!existsSync(dir)) return;
  const logs = readdirSync(dir)
    .filter((name) => name.endsWith(".log"))
    .map((name) => join(dir, name))
    .filter((log) => !existsSync(recordPath(log)) && readExit(log) === undefined);
  if (logs.length === 0) return;
  const processes = execFileSync("ps", ["-ww", "-axo", "pid=,command="], { encoding: "utf8", timeout: 5000, maxBuffer: 64 * 1024 * 1024 }).split("\n");
  for (const log of logs) {
    const pid = Number.parseInt(processes.find((line) => line.trimEnd().endsWith(` ${exitPath(log)}`)) ?? "", 10);
    if (pid > 1) killCommand(pid);
  }
}
