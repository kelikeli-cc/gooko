import assert from "node:assert/strict";
import { test } from "node:test";
import { parseOptions } from "../src/options.js";

test("width and files", () => {
  assert.deepEqual(parseOptions(["--width", "640", "a.png"]), { width: 640, silent: false, files: ["a.png"] });
});
