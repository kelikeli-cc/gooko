// Commands of an agent that was killed (src/jobs/abandoned.ts): each runs in a process group of its own and outlives it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { endAbandonedCommands } from "../src/jobs/abandoned.ts";
import { isAlive, recordPath, wrapperArgs } from "../src/jobs/command.ts";
import { scratch } from "./helpers.ts";

test("going on with a turn ends the command it was cut off in, and leaves background commands and other conversations' alone", async (t) => {
  const root = scratch("abandoned");
  const running = (conversation: string, name: string) => {
    mkdirSync(join(root, conversation), { recursive: true });
    const log = join(root, conversation, `${name}.log`);
    writeFileSync(log, "");
    const child = spawn("/bin/bash", wrapperArgs("sleep 30", log), { detached: true, stdio: "ignore" });
    t.after(() => isAlive(child.pid!) && process.kill(-child.pid!, "SIGKILL"));
    return { log, pid: child.pid!, over: new Promise((resolve) => child.once("exit", resolve)) };
  };
  const [cut, job, other] = [running("c1", "cut"), running("c1", "job"), running("c2", "cut")];
  writeFileSync(recordPath(job.log), "{}");
  endAbandonedCommands(join(root, "c1"));
  await cut.over;
  assert.deepEqual([isAlive(job.pid), isAlive(other.pid)], [true, true]);
  endAbandonedCommands(join(root, "none yet"));
});
