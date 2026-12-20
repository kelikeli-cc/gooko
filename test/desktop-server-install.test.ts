// The desktop app's install of its own server (apps/desktop/electron/server-install.ts) and the protocol check
// (apps/desktop/src/protocolCompat.ts).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { serverCompat } from "../apps/desktop/src/protocolCompat.ts";
import { FALLBACK_PATH } from "../src/login-path.ts";
import { PROTOCOL_VERSION } from "../src/protocol.ts";
import { scratch } from "./helpers.ts";

const require = createRequire(import.meta.url);

test("the LaunchAgent runs the installed copy's launcher, Node and server, with its own tools and a fixed PATH", {
  skip: process.platform !== "darwin",
}, () => {
  const home = scratch("server-install-plist");
  const before = process.env.GOOKO_HOME;
  process.env.GOOKO_HOME = join(home, "a&b");
  try {
    const { plistText } = require("../apps/desktop/electron/server-install.ts");
    const helper = join(home, "a&b", "server", "Gooko Server.app");
    const text: string = plistText(helper);
    const file = join(home, "agent.plist");
    writeFileSync(file, text);
    const plist = JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" }));
    assert.deepEqual(plist.ProgramArguments, [
      `${helper}/Contents/MacOS/gooko-server`,
      `${helper}/Contents/Resources/server`,
      join(home, "a&b", "server", "gooko.env"),
      `${helper}/Contents/Resources/node`,
      "src/main.ts",
    ]);
    assert.equal(plist.EnvironmentVariables.GOOKO_HOME, join(home, "a&b"));
    // The server adds the login shell's PATH when it starts (src/login-path.ts): nothing of this Mac's is written here.
    assert.equal(plist.EnvironmentVariables.PATH, [`${helper}/Contents/Resources/bin`, ...FALLBACK_PATH].join(":"));
  } finally {
    if (before === undefined) delete process.env.GOOKO_HOME;
    else process.env.GOOKO_HOME = before;
  }
});

test("the LaunchAgent's PATH is the copy's bin/ and the fixed fallback the server starts from", () => {
  const { plistText } = require("../apps/desktop/electron/server-install.ts");
  const helper = "/Users/me/.gooko/server/Gooko Server.app";
  const path = /<key>PATH<\/key><string>([^<]*)<\/string>/.exec(plistText(helper))?.[1];
  assert.equal(path, [`${helper}/Contents/Resources/bin`, ...FALLBACK_PATH].join(":"));
});

function helper(path: string, build: number, version = "0.1.0") {
  mkdirSync(join(path, "Contents", "Resources", "server"), { recursive: true });
  writeFileSync(join(path, "Contents", "Resources", "server", "release.json"), JSON.stringify({ version, build }));
  writeFileSync(join(path, "Contents", "Resources", "node"), "");
  return path;
}

