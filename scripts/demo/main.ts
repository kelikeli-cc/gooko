// The demo: Gooko with made-up people, projects and conversations, for screenshots and for looking around without a
// sign-in. Its server, database, repositories, home folder and app window are its own, in one folder (`base`); it never
// reads or writes ~/.gooko, and what it would ask a model or GitHub is answered on this computer (model.ts, gh.mjs).
//   pnpm demo                    # the desktop app, in English; Ctrl-C closes everything
//   pnpm demo --lang zh-CN       # the same story in Chinese
//   pnpm demo --ios              # also the iOS app, in a simulator of its own ("Gooko Demo")
//   pnpm demo --cdp 9333         # the window can be driven from outside, over Chrome's DevTools protocol
//   pnpm demo --clean            # deletes the demo's folder and its simulator
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { WebSocket } from "ws";
import { gookoHome, instanceId } from "../../src/home.ts";
import { PROTOCOL_VERSION } from "../../src/protocol.ts";
import { defaultReaperPorts } from "../../src/reaper.ts";
import { startModel } from "./model.ts";
import { demoPlaces, seedDemo } from "./seed.ts";
import { type DemoLanguage, story } from "./story.ts";

const PORT = 4811;
const SIMULATOR = "Gooko Demo";
const SIMULATOR_TYPE = "iPhone 17 Pro";
const repo = fileURLToPath(new URL("../..", import.meta.url));
const desktop = join(repo, "apps", "desktop");
// The apps show paths: on a Mac the folder is one without the account's name in it.
const base = process.platform === "darwin" ? "/Users/Shared/gooko-demo" : join(homedir(), ".cache", "gooko-demo");

const { values: options } = parseArgs({
  options: {
    lang: { type: "string", default: "en" },
    ios: { type: "boolean", default: false },
    cdp: { type: "string" },
    clean: { type: "boolean", default: false },
  },
});

const fail = (message: string): never => {
  console.error(`demo: ${message}`);
  process.exit(1);
};
/** This computer's own environment, for the tools that belong to it: the build, the app, the simulator. */
const own = { ...process.env };
const simctl = (...args: string[]) => execFileSync("xcrun", ["simctl", ...args], { env: own, encoding: "utf8" }).trim();

/** The demo's simulator, if there is one. */
function simulator(): string | undefined {
  const { devices } = JSON.parse(simctl("list", "devices", "-j")) as { devices: Record<string, { name: string; udid: string }[]> };
  return Object.values(devices)
    .flat()
    .find((device) => device.name === SIMULATOR)?.udid;
}

/** Neither erasing nor deleting is sure to work on a simulator that is on. */
function shutDown(udid: string): void {
  try {
    simctl("shutdown", udid);
  } catch {
    // Off already.
  }
}

if (options.clean) {
  rmSync(base, { recursive: true, force: true });
  if (process.platform === "darwin") {
    let udid: string | undefined;
    try {
      udid = simulator();
    } catch {
      // No Xcode: there was no simulator either.
    }
    if (udid) {
      shutDown(udid);
      simctl("delete", udid);
    }
  }
  console.log("The demo is gone.");
  process.exit(0);
}

if (options.lang !== "en" && options.lang !== "zh-CN") fail(`--lang is en or zh-CN, not ${options.lang}`);
if (options.ios && process.platform !== "darwin") fail("--ios needs a Mac with Xcode");
if (options.cdp !== undefined && !/^\d{4,5}$/.test(options.cdp)) fail(`--cdp is a port, such as 9333, not ${options.cdp}`);
const language = options.lang as DemoLanguage;
const told = story(language);
const root = join(base, language);
const places = demoPlaces(root);
const running = told.sessions.find((session) => session.runs);

/** What the demo's server and the seeding see: the made-up person's home, the demo's `gh`, no sign-ins of this computer. */
const kept = ["LANG", "LC_ALL", "LOGNAME", "SHELL", "TERM", "TMPDIR", "TZ", "USER"].flatMap((name) => (own[name] ? [[name, own[name]]] : []));
const demoEnv: NodeJS.ProcessEnv = {
  ...Object.fromEntries(kept),
  PATH: [places.bin, own.PATH].join(delimiter),
  HOME: places.user,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GOOKO_HOME: places.home,
  GOOKO_PORT: String(PORT),
  GOOKO_BIND: "127.0.0.1",
  GOOKO_PUBLIC_URLS: `wss://127.0.0.1:${PORT}`,
  // Its own key, so that the login Keychain is left alone.
  GOOKO_VAULT_KEY: "0".repeat(64),
};
for (const name of Object.keys(process.env)) if (!(name in demoEnv)) delete process.env[name];
Object.assign(process.env, demoEnv);

const children: ChildProcess[] = [];
const killAll = (pids: readonly (number | undefined)[]) => {
  for (const pid of pids) {
    try {
      if (pid) process.kill(pid, "SIGKILL");
    } catch {}
  }
};
let stopping = false;
const stop = async (code = 0): Promise<void> => {
  if (stopping) return;
  stopping = true;
  // Whole groups: Electron's helpers go with it. Nothing here is worth a clean end.
  killAll(children.map((child) => child.pid && -child.pid));
  // A Pi process and a background command are groups of their own: found by the mark of this demo's server.
  const instance = instanceId(gookoHome({ GOOKO_HOME: places.home }));
  const left = await defaultReaperPorts().listProcesses();
  killAll(left.filter((process) => process.instance === instance).map((process) => process.pid));
  process.exit(code);
};
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void stop());
process.on("uncaughtException", (error) => {
  console.error(error);
  void stop(1);
});

