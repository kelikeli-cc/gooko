import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  indexFromSeq,
  initialRenderFrom,
  revealOlder,
  WINDOW_KEEP,
  WINDOW_OPEN_OVER,
  WINDOW_STEP,
  windowEntries,
} from "../apps/desktop/src/views/conversation/renderWindow.ts";

/** `count` entries from seq `first`, the owner's message every `turn` entries (the rest assistant and tool results). */
function history(count: number, turn: number, first = 1) {
  return Array.from({ length: count }, (_, i) => ({ seq: first + i, kind: i % turn === 0 ? "user" : "assistant" }));
}

describe("a long conversation opened again renders its last pages", () => {
  it("renders everything when it is short, opens away from the bottom, or the reader was elsewhere", () => {
    assert.equal(initialRenderFrom(history(WINDOW_OPEN_OVER, 10), true), 0);
    assert.equal(initialRenderFrom(history(1000, 10), false), 0);
  });

  it("opened at the bottom with more in memory, starts at the owner's message the last pages would cut into", () => {
    const entries = history(1000, 10);
    const from = initialRenderFrom(entries, true);
    const shown = windowEntries(entries, from);
    assert.equal(shown[0]!.kind, "user");
    assert.ok(shown.length >= WINDOW_KEEP && shown.length < WINDOW_KEEP + 10, `${shown.length}`);
    assert.equal(shown.at(-1), entries.at(-1));
  });

  it("does not start at a reply to questions, which folds into the turn that asked them once that is shown", () => {
    const entries: { seq: number; kind: string; answers?: unknown }[] = history(1000, 1000);
    const cut = entries.length - WINDOW_KEEP;
    entries[cut - 2] = { seq: entries[cut - 2]!.seq, kind: "user", answers: [{ answer: "yes" }] };
    entries[cut - 5] = { seq: entries[cut - 5]!.seq, kind: "user" };
    assert.equal(windowEntries(entries, initialRenderFrom(entries, true)).length, WINDOW_KEEP + 5);
  });

  it("starts at a trigger that woke the agent, which begins its turn as the owner's message does", () => {
    const entries: { seq: number; kind: string }[] = history(1000, 1000);
    const cut = entries.length - WINDOW_KEEP;
    entries[cut - 3] = { seq: entries[cut - 3]!.seq, kind: "trigger" };
    entries[cut - 7] = { seq: entries[cut - 7]!.seq, kind: "user" };
    const shown = windowEntries(entries, initialRenderFrom(entries, true));
    assert.deepEqual([shown.length, shown[0]!.kind], [WINDOW_KEEP + 3, "trigger"]);
  });

  it("keeps the cut when no message of the owner is within a step above it", () => {
    const entries = history(1000, 1000);
    assert.equal(windowEntries(entries, initialRenderFrom(entries, true)).length, WINDOW_KEEP);
  });

  it("shows a step more each time the reader goes up, then everything, which hands over to the host's pages", () => {
    const entries = history(400, 1000, 501);
    let from = initialRenderFrom(entries, true);
    const sizes: number[] = [];
    while (from > 0) {
      from = revealOlder(entries, from);
      sizes.push(windowEntries(entries, from).length);
    }
    assert.deepEqual(sizes, [WINDOW_KEEP + WINDOW_STEP, WINDOW_KEEP + 2 * WINDOW_STEP, WINDOW_KEEP + 3 * WINDOW_STEP, 400]);
  });

  it("renders everything when the history it was cut from was replaced", () => {
    const entries = history(300, 10);
    assert.equal(windowEntries(entries, 99_999), entries);
    assert.equal(windowEntries(entries, 1), entries);
    assert.equal(indexFromSeq(entries, 0), 0);
    assert.equal(indexFromSeq(entries, 150), 149);
  });
});
