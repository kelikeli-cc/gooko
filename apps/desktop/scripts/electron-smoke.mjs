#!/usr/bin/env node
// Starts the built main process (dist-electron/main.cjs, from `pnpm build`) in Electron on an empty home and requires
// its window to load Gooko's page with the preload's bridge answering: `window.gooko.state()` goes through the
// sandboxed preload, the IPC handler and its sender check. On a Mac the apps Settings lists must each
// have an icon of their own. Run unpackaged, so the app's server and updater stay idle.
//   node scripts/electron-smoke.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
for (const built of ["dist/index.html", "dist-electron/main.cjs", "dist-electron/preload.cjs"]) {
  if (!existsSync(join(root, built))) throw new Error(`${built} is missing; run \`pnpm --filter @gooko/desktop build\` first`);
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const port = await new Promise((done, fail) => {
  const probe = createServer();
  probe.once("error", fail);
  probe.listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => done(port));
  });
});

const home = mkdtempSync(join(tmpdir(), "gooko-electron-smoke-"));
const electron = createRequire(import.meta.url)("electron");
const env = { ...process.env, HOME: home };
delete env.GOOKO_DEV_URL;
const child = spawn(electron, [`--remote-debugging-port=${port}`, "--remote-allow-origins=*", `--user-data-dir=${join(home, "user-data")}`, root], {
  cwd: root,
  env,
  stdio: ["ignore", "inherit", "inherit"],
});
let exited;
let stopping = false;
const exitedPromise = new Promise((done) => {
  child.on("exit", (code, signal) => {
    if (!stopping) exited = `electron exited early (${signal ?? code})`;
    done();
  });
});

/** Runs an expression in the page over the DevTools protocol and returns its (awaited) value. */
async function evaluate(debuggerUrl, expression) {
  const socket = new WebSocket(debuggerUrl);
  try {
    await new Promise((done, fail) => {
      socket.addEventListener("open", done, { once: true });
      socket.addEventListener("error", () => fail(new Error("could not reach the page's debugger")), { once: true });
    });
    const reply = new Promise((done) => socket.addEventListener("message", (event) => done(JSON.parse(String(event.data))), { once: true }));
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    const { result } = await reply;
    if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result?.result?.value;
  } finally {
    socket.close();
  }
}

const PROBE = `(async () => {
  if (typeof window.gooko?.state !== "function") return "no bridge";
  const outside = await fetch("../package.json").then((res) => res.ok, () => false);
  if (outside) return "the page can read files outside dist/";
  if (${process.platform === "darwin"}) {
    const icons = Object.values(await window.gooko.macAppIcons());
    if (new Set(icons).size !== 3) return "the Mac apps' icons are missing or all the same placeholder";
  }
  const state = await window.gooko.state();
  return typeof state?.status === "string" ? "ok:" + state.status : "no state";
})()`;

let outcome = "the window never appeared";
try {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline && !exited) {
    await sleep(500);
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = pages.find((target) => target.type === "page" && String(target.url).startsWith("file:") && String(target.url).includes("/dist/index.html"));
      if (!page) continue;
      outcome = await evaluate(page.webSocketDebuggerUrl, PROBE);
      if (String(outcome).startsWith("ok:")) break;
    } catch (error) {
      outcome = error instanceof Error ? error.message : String(error);
    }
  }
} finally {
  stopping = true;
  if (child.exitCode === null) child.kill("SIGTERM");
  await Promise.race([exitedPromise, sleep(2000)]);
  rmSync(home, { recursive: true, force: true });
}
if (exited && !String(outcome).startsWith("ok:")) outcome = exited;
if (!String(outcome).startsWith("ok:")) {
  console.error(`electron smoke: ${outcome}`);
  process.exit(1);
}
console.log(`electron smoke: ok (window loaded, bridge answered, status ${String(outcome).slice(3)})`);
