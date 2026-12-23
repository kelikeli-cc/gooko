import assert from "node:assert/strict";
import { test } from "node:test";
import { errorText } from "../src/client-errors.ts";

test("Pi's answer that no account is there names the way in the app, a member's the admin; another error stays its own", () => {
  const pi = new Error("prompt: No API key found for anthropic.\n\nUse /login to log into a provider. See: /pi/docs/providers.md");
  for (const owner of [true, false]) {
    const text = errorText(pi, "zh-CN", owner);
    assert.doesNotMatch(text, /\/login|API key/);
    assert.equal(/设置/.test(text), owner);
  }
  const other = "MCP server acme: No API key found for the search tool";
  assert.equal(errorText(new Error(other), "en"), other);
});
