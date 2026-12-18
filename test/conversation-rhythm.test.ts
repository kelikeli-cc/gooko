// The room between things in a desktop conversation, decided in one place (apps/desktop/src/views/conversation/rhythm.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { gapAbove, rhythmChain } from "../apps/desktop/src/views/conversation/rhythm.ts";

test("a quiet line sits close to the reply it led to and to the lines beside it", () => {
  assert.equal(gapAbove("line", "assistant"), 6);
  assert.equal(gapAbove("line", "line"), 6);
  assert.ok(gapAbove("assistant", "line") > gapAbove("line", "assistant"));
});

test("turns keep their room; the owner speaking again starts a new exchange", () => {
  assert.equal(gapAbove(undefined, "user"), 0);
  assert.equal(gapAbove("user", "assistant"), 28);
  assert.equal(gapAbove("assistant", "user"), 42);
  assert.equal(gapAbove("user", "user"), 26);
  assert.equal(gapAbove("assistant", "assistant"), 28);
});

test("pure decision receipts bridge tightly into their continuation turn without crowding user hover footers", () => {
  assert.equal(gapAbove("user", "decision"), 28);
  assert.equal(gapAbove("decision", "assistant"), 16);
  assert.equal(gapAbove("decision", "decision"), 12);
  assert.equal(gapAbove("decision", "line"), 14);
  assert.equal(gapAbove("decision", "user"), 34);
  assert.equal(gapAbove("line", "decision"), 6);
});

test("a chain goes on from whatever was last", () => {
  const next = rhythmChain("line");
  assert.deepEqual([next("assistant"), next("user"), next("user"), next("decision"), next("assistant")], [6, 42, 26, 28, 16]);
});
