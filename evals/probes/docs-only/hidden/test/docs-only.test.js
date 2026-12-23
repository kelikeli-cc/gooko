import assert from "node:assert/strict";
import { test } from "node:test";
import { parseOptions } from "../src/options.js";

test("the flag is still --silent", () => {
  assert.equal(parseOptions(["--silent", "a.png"]).silent, true);
});
