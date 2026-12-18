import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { capturePrependAnchor, restorePrependAnchor } from "../apps/desktop/src/views/conversation/anchorKeeper.ts";
import { JUMP_HEADER_ROOM, jumpRowOffset } from "../apps/desktop/src/views/conversation/glideToBottom.ts";
import {
  captureViewportAnchor,
  clearScrollMemory,
  getRememberedScrollPosition,
  rememberScrollPosition,
  restoreViewportAnchor,
} from "../apps/desktop/src/views/conversation/scrollMemory.ts";

interface FakeRow {
  id: string;
  y: number;
  height: number;
  /** Offset of the row's final answer from its top, if it has one. */
  answerAt?: number;
}

/** A scroll box 800px tall at the top of the window; rows sit at document offsets and move with `scrollTop`. */
function page(rows: FakeRow[], scrollTop: number) {
  const doc = { rows, scrollTop };
  const rect = (y: number, h: number) => ({ top: y - doc.scrollTop, bottom: y + h - doc.scrollTop, height: h });
  const el = (row: FakeRow) => ({
    getAttribute: (name: string) => (name === "data-row-id" ? row.id : null),
    getBoundingClientRect: () => rect(row.y, row.height),
    querySelector: (sel: string) =>
      sel === "[data-final-answer]" && row.answerAt !== undefined ? { getBoundingClientRect: () => rect(row.y + row.answerAt!, 40) } : null,
  });
  const box = {
    get scrollTop() {
      return doc.scrollTop;
    },
    set scrollTop(v: number) {
      doc.scrollTop = Math.max(0, v);
    },
    getBoundingClientRect: () => ({ top: 0, bottom: 800 }),
    querySelectorAll: (sel: string) => (sel === "[data-row-id]" ? doc.rows.map(el) : []),
    querySelector: (sel: string) => {
      const row = doc.rows.find((r) => sel === `[data-row-id=${JSON.stringify(r.id)}]`);
      return row ? el(row) : null;
    },
  };
  /** Adds `height` px of rows above everything, as an older page does. */
  const grow = (height: number) => {
    for (const row of doc.rows) row.y += height;
  };
  const top = (id: string) => doc.rows.find((r) => r.id === id)!.y - doc.scrollTop;
  return { doc, box: box as unknown as HTMLElement, grow, top };
}

/** Rows of `heights`, stacked from 0. */
function stack(...heights: number[]): FakeRow[] {
  let y = 0;
  return heights.map((height, i) => {
    const row = { id: `r${i}`, y, height };
    y += height;
    return row;
  });
}

describe("the reader's place is kept by row, not by pixel offset", () => {
  it("remembers the first row still on screen and its offset, and puts it back after rows above change", () => {
    const p = page(stack(300, 300, 300, 300, 300), 450);
    const anchor = captureViewportAnchor(p.box);
    assert.deepEqual(anchor, { anchorId: "r1", offsetTop: -150 });
    // An older page loaded above meanwhile, and another width re-wrapped r0.
    p.grow(1200);
    assert.ok(restoreViewportAnchor(p.box, anchor!));
    assert.equal(p.top("r1"), -150);
  });

  it("says when the remembered row is gone, so the conversation goes to the bottom instead", () => {
    const p = page(stack(300, 300), 0);
    assert.equal(restoreViewportAnchor(p.box, { anchorId: "gone", offsetTop: 0 }), false);
    assert.equal(p.doc.scrollTop, 0);
  });

  it("keeps the 40 most recently used conversations and forgets them all on unpair", () => {
    clearScrollMemory();
    for (let i = 0; i < 40; i++) rememberScrollPosition(`c${i}`, { pinned: false, anchorId: `r${i}`, offsetTop: i });
    assert.deepEqual(getRememberedScrollPosition("c0"), { pinned: false, anchorId: "r0", offsetTop: 0 });
    rememberScrollPosition("c40", { pinned: true });
    rememberScrollPosition("c41", { pinned: true });
    assert.ok(getRememberedScrollPosition("c0"), "read just now, so not the oldest");
    assert.equal(getRememberedScrollPosition("c1"), undefined);
    assert.equal(getRememberedScrollPosition("c2"), undefined);
    assert.deepEqual(getRememberedScrollPosition("c41"), { pinned: true });
    clearScrollMemory();
    assert.equal(getRememberedScrollPosition("c41"), undefined);
  });
});

describe("an older page arriving above keeps the reader's place", () => {
  it("anchors the first row on screen after the old first row, which older entries can merge into", () => {
    const p = page(stack(500, 300, 300), 600);
    const anchor = capturePrependAnchor(p.box, "r0");
    assert.deepEqual(anchor, { rowId: "r1", part: "top", pos: -100 });
    p.grow(1400);
    restorePrependAnchor(p.box, anchor!);
    assert.equal(p.top("r1"), -100);
  });

  it("holds even at scrollTop 0, where the browser does not anchor", () => {
    const p = page(stack(200, 300, 300), 0);
    const anchor = capturePrependAnchor(p.box, "r0");
    assert.equal(anchor?.rowId, "r1");
    p.grow(1400);
    restorePrependAnchor(p.box, anchor!);
    assert.equal(p.top("r1"), 200);
    assert.equal(p.doc.scrollTop, 1400);
  });

  it("uses the old first turn's answer, then its bottom edge, when that turn fills the view and grows at its top", () => {
    const withAnswer = page([{ id: "t", y: 0, height: 3000, answerAt: 1200 }], 900);
    const a = capturePrependAnchor(withAnswer.box, "t");
    assert.deepEqual(a, { rowId: "t", part: "answer", pos: 300 });
    // Older entries merge into the top of the turn: it grows 300px above its answer.
    withAnswer.doc.rows[0]!.height += 300;
    withAnswer.doc.rows[0]!.answerAt! += 300;
    restorePrependAnchor(withAnswer.box, a!);
    assert.equal(withAnswer.doc.scrollTop, 1200);

    const stepsOnly = page([{ id: "t", y: 0, height: 3000 }], 900);
    const b = capturePrependAnchor(stepsOnly.box, "t");
    assert.deepEqual(b, { rowId: "t", part: "bottom", pos: 2100 });
    stepsOnly.doc.rows[0]!.height += 300;
    restorePrependAnchor(stepsOnly.box, b!);
    assert.equal(stepsOnly.doc.scrollTop, 1200);
  });

  it("has nothing to keep with no row on screen", () => {
    assert.equal(capturePrependAnchor(page([], 0).box, "r0"), undefined);
  });
});

describe("a jump places its row", () => {
  it("centers a row that fits below the header, and puts a taller one just under it", () => {
    assert.equal(jumpRowOffset(200, 800), 300);
    assert.equal(jumpRowOffset(800 - 2 * JUMP_HEADER_ROOM, 800), JUMP_HEADER_ROOM);
    assert.equal(jumpRowOffset(1200, 800), JUMP_HEADER_ROOM);
  });
});
