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

test("one server per lock, also when started at the same time; released when the holder dies", { skip: process.platform !== "darwin" }, async () => {
  const path = join(scratch("lock"), "server.lock");
  const results = await Promise.all([contender(path, 800), contender(path, 800), contender(path, 800)]);
  assert.equal(results.filter((r) => r === "got").length, 1);
  assert.equal(await contender(path, 0), "got");
});
