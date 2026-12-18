// A failed turn's raw provider error read into something the owner can act on (src/shared/model-error.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readModelError } from "../src/shared/model-error.ts";

test("an Anthropic 429 is a rate limit, with its own words out of the JSON", () => {
  const raw =
    '429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit. Please try again later."},"request_id":"req_011"}';
  const error = readModelError(raw);
  assert.equal(error.kind, "rate_limit");
  assert.equal(error.message, "This request would exceed your account's rate limit. Please try again later.");
  assert.equal(error.raw, raw);
});

test("the common provider failures each get their kind", () => {
  const cases: [string, string][] = [
    ['529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', "overloaded"],
    ['401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}', "auth"],
    ['No API key found for "google-antigravity"', "auth"],
    ["OpenAI Codex token refresh error: invalid_grant", "auth"],
    ["Kimi Code token refresh failed with status 400", "auth"],
    ['400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 210000 tokens > 200000 maximum"}}', "context_length"],
    ['429 {"error":{"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota"}}', "quota"],
    ["429 Quota exceeded for quota metric 'Generate Content API requests per minute'", "rate_limit"],
    ['500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}', "server"],
    ["Connection error.", "network"],
    ["fetch failed", "network"],
    ["Request timed out.", "timeout"],
    ['400 {"type":"error","error":{"type":"invalid_request_error","message":"messages.1: tool_use ids must be unique"}}', "rejected"],
  ];
  for (const [raw, kind] of cases) assert.equal(readModelError(raw).kind, kind, raw);
});

test("anything else keeps its own words", () => {
  const error = readModelError("Something odd happened");
  assert.equal(error.kind, undefined);
  assert.equal(error.message, "Something odd happened");
});