test("the app starts its server's update only for a newer build it has not failed with, and not while one runs", {
  skip: process.platform !== "darwin",
}, () => {
  const root = scratch("server-install-sync");
  const saved = { HOME: process.env.HOME, GOOKO_HOME: process.env.GOOKO_HOME, GOOKO_SERVER_HELPER_APP: process.env.GOOKO_SERVER_HELPER_APP };
  // The LaunchAgent's place follows HOME: nothing of this Mac's own is read.
  process.env.HOME = join(root, "user");
  process.env.GOOKO_HOME = join(root, "user", ".gooko");
  try {
    const { failedBefore, plistText, syncServer } = require("../apps/desktop/electron/server-install.ts");
    const server = join(root, "user", ".gooko", "server");
    const installed = helper(join(server, "Gooko Server.app"), 117);
    mkdirSync(join(root, "user", "Library", "LaunchAgents"), { recursive: true });
    const { launchdLabel } = require("../apps/desktop/electron/identity.json");
    writeFileSync(join(root, "user", "Library", "LaunchAgents", `${launchdLabel}.plist`), plistText(installed));
    const app = { isPackaged: false };
    const appJson = join(server, "app.json");
    const bundle = (build: number) => {
      process.env.GOOKO_SERVER_HELPER_APP = helper(join(root, `b${build}`, "Gooko.app", "Contents", "Helpers", "Gooko Server.app"), build);
    };

    bundle(116);
    assert.equal(syncServer(app), undefined);
    assert.ok(!existsSync(appJson), "an older app does not become where updates come from");
    bundle(117);
    assert.equal(syncServer(app), undefined);
    assert.ok(existsSync(appJson));

    const runs = join(server, "update", "runs");
    mkdirSync(runs, { recursive: true });
    const run = (id: string, status: string, failedAt?: string) =>
      writeFileSync(join(runs, `${id}.json`), JSON.stringify({ id, to: "0.1.0+118", status, steps: failedAt ? [{ name: failedAt, ok: false }] : [] }));
    run("20261204T010000-aaaa", "failed", "backup");
    assert.equal(failedBefore("0.1.0+118"), false, "stopped for another reason: tried again");
    run("20261204T020000-bbbb", "failed", "smoke");
    assert.equal(failedBefore("0.1.0+118"), true);
    run("20261204T030000-cccc", "rolled_back", "health");
    assert.equal(failedBefore("0.1.0+118"), true);
    bundle(118);
    assert.equal(syncServer(app), undefined, "a build that failed is not tried again by itself");
    assert.equal(failedBefore("0.1.0+119"), false);

    // An update holds the lock (a second open of a kernel lock conflicts, in this process too).
    bundle(119);
    const lock = openSync(join(server, "update", "update.lock"), constants.O_RDWR | constants.O_CREAT | 0x20, 0o600);
    try {
      assert.equal(syncServer(app), undefined);
    } finally {
      closeSync(lock);
    }
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("the app does not take over its server's updates for an older version, whatever its build", {
  skip: process.platform !== "darwin",
}, () => {
  const root = scratch("server-install-version");
  const saved = { HOME: process.env.HOME, GOOKO_HOME: process.env.GOOKO_HOME, GOOKO_SERVER_HELPER_APP: process.env.GOOKO_SERVER_HELPER_APP };
  process.env.HOME = join(root, "user");
  process.env.GOOKO_HOME = join(root, "user", ".gooko");
  try {
    const { plistText, syncServer } = require("../apps/desktop/electron/server-install.ts");
    const server = join(root, "user", ".gooko", "server");
    const installed = helper(join(server, "Gooko Server.app"), 204, "0.2.0-beta.1");
    mkdirSync(join(root, "user", "Library", "LaunchAgents"), { recursive: true });
    const { launchdLabel } = require("../apps/desktop/electron/identity.json");
    writeFileSync(join(root, "user", "Library", "LaunchAgents", `${launchdLabel}.plist`), plistText(installed));
    // A hotfix of the version before, built later.
    process.env.GOOKO_SERVER_HELPER_APP = helper(join(root, "hotfix", "Gooko.app", "Contents", "Helpers", "Gooko Server.app"), 208, "0.1.2");
    assert.equal(syncServer({ isPackaged: false }), undefined);
    assert.ok(!existsSync(join(server, "app.json")), "an older version does not become where updates come from");
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("a service set up under the launchd label is found as the app's", { skip: process.platform !== "darwin" }, () => {
  const root = scratch("server-install-label");
  const saved = { HOME: process.env.HOME, GOOKO_HOME: process.env.GOOKO_HOME };
  process.env.HOME = join(root, "user");
  process.env.GOOKO_HOME = join(root, "user", ".gooko");
  try {
    const { installedServer, plistText } = require("../apps/desktop/electron/server-install.ts");
    const { plistPath } = require("../apps/desktop/electron/local.ts");
    const identity = require("../apps/desktop/electron/identity.json");
    const agents = join(root, "user", "Library", "LaunchAgents");
    mkdirSync(agents, { recursive: true });
    assert.equal(installedServer(), undefined);
    const current = join(agents, `${identity.launchdLabel}.plist`);
    assert.equal(plistPath(), current, "nothing set up: the current label");

    const installed = helper(join(root, "user", ".gooko", "server", "Gooko Server.app"), 117);
    writeFileSync(current, plistText(installed));
    assert.equal(plistPath(), current);
    assert.deepEqual(installedServer(), { mode: "app", release: { id: "0.1.0+117", version: "0.1.0", build: 117 } });
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

// Stand-ins for launchctl and plutil: `print` answers from a file that says whether the job is loaded, `bootstrap`
// loads it, `print-disabled` prints a file; every call is logged.
function fakeLaunchd(root: string) {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "launchctl"),
    `#!/bin/sh
echo "$*" >> "${root}/calls"
case "$1" in
  print) [ -f "${root}/loaded" ] ;;
  print-disabled) cat "${root}/disabled" 2>/dev/null; exit 0 ;;
  bootstrap) touch "${root}/loaded" ;;
esac
`,
  );
  writeFileSync(join(bin, "plutil"), `#!/bin/sh\ncat "${root}/plist.json"\n`);
  chmodSync(join(bin, "launchctl"), 0o755);
  chmodSync(join(bin, "plutil"), 0o755);
  return {
    bin,
    calls: () => (existsSync(join(root, "calls")) ? readFileSync(join(root, "calls"), "utf8").trim().split("\n") : []),
    setLoaded: (on: boolean) => (on ? writeFileSync(join(root, "loaded"), "") : rmSync(join(root, "loaded"), { force: true })),
    setDisabled: (text: string) => writeFileSync(join(root, "disabled"), text),
    setArgs: (args: string[]) => writeFileSync(join(root, "plist.json"), JSON.stringify({ ProgramArguments: args })),
  };
}

test("the app loads its server again after a bootout, unless it is disabled, a checkout's or being swapped, and not in a loop", async () => {
  const root = scratch("server-install-reload");
  const saved = { HOME: process.env.HOME, GOOKO_HOME: process.env.GOOKO_HOME, PATH: process.env.PATH };
  const launchd = fakeLaunchd(root);
  process.env.HOME = join(root, "user");
  process.env.GOOKO_HOME = join(root, "user", ".gooko");
  process.env.PATH = `${launchd.bin}:${saved.PATH}`;
  try {
    const { registerServerInstallIpc } = require("../apps/desktop/electron/server-install.ts");
    const { launchdLabel } = require("../apps/desktop/electron/identity.json");
    const handlers = new Map<string, (event: unknown) => Promise<unknown>>();
    registerServerInstallIpc({
      ipcMain: { handle: (channel: string, listener: (event: unknown) => Promise<unknown>) => handlers.set(channel, listener) },
      app: { isPackaged: false, on: () => undefined },
      trusted: () => true,
      inspectLocal: async () => ({ running: false, launchdInstalled: true, hasCredential: false, port: 4801 }),
      getWindow: () => undefined,
    });
    const status = () => handlers.get("gooko:localStatus")!({});
    const plist = join(root, "user", "Library", "LaunchAgents", `${launchdLabel}.plist`);
    mkdirSync(join(root, "user", "Library", "LaunchAgents"), { recursive: true });
    const installed = helper(join(root, "user", ".gooko", "server", "Gooko Server.app"), 117);
    writeFileSync(plist, "");
    const bootstraps = () => launchd.calls().filter((call) => call.startsWith("bootstrap"));

    launchd.setArgs([`${installed}/Contents/MacOS/gooko-server`, `${installed}/Contents/Resources/server`]);
    launchd.setLoaded(true);
    await status();
    assert.deepEqual(bootstraps(), [], "loaded: left alone");

    launchd.setLoaded(false);
    launchd.setDisabled(`disabled services = {\n\t"${launchdLabel}" => disabled\n}\n`);
    await status();
    assert.deepEqual(bootstraps(), [], "disabled: left alone");
    launchd.setDisabled(`disabled services = {\n\t"${launchdLabel}" => enabled\n}\n`);

    launchd.setArgs(["/bin/bash", "-c", "exec node src/main.ts"]);
    await status();
    assert.deepEqual(bootstraps(), [], "a checkout's service is the developer's");
    launchd.setArgs([`${installed}/Contents/MacOS/gooko-server`, `${installed}/Contents/Resources/server`]);

    if (process.platform === "darwin") {
      // An install, removal or update holds the update lock (O_EXLOCK is a macOS flag).
      mkdirSync(join(root, "user", ".gooko", "server", "update"), { recursive: true });
      const lock = openSync(join(root, "user", ".gooko", "server", "update", "update.lock"), constants.O_RDWR | constants.O_CREAT | 0x20, 0o600);
      try {
        await status();
        assert.deepEqual(bootstraps(), [], "being swapped: left alone");
      } finally {
        closeSync(lock);
      }
    }

    await status();
    assert.deepEqual(bootstraps(), [`bootstrap gui/${process.getuid!()} ${plist}`]);

    // Unloaded again at once (or the bootstrap did not take): not tried again on every check.
    launchd.setLoaded(false);
    await status();
    await status();
    assert.equal(bootstraps().length, 1);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("the app says which side is older only when it matters", () => {
  assert.equal(serverCompat(undefined), "ok");
  assert.equal(serverCompat({ protocol: PROTOCOL_VERSION } as never), "ok");
  // Servers from before the handshake say no version; those and the ones before one AvatarSpec are too old.
  assert.equal(serverCompat({} as never), "serverOlder");
  assert.equal(serverCompat({ protocol: 2 } as never), "serverOlder");
  assert.equal(serverCompat({ protocol: PROTOCOL_VERSION + 1 } as never), "appOlder");
});
