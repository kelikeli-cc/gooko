// The lock an agent leaves on the model catalog when it is killed (src/agent/catalog-lock.ts).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { clearCatalogLock } from "../src/agent/catalog-lock.ts";
import { scratch } from "./helpers.ts";

test("a killed agent's lock on the model catalog holds the next one up for a second, not for thirty", async () => {
  const dir = scratch("catalog-lock");
  const lock = join(dir, "models-store.json.lock");
  mkdirSync(lock);
  const from = Date.now();
  await clearCatalogLock(dir);
  assert.equal(existsSync(lock), false);
  assert.ok(Date.now() - from < 5_000);
});

test("a lock in use is not taken away: its holder lets go of it", async () => {
  const dir = scratch("catalog-lock");
  const lock = join(dir, "models-store.json.lock");
  mkdirSync(lock);
  let letGo = false;
  setTimeout(() => {
    letGo = existsSync(lock);
    rmSync(lock, { recursive: true });
  }, 200);
  await clearCatalogLock(dir);
  assert.ok(letGo, "it was still there when its holder let go");
});
