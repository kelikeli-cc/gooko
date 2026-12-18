import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PI_CLI_ENTRY, PI_RPC_ENTRY } from "../src/pi/rpc.ts";
import { currentRelease } from "../src/release.ts";
import { scratch } from "./helpers.ts";

test("the app's copy of the server is its release.json's version and build; a checkout is its commit", () => {
  const dir = scratch("release-app");
  writeFileSync(join(dir, "package.json"), '{"version":"0.1.0"}');
  assert.deepEqual(currentRelease(dir), { mode: "source", id: "unknown", version: "0.1.0" });
  writeFileSync(join(dir, "release.json"), '{"version":"0.2.0","build":120,"commit":"abc"}');
  assert.deepEqual(currentRelease(dir), { mode: "app", id: "0.2.0+120", version: "0.2.0", build: 120, commit: "abc" });
  const checkout = currentRelease();
  assert.equal(checkout.mode, "source");
  assert.match(checkout.id, /^[0-9a-f]{40}$/);
});

test("Pi's command line is the package's own bin, run with this Node", () => {
  const pkg = JSON.parse(readFileSync(join(PI_RPC_ENTRY, "..", "..", "..", "package.json"), "utf8")) as { bin: { pi: string } };
  assert.equal(PI_CLI_ENTRY, join(PI_RPC_ENTRY, "..", "..", "..", pkg.bin.pi));
});