console.log("Making up the data…");
// A demo that still runs holds the port: say so before its folder is taken away from under it.
const modelUrl = await startModel(told, running?.id, PORT + 1).catch(() => fail(`port ${PORT + 1} is taken; is another demo running?`));
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
chmodSync(base, 0o700);
const { token } = await seedDemo(root, told, language, modelUrl);

const log = join(root, "server.log");
const server = spawn("/bin/sh", ["-c", 'exec "$0" src/main.ts > "$1" 2>&1', process.execPath, log], {
  cwd: repo,
  env: demoEnv,
  detached: true,
  stdio: "ignore",
});
children.push(server);
server.on("exit", () => {
  if (stopping) return;
  console.error(readFileSync(log, "utf8").split("\n").slice(-20).join("\n"));
  console.error(`demo: the server stopped (${log})`);
  void stop(1);
});

const credential = join(places.home, "server", "local.json");
for (let i = 0; i < 300 && !existsSync(credential); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));

// One session at work: its message is sent the way an app sends one.
if (running?.runs) {
  const { id, runs } = running;
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(`wss://127.0.0.1:${PORT}/v1/ws`, { rejectUnauthorized: false });
    socket.on("error", reject);
    socket.on("open", () => socket.send(JSON.stringify({ t: "hello", token, platform: "macos", language, protocol: PROTOCOL_VERSION, canNotify: false })));
    socket.on("message", (data: Buffer) => {
      const reply = JSON.parse(data.toString("utf8")) as { t: string; key?: string };
      if (reply.t === "welcome") {
        socket.send(JSON.stringify({ t: "command", key: `demo-${id}`, conversation: id, command: { type: "prompt", message: runs }, language }));
      } else if (reply.t === "ack") {
        socket.close();
        resolve();
      } else if (reply.t === "error") reject(new Error(`the server refused the demo: ${data.toString("utf8")}`));
    });
  });
}

const cli = (...args: string[]) =>
  execFileSync(process.execPath, ["src/cli.ts", ...args], { cwd: repo, env: demoEnv, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const systemLanguage = language === "zh-CN" ? "zh-Hans-CN" : "en-US";

console.log("Building the desktop app…");
execFileSync("pnpm", ["--silent", "--filter", "@gooko/desktop", "build"], { cwd: repo, env: own, stdio: ["ignore", "ignore", "inherit"] });
mkdirSync(places.window, { recursive: true });
writeFileSync(join(places.window, "window-state.json"), JSON.stringify({ width: 1280, height: 800 }));
// The app keeps this computer's own HOME (its Keychain is there); GOOKO_HOME points it at the demo's server.
const appEnv: NodeJS.ProcessEnv = {
  ...own,
  GOOKO_HOME: places.home,
  GOOKO_DEVICE_NAME: language === "zh-CN" ? "小夏的 MacBook" : "Alice’s MacBook",
  GOOKO_RELEASE_FEED: "",
};
delete appEnv.GOOKO_DEV_URL;
const appArgs = [".", `--user-data-dir=${places.window}`, `--lang=${language}`, "-AppleLanguages", `(${systemLanguage})`];
if (options.cdp) appArgs.push(`--remote-debugging-port=${options.cdp}`);
// Chromium's sandbox refuses to start as root, which is who one is in a container.
if (process.getuid?.() === 0) appArgs.push("--no-sandbox");
const app = spawn(join(desktop, "node_modules", ".bin", "electron"), appArgs, { cwd: desktop, env: appEnv, detached: true, stdio: "ignore" });
children.push(app);
app.on("exit", () => void stop());
console.log(`The desktop app is open: choose “${language === "zh-CN" ? "开始使用" : "Get started"}” and it connects to the demo.`);

if (options.ios) {
  console.log("Building the iOS app (a few minutes the first time)…");
  const existing = simulator();
  const udid = existing ?? simctl("create", SIMULATOR, SIMULATOR_TYPE);
  if (existing) {
    // The app in it is paired with the demo before this one, which is gone; its Keychain outlives the app.
    shutDown(existing);
    simctl("erase", existing);
  }
  simctl("boot", udid);
  simctl("bootstatus", udid);
  simctl("spawn", udid, "defaults", "write", "Apple Global Domain", "AppleLanguages", "-array", systemLanguage);
  simctl("spawn", udid, "defaults", "write", "Apple Global Domain", "AppleLocale", language === "zh-CN" ? "zh_CN" : "en_US");
  simctl("status_bar", udid, "override", "--time", "9:41", "--batteryState", "charged", "--batteryLevel", "100", "--cellularBars", "4", "--wifiBars", "3");
  execFileSync(join(repo, "scripts", "ios-sim.sh"), ["--udid", udid], { cwd: repo, env: own, stdio: ["ignore", "ignore", "inherit"] });
  // Made last: a pairing link works for ten minutes.
  simctl("openurl", udid, cli("pair"));
  console.log("The iOS app is open: confirm the pairing in the simulator.");
}
console.log("Ctrl-C closes the demo; pnpm demo --clean deletes it.");
