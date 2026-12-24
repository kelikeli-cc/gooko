// The tool switches of an integration (apps/desktop/src/views/mcp/toolSwitches.ts), over the modes Pi keeps for each.
import assert from "node:assert/strict";
import test from "node:test";
import { toolExposureOf, withToolsOn } from "../apps/desktop/src/views/mcp/toolSwitches.ts";

test("a tool's switch shows what Pi does with it: its own name, then the first pattern, then the server", () => {
  const server = {
    exposure: "codemode" as const,
    toolExposure: { "delete_*": "hidden" as const, "*_page": "direct" as const, delete_draft: "codemode" as const },
  };
  assert.equal(toolExposureOf(server, "delete_page"), "hidden");
  assert.equal(toolExposureOf(server, "delete_draft"), "codemode");
  assert.equal(toolExposureOf(server, "get_page"), "direct");
  assert.equal(toolExposureOf(server, "search"), "codemode");
});

test("a switch leaves the tool as it was asked, whatever hid it, and the others' modes alone", () => {
  const server = { exposure: "codemode" as const, toolExposure: { "delete_*": "hidden" as const, search: "direct" as const, send: "hidden" as const } };
  // Back to the server's own mode, with nothing kept for it.
  assert.deepEqual(withToolsOn(server, ["send"], true), { "delete_*": "hidden", search: "direct" });
  // Hidden by a pattern: on by its own name.
  assert.deepEqual(withToolsOn(server, ["delete_page"], true), { ...server.toolExposure, delete_page: "codemode" });
  // All on keeps the mode of one that was on already.
  assert.equal(withToolsOn(server, ["search", "send"], true).search, "direct");
  assert.deepEqual(withToolsOn(server, ["send", "read"], false), { ...server.toolExposure, read: "hidden" });
  // A server that hides everything but what it names.
  assert.deepEqual(withToolsOn({ exposure: "hidden" }, ["read"], true), { read: "codemode" });
});
