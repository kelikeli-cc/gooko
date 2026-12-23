import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { computerControlScript } from "../apps/desktop/electron/os-bridge.ts";
import { controlSteps } from "../apps/desktop/src/views/settings/controlSetup.ts";
import { ComputerController } from "../src/computer-control.ts";
import { CuaDaemonKeeper } from "../src/cua-daemon.ts";
import { LeaseManager } from "../src/lease.ts";
import type { AutomationStatusResponse } from "../src/protocol.ts";
import { CUA_DRIVER_INSTALL } from "../src/shared/cua-driver.ts";
import { scratch } from "./helpers.ts";

type Status = Pick<AutomationStatusResponse, "browser" | "computer"> & { host: { platform: string } };
const scopes = { main: true, session: true, run: true };
const status = (browser: Partial<Status["browser"]> = {}, computer: Partial<Status["computer"]> = {}): Status => ({
  host: { platform: "darwin" },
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
  // It would not start: its error is shown, nobody is sent to switches that may be on. A permission known to be off stays.
  assert.deepEqual(left(status({}, { installed: true, error: "timed out" })), []);
  assert.deepEqual(left(status({}, { installed: true, error: "timed out", accessibility: false })), ["permissions"]);
  // An older server only says the browser is not usable.
  const older = status({}, { installed: true, accessibility: true, screenRecording: true });
  const { chrome: _, ...browser } = older.browser;
  assert.deepEqual(left({ ...older, browser }), ["chrome"]);
  assert.deepEqual(controlSteps({ ...status(), host: { platform: "linux" } }), []);
  // Only what is switched on is asked for.
  const off = { settings: { enabled: false, scopes } };
  assert.deepEqual(left(status({}, off)), ["driver"]);
  assert.deepEqual(controlSteps(status(off, off)), []);
});

/** A driver as far as the status asks: its permissions, and an MCP server that has them too. */
function driver(bin: string, granted: boolean | "unknown"): void {
  writeFileSync(
    bin,
    `#!${process.execPath}
const permissions = JSON.stringify({ accessibility: true, screen_recording: ${granted} });
if (process.argv[2] === "permissions" && ${granted === "unknown"}) process.exit(1);
if (process.argv[2] === "permissions") { console.log(permissions); process.exit(0); }
if (process.argv[2] === "manifest") { console.log(JSON.stringify({ mcp_invocation: { args: ["mcp"] } })); process.exit(0); }
require("node:fs").writeFileSync(${JSON.stringify(`${bin}.connected`)}, "");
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
      // The policy comes before the connection.
      assert.equal(existsSync(`${path}.connected`), false);
      ensured.push(path);
      return ensured.length === 1 ? "the old daemon did not stop" : "ok";
    }, 20),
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

  // Its files are only landing: it cannot say yet.
  driver(bin, "unknown");
  assert.equal((await computer.status()).connected, false);
  driver(bin, false);
  const waiting = await computer.status();
  assert.deepEqual([waiting.installed, waiting.accessibility, waiting.screenRecording, waiting.connected], [true, true, false, false]);
  // A tool or the sign-in window asked for meanwhile does not break into the guide either.
  assert.equal((await computer.driverCall("b1", "click", {}, scratch("control-setup-evidence"))).code, "CUA_SETTING_UP");
  assert.deepEqual(ensured, []);
  // Conversations started without the tools hear of it, once.
  assert.equal(arrived, 1);

  driver(bin, true);
  const ready = await computer.status();
  assert.deepEqual([ready.connected, ready.screenRecording], [true, true]);
  await computer.status();
  assert.deepEqual(ensured, [bin]);
  // What went wrong with the daemon is tried again, what went well is not.
  rmSync(`${bin}.connected`);
  await new Promise((resolve) => setTimeout(resolve, 40));
  await computer.status();
  await new Promise((resolve) => setTimeout(resolve, 40));
  await computer.status();
  assert.deepEqual(ensured, [bin, bin]);
  assert.equal(arrived, 1);
  rmSync(bin);
});

test("the installer in Terminal is a valid script, and a failed download ends it as one", () => {
  const checked = spawnSync("/bin/bash", ["-n"], { input: computerControlScript(), encoding: "utf8" });
  assert.equal(checked.status, 0, checked.stderr);
  const offline = spawnSync("/bin/bash", ["-c", `curl() { return 6; }; ${CUA_DRIVER_INSTALL.split(" && /Applications")[0]}`]);
  assert.notEqual(offline.status, 0);
});
