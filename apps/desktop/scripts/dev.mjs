// Unified desktop dev runner: starts Vite HMR on :5199, launches Electron pointed at GOOKO_DEV_URL,
// and rebuilds dist-electron/ then restarts only the Electron process when files under electron/ change.
import { spawn } from "node:child_process";
import { watch } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildElectron } from "./build-electron.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.GOOKO_DEV_PORT ?? 5199);
const devUrl = `http://localhost:${port}`;
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

const vite = spawn(npx, ["vite", "--port", String(port), "--strictPort"], {
  cwd: root,
  stdio: "inherit",
});

let electron = null;
let restarting = false;
let shuttingDown = false;
let restartTimer = null;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (restartTimer) clearTimeout(restartTimer);
  try {
    watcher.close();
  } catch {}
  if (electron && electron.exitCode === null) electron.kill("SIGTERM");
  if (vite.exitCode === null) vite.kill("SIGTERM");
  process.exit(code);
}

vite.on("exit", (code) => {
  if (!shuttingDown) shutdown(code ?? 1);
});

async function waitForServer(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (shuttingDown) return false;
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

function launchElectron() {
  const child = spawn(npx, ["electron", "."], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, GOOKO_DEV_URL: devUrl },
  });
  electron = child;
  child.on("exit", (code) => {
    if (electron !== child) return;
    electron = null;
    if (restarting) {
      restarting = false;
      if (!shuttingDown) launchElectron();
      return;
    }
    if (!shuttingDown) shutdown(code ?? 0);
  });
}

const watcher = watch(join(root, "electron"), (_event, filename) => {
  if (shuttingDown || !filename || !/\.(?:ts|json)$/.test(filename)) return;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(async () => {
    restartTimer = null;
    try {
      await buildElectron();
    } catch (error) {
      // A file saved half-written: keep the running Electron and wait for the next save.
      console.error(`[desktop:dev] electron/${filename} changed but did not build: ${error instanceof Error ? error.message : error}`);
      return;
    }
    if (shuttingDown) return;
    console.log(`[desktop:dev] electron/${filename} changed — restarting Electron`);
    if (electron && electron.exitCode === null) {
      restarting = true;
      electron.kill("SIGTERM");
    } else {
      launchElectron();
    }
  }, 150);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => shutdown(0));
}

const ready = await waitForServer(devUrl);
if (!ready) {
  console.error(`[desktop:dev] timed out waiting for Vite at ${devUrl}`);
  shutdown(1);
}
await buildElectron();
launchElectron();
