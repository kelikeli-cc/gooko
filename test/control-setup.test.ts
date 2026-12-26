import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type TestContext, test } from "node:test";
import { controlSteps } from "../apps/desktop/src/views/settings/controlSetup.ts";
import { ComputerController } from "../src/computer-control.ts";
import { CuaDaemonKeeper } from "../src/cua-daemon.ts";
import { CuaSetup, type DriverPermissions, hasProtectionOverride, installCuaDriver } from "../src/cua-setup.ts";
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

test("without the driver the page asks for the driver, not for a browser that is there", () => {
  assert.deepEqual(left(status()), ["driver", "permissions"]);
  assert.deepEqual(left(status({ chrome: false })), ["driver", "browser", "permissions"]);
  assert.deepEqual(left(status({}, { installed: true, accessibility: true, screenRecording: false })), ["permissions"]);
  assert.deepEqual(controlSteps(status({}, { installed: true, accessibility: true, screenRecording: true })), []);
  // It would not start: its error is shown, nobody is sent to switches that may be on. A permission known to be off stays.
  assert.deepEqual(left(status({}, { installed: true, error: "timed out" })), []);
  assert.deepEqual(left(status({}, { installed: true, error: "timed out", accessibility: false })), ["permissions"]);
  assert.deepEqual(controlSteps({ ...status(), host: { platform: "linux" } }), []);
  // Only what is switched on is asked for.
  const off = { settings: { enabled: false, scopes } };
  assert.deepEqual(left(status({}, off)), ["driver"]);
  assert.deepEqual(controlSteps(status(off, off)), []);
});

