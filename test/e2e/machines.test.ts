// Real Pi E2E for the tools that work on another computer (extensions/machine-tools.ts), with pi-env's daemon as that
// computer: the model gets what the command printed there, and Stop ends the command, not only the turn.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Connection, localDaemon, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { handleMachineDialog } from "../../src/machines/dialog.ts";
import type { Machines } from "../../src/machines/machines.ts";
import { tmpRoot } from "../helpers.ts";
import { realPi } from "./harness.ts";

test("real Pi E2E machines: a command runs on the computer it names, and Stop ends it there", { timeout: 90_000 }, async () => {
  const there = mkdtempSync(join(tmpRoot(), "gooko-e2e-there-"));
  const connection = new Connection({ command: [localDaemon()] });
  const env = new RemoteExecutionEnv({ connection, id: "there", cwd: there });
  const machines = { use: (_user: string, name: string, work: Parameters<Machines["use"]>[2]) => work({ name, env, home: there, platform: process.platform }) };
  const pi = await realPi("machines", [], {
    env: { GOOKO_MACHINES: JSON.stringify(["Laptop"]) },
    hooks: () => ({
      dialog: async (row, method, payload, signal) =>
        method.startsWith("machine_")
          ? await handleMachineDialog({ machines } as { machines: Machines }, row, method, payload as Record<string, unknown>, signal)
          : null,
    }),
  });
  const { host, conv } = pi;
  const ask = (command: string) => `[TOOLJSON:machine_bash:${JSON.stringify({ machine: "Laptop", description: "try", command })}]`;
  try {
    assert.equal((await host.command("p1", conv, { type: "prompt", message: ask("pwd") })).t, "ack");
    await pi.until(() => pi.live("agent_settled").length === 1, "the first turn to end");
    const results = host.history(conv, Number.MAX_SAFE_INTEGER).filter((entry) => entry.kind === "tool_result");
    assert.ok(JSON.stringify(results).includes(there), JSON.stringify(results));

    assert.equal((await host.command("p2", conv, { type: "prompt", message: ask("echo $$ > pid; exec sleep 60") })).t, "ack");
    const file = join(there, "pid");
    const running = async (holds: () => boolean, what: string) => {
      for (let n = 0; !holds(); n++) {
        assert.ok(n < 400, what);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    };
    await running(() => existsSync(file) && readFileSync(file, "utf8") !== "", "the command to start");
    const pid = Number(readFileSync(file, "utf8"));
    assert.equal((await host.command("s1", conv, { type: "abort" })).t, "ack");
    await pi.until(() => pi.live("agent_settled").length === 2, "the turn to stop", 15_000);
    await running(() => {
      try {
        return !process.kill(pid, 0);
      } catch {
        return true;
      }
    }, "the command to end there");
  } finally {
    await pi.close();
    await connection.close();
    rmSync(there, { recursive: true, force: true });
  }
});
