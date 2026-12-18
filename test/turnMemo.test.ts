import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeReservedImageBox,
  createTurnStabilizerCache,
  pruneTurnStabilizerCache,
  stabilizeTurnSlice,
  type TurnMemoEntry,
} from "../apps/desktop/src/views/conversation/turnMemo.ts";
import { toolStepOf } from "../src/shared/tool-step.ts";

describe("Conversation turnMemo helpers", () => {
  it("preserves exact entries and per-turn results references across history prepends and appends", () => {
    const cache = createTurnStabilizerCache<TurnMemoEntry, { output: string }>();
    const e1: TurnMemoEntry = { id: "a1", parts: [{ type: "tool_call", callId: "c1", name: "bash", args: {}, step: toolStepOf("bash", {}) }] };
    const e2: TurnMemoEntry = { id: "a2", parts: [{ type: "text", text: "done" }] };
    const r1 = { output: "ok-1" };
    const allResults1 = new Map([["c1", r1]]);

    const slice1 = stabilizeTurnSlice("a1", [e1, e2], allResults1, cache);
    assert.equal(slice1.results.size, 1);
    assert.equal(slice1.results.get("c1"), r1);

    // Prepending an older page creates a brand-new `allResults` Map and fresh array `[e1, e2]`.
    const allResults2 = new Map([
      ["c0", { output: "older" }],
      ["c1", r1],
      ["c2", { output: "newer" }],
    ]);
    const slice2 = stabilizeTurnSlice("a1", [e1, e2], allResults2, cache);
    assert.equal(slice2, slice1);
    assert.equal(slice2.entries, slice1.entries);
    assert.equal(slice2.results, slice1.results);

    // Updating the turn's own tool result produces a fresh results Map while keeping entries stable.
    const r1Updated = { output: "ok-1-updated" };
    const allResults3 = new Map([["c1", r1Updated]]);
    const slice3 = stabilizeTurnSlice("a1", [e1, e2], allResults3, cache);
    assert.notEqual(slice3, slice1);
    assert.equal(slice3.entries, slice1.entries);
    assert.equal(slice3.results.get("c1"), r1Updated);

    pruneTurnStabilizerCache(cache, new Set(["other"]));
    assert.equal(cache.turns.size, 0);
  });

  it("reserves exact image dimensions for landscape, tall, compact, and unknown media", () => {
    assert.deepEqual(computeReservedImageBox(1376, 768, false), { width: 480, height: 268 });
    assert.deepEqual(computeReservedImageBox(800, 1200, false), { width: 240, height: 360 });
    assert.deepEqual(computeReservedImageBox(300, 1200, false), { width: 240, height: 240 });
    assert.deepEqual(computeReservedImageBox(1376, 768, true), { width: 280, height: 156 });
    assert.deepEqual(computeReservedImageBox(300, 1200, true), { width: 112, height: 156 });
    assert.deepEqual(computeReservedImageBox(undefined, undefined, false), { width: 280, height: 168 });
  });
});