/** A driver as far as the status asks: its permissions, and an MCP server that has them too (and answers `window`). */
function driver(bin: string, granted: boolean | "unknown", window = ""): void {
  writeFileSync(`${bin}.window`, window);
  writeFileSync(
    bin,
    `#!${process.execPath}
const permissions = JSON.stringify({ accessibility: true, screen_recording: ${granted} });
if (process.argv[2] === "permissions" && ${granted === "unknown"}) process.exit(1);
if (process.argv[2] === "permissions") { console.log(permissions); process.exit(0); }
if (process.argv[2] === "manifest") { console.log(JSON.stringify({ mcp_invocation: { args: ["mcp"] } })); process.exit(0); }
require("node:fs").writeFileSync(${JSON.stringify(`${bin}.connected`)}, "");
require("node:fs").appendFileSync(${JSON.stringify(`${bin}.pids`)}, process.pid + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "tools/list" ? { tools: [{ name: "check_permissions", inputSchema: { type: "object" } }] }
    : method === "tools/call" ? { content: [{ type: "text", text: params.name === "get_window_state" ? require("node:fs").readFileSync(${JSON.stringify(`${bin}.window`)}, "utf8") : permissions }] }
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

test("the command to copy is a valid script, and a failed download ends it as one", () => {
  const checked = spawnSync("/bin/bash", ["-n"], { input: CUA_DRIVER_INSTALL, encoding: "utf8" });
  assert.equal(checked.status, 0, checked.stderr);
  const offline = spawnSync("/bin/bash", ["-c", `curl() { return 6; }; ${CUA_DRIVER_INSTALL.split(" && /Applications")[0]}`]);
  assert.notEqual(offline.status, 0);
});

/** A release of one file, and the commands of an install: the download copies it, macOS' own checks pass. */
function release(root: string) {
  const archive = join(root, "release.tar.gz");
  const body = join(root, "body");
  mkdirSync(join(body, "r", "CuaDriver.app"), { recursive: true });
  writeFileSync(join(body, "r", "CuaDriver.app", "it"), "driver");
  assert.equal(spawnSync("/usr/bin/tar", ["-czf", archive, "-C", body, "r"]).status, 0);
  const bytes = readFileSync(archive);
  const ran: string[] = [];
  return {
    ran,
    options: {
      release: {
        url: "https://example.com/release.tar.gz",
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        appPath: "r/CuaDriver.app",
        bundleId: "com.example.driver",
        teamId: "TEAM",
      },
      run: async (file: string, args: readonly string[]) => {
        const name = basename(file);
        ran.push(name);
        if (name === "curl") return copyFileSync(archive, args[args.indexOf("-o") + 1] ?? "");
        // Signed by the driver's maker, not just by anyone.
        if (name === "codesign") return assert.match(args[args.indexOf("-R") + 1] ?? "", /identifier "com\.example\.driver".*subject\.OU\] = "TEAM"/);
        const done = spawnSync(name === "ditto" ? "cp" : name, name === "ditto" ? ["-R", ...args] : [...args], { encoding: "utf8" });
        if (done.status !== 0) throw Object.assign(new Error(done.stderr), { stderr: done.stderr });
      },
    },
  };
}

test("an archive that is not the pinned one is never unpacked, and a failed install leaves nothing in Applications", async () => {
  const root = scratch("cua-install");
  const applications = join(root, "Applications");
  mkdirSync(applications);
  const { options, ran } = release(root);
  const attempt = async (change: object) => {
    const setup = new CuaSetup({
      install: (given) => installCuaDriver({ ...given, ...options, applications, ...change }),
      ask: async () => undefined,
      proxy: () => undefined,
    });
    const done = await setup.install();
    return [done, setup.state?.phase === "failed" ? setup.state.reason : undefined, readdirSync(applications)];
  };
  assert.deepEqual(await attempt({ release: { ...options.release, sha256: "0".repeat(64) } }), [false, "other", []]);
  assert.deepEqual(ran, ["curl"]);
  const failing = (tool: string, error: object) => ({
    run: async (file: string, args: readonly string[]) => {
      if (basename(file) === tool) throw Object.assign(new Error(tool), error);
      return options.run(file, args);
    },
  });
  assert.deepEqual(await attempt(failing("curl", { code: 7 })), [false, "download", []]);
  assert.deepEqual(await attempt(failing("codesign", { code: 3 })), [false, "other", []]);
  assert.deepEqual(await attempt(failing("ditto", { stderr: "ditto: /Applications: Permission denied" })), [false, "permission", []]);
  assert.deepEqual(await attempt({}), [true, undefined, ["CuaDriver.app"]]);
  // One that is there without a driver in it is said before the download, not after every one.
  ran.length = 0;
  assert.deepEqual([await attempt({}), ran], [[false, "other", ["CuaDriver.app"]], []]);
});

test("macOS is asked for the second permission once the first is allowed, and never for two at a time", async () => {
  const asked: boolean[] = [];
  const answers: DriverPermissions[] = [
    { accessibility: false, screenRecording: false },
    { accessibility: false, screenRecording: false },
    { accessibility: true, screenRecording: false },
    { accessibility: true, screenRecording: false },
    { accessibility: true, screenRecording: true },
  ];
  const setup = new CuaSetup({
    install: async () => undefined,
    proxy: () => undefined,
    everyMs: 1,
    ask: async (_bin, prompt = false) => {
      asked.push(prompt);
      return answers.shift();
    },
  });
  const [first, second] = await Promise.all([setup.grant("driver"), setup.grant("driver")]);
  assert.deepEqual(
    [first, second].map((now) => now?.screenRecording),
    [true, true],
  );
  assert.deepEqual(asked, [true, false, false, true, false]);
  assert.equal(setup.granting, false);
});

/** A driver Gooko installs, on a Mac that has allowed it nothing yet: `restart` is what starting its daemon again does. */
function setUp(t: TestContext, name: string, restart: (bin: string) => boolean, addedByHand = false) {
  const bin = join(scratch(name), "cua-driver");
  const before = process.env.GOOKO_CUA_DRIVER_BIN;
  process.env.GOOKO_CUA_DRIVER_BIN = bin;
  const state = { macos: { accessibility: false, screenRecording: false } as DriverPermissions | undefined, restarts: 0 };
  let looked = false;
  const leases = new LeaseManager();
  const app = new CuaSetup({
    install: async () => driver(bin, false),
    ask: async () => state.macos,
    addedByHand: async () => addedByHand,
    proxy: () => undefined,
  });
  const computer = new ComputerController(leases, undefined, undefined, {
    app,
    daemon: {
      has: () => looked,
      forget: () => undefined,
      ready: async () => {
        looked = true;
      },
      restart: async (path) => {
        state.restarts += 1;
        return restart(path);
      },
    },
  });
  t.after(async () => {
    await computer.stop();
    if (before === undefined) delete process.env.GOOKO_CUA_DRIVER_BIN;
    else process.env.GOOKO_CUA_DRIVER_BIN = before;
    rmSync(bin, { force: true });
  });
  const evidence = scratch(`${name}-evidence`);
  const install = async () => {
    computer.install();
    await app.install();
    await new Promise((resolve) => setImmediate(resolve));
  };
  const use = async () => {
    const { ok, code, reason } = await computer.callTool("c1", "list_windows", {}, evidence);
    return ok ? "ok" : (reason ?? code);
  };
  return { bin, state, leases, computer, evidence, install, use };
}
const ALLOWED: DriverPermissions = { accessibility: true, screenRecording: true };
const running = (bin: string) =>
  readFileSync(`${bin}.pids`, "utf8")
    .trim()
    .split("\n")
    .filter((pid) => {
      try {
        return process.kill(Number(pid), 0);
      } catch {
        return false;
      }
    }).length;

test("installed by Gooko: the browser works at once, apps wait for the permissions, then the daemon starts again and one connection is left", async (t) => {
  const { bin, state, computer, evidence, install, use } = setUp(t, "control-own-install", (path) => {
    driver(path, true);
    return true;
  });
  await install();
  assert.equal((await computer.driverCall("browser:u", "browser_navigate", {}, evidence)).ok, true);
  assert.equal(await use(), "app_control_not_allowed");
  // Allowed in System Settings with no page open: the next call finds out.
  state.macos = ALLOWED;
  assert.deepEqual([await use(), await use(), state.restarts], ["ok", "ok", 1]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(running(bin), 1);
  const now = await computer.status();
  assert.deepEqual([now.accessibility, now.screenRecording, now.connected], [true, true, true]);
});

test("the daemon is not started again under a browser another conversation is using", async (t) => {
  const { state, leases, install, use } = setUp(t, "control-browser-busy", (path) => {
    driver(path, true);
    return true;
  });
  await install();
  state.macos = ALLOWED;
  leases.acquire("browser:u", "c2");
  assert.deepEqual([await use(), state.restarts], ["CUA_SETTING_UP", 0]);
  leases.release("browser:u", "c2");
  // Its own browser does not hold it up: it would wait for itself.
  leases.acquire("browser:u", "c1");
  assert.deepEqual([await use(), state.restarts], ["ok", 1]);
});

test("a daemon that is not Gooko's and does not know of the permissions is said to be so, one that has them is used as it is", async (t) => {
  const { bin, state, install, use } = setUp(t, "control-foreign", () => false);
  await install();
  state.macos = ALLOWED;
  assert.deepEqual([await use(), await use(), state.restarts], ["CUA_SETTING_UP", "CUA_SETTING_UP", 1]);
  // An older driver cannot be asked the new way: what its daemon says is enough.
  state.macos = undefined;
  driver(bin, true);
  assert.deepEqual([await use(), state.restarts], ["ok", 1]);
});

test("from macOS 27.3 on the person adds the driver by hand", async (t) => {
  assert.deepEqual(["26.5", "27.2.1", "27.3", "27.10", "28.0"].map(hasProtectionOverride), [false, false, true, true, true]);
  const { computer, install } = setUp(t, "control-by-hand", () => true, true);
  await install();
  assert.equal((await computer.status()).setup?.addByHand, true);
});

test("an app macOS does not let the driver use: no other way in is tried until a window can be read again", async (t) => {
  const { bin, state, leases, computer, evidence, install } = setUp(t, "control-chosen-apps", () => true);
  await install();
  state.macos = ALLOWED;
  driver(bin, true, "degraded_reason: ax_window_unresolved: reading AXWindows failed with AXError -25211 (kAXErrorAPIDisabled)");
  const call = async (tool: string, conversation = "c1") => {
    const { ok, code } = await computer.callTool(conversation, tool, { pid: 2, window_id: 1 }, evidence);
    return ok ? "ok" : code;
  };
  assert.equal(await call("get_window_state"), "APP_NOT_ALLOWED");
  assert.deepEqual([await call("get_desktop_state"), await call("bring_to_front"), await call("list_windows")], ["APP_NOT_ALLOWED", "APP_NOT_ALLOWED", "ok"]);
  // Another conversation may be at an app that is allowed.
  leases.release("computer", "c1");
  assert.equal(await call("get_desktop_state", "c2"), "ok");
  leases.release("computer", "c2");
  driver(bin, true, "window_id=1 pid=2 elements=12");
  assert.deepEqual([await call("get_window_state"), await call("get_desktop_state")], ["ok", "ok"]);
});
