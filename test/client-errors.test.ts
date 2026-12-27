import assert from "node:assert/strict";
import { test } from "node:test";
import { clientError, errorText, invalidParams, wireError } from "../src/client-errors.ts";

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

test("an error for an app has its kind and its words, in the person's language, and never a stack", () => {
  assert.deepEqual(wireError(clientError("Gone", "没有了", "not_found"), "zh-CN"), { code: "not_found", message: "没有了" });
  assert.deepEqual(wireError(invalidParams("id is required"), "zh-CN"), { code: "invalid_params", message: "id is required" });
  assert.deepEqual(wireError(new Error("git: not a repository"), "en"), { code: "failed", message: "git: not a repository" });
  assert.equal(wireError(new Error("prompt: No API key found for anthropic."), "en").code, "not_configured");
});
