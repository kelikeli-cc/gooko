// The folder the agents share for their compiled code (src/agent/compile-cache.ts).
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { clearCompileCache } from "../src/agent/compile-cache.ts";

test("a cache that cannot be cleared does not keep the server from starting", (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(fs, "rmSync", () => {
    throw Object.assign(new Error("directory not empty"), { code: "ENOTEMPTY" });
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  assert.doesNotThrow(() => clearCompileCache("/tmp/none"));
});
