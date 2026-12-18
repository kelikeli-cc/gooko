import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { registerDescribedBash } from "../extensions/described-bash.ts";

test("bash runs in order with the other calls of its message, so what it makes is there for the next", () => {
  const tools: ToolDefinition[] = [];
  registerDescribedBash({ registerTool: (tool: ToolDefinition) => tools.push(tool) } as unknown as ExtensionAPI);
  assert.equal(tools.length, 1);
  assert.equal(tools[0]!.name, "bash");
  assert.equal(tools[0]!.executionMode, "sequential");
});
