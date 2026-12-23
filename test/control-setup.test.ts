import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { computerControlScript } from "../apps/desktop/electron/os-bridge.ts";
import { controlSteps } from "../apps/desktop/src/views/settings/controlSetup.ts";
import { ComputerController } from "../src/computer-control.ts";
import { CuaDaemonKeeper } from "../src/cua-daemon.ts";
import { LeaseManager } from "../src/lease.ts";
import type { AutomationStatusResponse } from "../src/protocol.ts";
import { scratch } from "./helpers.ts";

type Status = Pick<AutomationStatusResponse, "browser" | "computer">;
const scopes = { main: true, session: true, run: true };
const status = (browser: Partial<Status["browser"]> = {}, computer: Partial<Status["computer"]> = {}): Status => ({
  browser: { settings: { enabled: true, scopes }, available: false, chrome: true, running: false, profileDir: "", tabCount: 0, ...browser },
  computer: { settings: { enabled: true, scopes }, installed: false, connected: false, toolCount: 0, ...computer },
});
const left = (s: Status) =>
  controlSteps(s)
    .filter((step) => !step.done)
    .map((step) => step.id);

test("without the driver the page asks for the driver, not for a Chrome that is there", () => {
  assert.deepEqual(left(status()), ["driver", "permissions"]);
  assert.deepEqual(left(status({ chrome: false })), ["driver", "permissions", "chrome"]);
  assert.deepEqual(left(status({}, { installed: true, accessibility: true, screenRecording: false })), ["permissions"]);
  assert.deepEqual(controlSteps(status({}, { installed: true, accessibility: true, screenRecording: true })), []);
  // Only what is switched on is asked for.
  const off = { settings: { enabled: false, scopes } };
  assert.deepEqual(left(status({}, off)), ["driver"]);
  assert.deepEqual(controlSteps(status(off, off)), []);
});

/** A driver as far as the status asks: its permissions, and an MCP server that has them too. */
function driver(bin: string, granted: boolean): void {
  writeFileSync(
    bin,
    `#!${process.execPath}
const permissions = JSON.stringify({ accessibility: true, screen_recording: ${granted} });
if (process.argv[2] === "permissions") { console.log(permissions); process.exit(0); }
if (process.argv[2] === "manifest") { console.log(JSON.stringify({ mcp_invocation: { args: ["mcp"] } })); process.exit(0); }
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "tools/list" ? { tools: [{ name: "check_permissions", inputSchema: { type: "object" } }] }
    : method === "tools/call" ? { content: [{ type: "text", text: permissions }] }
    : { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "cua", version: "0.78.0" } };
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
`,
  );
  chmodSync(bin, 0o755);
}

test("a driver installed while Gooko runs: its permission guide is left alone, then its daemon gets the policy before Gooko connects", async (t) => {
  const bin = join(scratch("control-setup"), "cua-driver");
  const before = process.env.GOOKO_CUA_DRIVER_BIN;
  process.env.GOOKO_CUA_DRIVER_BIN = bin;
  const ensured: string[] = [];
  let arrived = 0;
  const computer = new ComputerController(new LeaseManager(), undefined, undefined, {
    daemon: new CuaDaemonKeeper(async (path) => {
      ensured.push(path);
      return "ok";
    }),
    installed: () => {
      arrived += 1;
    },
  });
  t.after(async () => {
    await computer.stop();
    if (before === undefined) delete process.env.GOOKO_CUA_DRIVER_BIN;
    else process.env.GOOKO_CUA_DRIVER_BIN = before;
  });
  assert.equal((await computer.status()).installed, false);

  driver(bin, false);
  const waiting = await computer.status();
  assert.deepEqual([waiting.installed, waiting.accessibility, waiting.screenRecording, waiting.connected], [true, true, false, false]);
  assert.deepEqual(ensured, []);
  // Conversations started without the tools hear of it, once.
  assert.equal(arrived, 1);

  driver(bin, true);
  const ready = await computer.status();
  assert.deepEqual([ready.connected, ready.screenRecording], [true, true]);
  await computer.status();
  assert.deepEqual(ensured, [bin]);
  assert.equal(arrived, 1);
  rmSync(bin);
});

test("what Terminal runs to install the driver is a valid script", () => {
  const checked = spawnSync("/bin/bash", ["-n"], { input: computerControlScript(), encoding: "utf8" });
  assert.equal(checked.status, 0, checked.stderr);
});
