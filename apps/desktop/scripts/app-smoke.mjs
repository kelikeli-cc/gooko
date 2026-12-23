#!/usr/bin/env node
// Boots the server inside a packaged Gooko.app the way its LaunchAgent does (the launcher, the bundled Node, nothing
// from this shell's environment but HOME) on an empty temp home, and requires it to report its release.json's
// release. Then checks Pi's command line and search tools from the bundle, and that the app carries the licenses of
// what it ships. CI runs it after packaging.
//   node scripts/app-smoke.mjs [out/Gooko-darwin-arm64/Gooko.app]
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { liveStatus } from "../../../src/update/system.ts";
import { NOTICES_FILE } from "./third-party-notices.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const app = resolve(process.argv[2] ?? join(root, "out", "Gooko-darwin-arm64", "Gooko.app"));
const helper = join(app, "Contents", "Helpers", "Gooko Server.app");
const launcher = join(helper, "Contents", "MacOS", "gooko-server");
const server = join(helper, "Contents", "Resources", "server");
const node = join(helper, "Contents", "Resources", "node");
const bin = join(helper, "Contents", "Resources", "bin");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const release = JSON.parse(readFileSync(join(server, "release.json"), "utf8"));
const expected = `${release.version}+${release.build}`;
execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });

// The licenses of what the app ships (scripts/package.mjs), and the server's tools' own beside them.
for (const file of [
  join(app, "Contents", "Resources", NOTICES_FILE),
  join(app, "Contents", "Resources", "LICENSE.electron.txt"),
  join(app, "Contents", "Resources", "LICENSES.chromium.html"),
  join(helper, "Contents", "Resources", "licenses", "node.txt"),
]) {
  if (!(statSync(file, { throwIfNoEntry: false })?.size > 0)) throw new Error(`${file} is missing or empty`);
}
const notices = readFileSync(join(app, "Contents", "Resources", NOTICES_FILE), "utf8");
for (const name of ["Electron", "Node.js", "ripgrep", "@earendil-works/pi-coding-agent", "react", "affectUI", "models.dev"]) {
  if (!notices.includes(`\n${name} `)) throw new Error(`${NOTICES_FILE} has no entry for ${name}`);
}

// The macOS the app says it needs is the one its helper and the helper's launcher need too, no newer (a launcher built
// without a target would need the macOS it was built on).
const plistValue = (plist, key) => {
  try {
    return execFileSync("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", plist], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "none";
  }
};
const minMacos = plistValue(join(app, "Contents", "Info.plist"), "LSMinimumSystemVersion");
const helperMin = plistValue(join(helper, "Contents", "Info.plist"), "LSMinimumSystemVersion");
const launcherMin = /minos ([\d.]+)/.exec(execFileSync("/usr/bin/vtool", ["-show-build", launcher], { encoding: "utf8" }))?.[1];
const newer = (a, b) => a.localeCompare(b, "en", { numeric: true }) > 0;
if (!/^\d+(?:\.\d+)*$/.test(minMacos) || helperMin !== minMacos || !launcherMin || newer(launcherMin, minMacos)) {
  throw new Error(`minimum macOS: app ${minMacos}, helper ${helperMin}, launcher ${launcherMin ?? "unknown"}`);
}
// The server sends Apple Events (an assistant's osascript): macOS asks the person under the helper's name, with this.
if (plistValue(join(helper, "Contents", "Info.plist"), "NSAppleEventsUsageDescription") === "none") {
  throw new Error("the helper's Info.plist has no NSAppleEventsUsageDescription");
}
// The same for Reminders and Calendar, which macOS refuses without asking when the words are missing. The program that
// reaches them says what macOS allows; that asks for nothing.
for (const key of ["NSCalendarsFullAccessUsageDescription", "NSRemindersFullAccessUsageDescription"]) {
  if (plistValue(join(helper, "Contents", "Info.plist"), key) === "none") throw new Error(`the helper's Info.plist has no ${key}`);
}
const macApps = JSON.parse(
  execFileSync(join(helper, "Contents", "MacOS", "gooko-mac-apps"), ["access"], {
    input: JSON.stringify({ app: "calendar" }),
    encoding: "utf8",
    timeout: 30_000,
  }),
);
if (typeof macApps.data?.access !== "string") throw new Error(`gooko-mac-apps answered ${JSON.stringify(macApps)}`);

const port = await new Promise((done, fail) => {
  const probe = createServer();
  probe.once("error", fail);
  probe.listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => done(port));
  });
});
const home = mkdtempSync(join(tmpdir(), "gooko-app-smoke-"));
writeFileSync(join(home, "gooko.env"), "");
const env = {
  HOME: process.env.HOME,
  PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
  GOOKO_HOME: home,
  GOOKO_PORT: String(port),
  GOOKO_BIND: "127.0.0.1",
  GOOKO_SMOKE: "1",
  // Pi's own folder for the command line run below: not the one in this Mac's home.
  PI_CODING_AGENT_DIR: join(home, "pi"),
};
const child = spawn(launcher, [server, join(home, "gooko.env"), node, "src/main.ts"], { cwd: home, env, stdio: ["ignore", "pipe", "pipe"] });
let output = "";
const collect = (chunk) => {
  output = `${output}${chunk}`.slice(-8000);
};
child.stdout.on("data", collect);
child.stderr.on("data", collect);
let exitCode;
const exited = new Promise((done) =>
  child.once("exit", (code) => {
    exitCode = code;
    done(code);
  }),
);

try {
  const deadline = Date.now() + 90_000;
  for (;;) {
    if (exitCode !== undefined) throw new Error(`the server exited (${exitCode}) before it was ready:\n${output}`);
    const status = await liveStatus(join(home, "server")).catch(() => undefined);
    if (status) {
      if (status.release !== expected) throw new Error(`the server reports ${status.release ?? status.commit}, expected ${expected}`);
      break;
    }
    if (Date.now() > deadline) throw new Error(`the server was not ready in 90 s:\n${output}`);
    await sleep(250);
  }
  const run = (file, args) => execFileSync(file, args, { env, encoding: "utf8", timeout: 30_000 }).trim();
  const pi = JSON.parse(readFileSync(join(server, "node_modules", "@earendil-works", "pi-coding-agent", "package.json"), "utf8"));
  const piVersion = run(node, [join(server, "node_modules", "@earendil-works", "pi-coding-agent", pi.bin.pi), "--version"]);
  console.log(`ready as ${expected}; Pi ${piVersion}; ${run(join(bin, "rg"), ["--version"]).split("\n")[0]}; ${run(join(bin, "fd"), ["--version"])}`);
} finally {
  if (exitCode === undefined) {
    child.kill("SIGTERM");
    await Promise.race([exited, sleep(20_000).then(() => child.kill("SIGKILL"))]);
  }
  rmSync(home, { recursive: true, force: true });
}
