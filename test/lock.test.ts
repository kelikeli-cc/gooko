import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "./helpers.ts";

const LOCK = fileURLToPath(new URL("../src/lock.ts", import.meta.url));
/** A process that takes the lock and holds it for `holdMs`; resolves with "got" or "refused". */
const contender = (path: string, holdMs: number) =>
  new Promise<string>((resolve) => {
    const code = `import(${JSON.stringify(LOCK)}).then((m) => { try { m.acquireLock(${JSON.stringify(path)}); console.log("got"); setTimeout(() => process.exit(0), ${holdMs}); } catch { console.log("refused"); process.exit(0); } });`;
    const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("exit", () => resolve(out.trim()));
  });

test("one server per lock, also when started at the same time; released when the holder dies", async () => {
  const path = join(scratch("lock"), "server.lock");
  const results = await Promise.all([contender(path, 800), contender(path, 800), contender(path, 800)]);
  assert.equal(results.filter((r) => r === "got").length, 1);
  assert.equal(await contender(path, 0), "got");
});

test("a child the holder leaves behind does not keep the lock", async () => {
  const path = join(scratch("lock"), "server.lock");
  const code = `import(${JSON.stringify(LOCK)}).then(async (m) => {
    m.acquireLock(${JSON.stringify(path)});
    const { spawn } = await import("node:child_process");
    const child = spawn("sleep", ["5"], { detached: true, stdio: "ignore" });
    child.unref();
    console.log(child.pid);
    process.exit(0);
  });`;
  const pid = await new Promise<number>((resolve) => {
    const holder = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    holder.stdout.on("data", (chunk) => (out += chunk));
    holder.on("exit", () => resolve(Number(out.trim())));
  });
  try {
    assert.equal(await contender(path, 0), "got");
  } finally {
    process.kill(pid);
  }
});
