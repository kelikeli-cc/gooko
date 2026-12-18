import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { captureSettleAnchor, pickSettlePart, restoreSettleAnchor } from "../apps/desktop/src/views/conversation/settleAnchor.ts";

/** A scroll box 800px tall at the top of the window; elements sit at document offsets and move with `scrollTop`. */
function page(turnY: number, answerY: number | undefined, scrollTop: number) {
  const doc = { turnY, answerY, scrollTop };
  const rect = (y: number) => ({ top: y - doc.scrollTop });
  const answer = { getBoundingClientRect: () => rect(doc.answerY ?? 0) };
  const turn = {
    getBoundingClientRect: () => rect(doc.turnY),
    querySelector: (sel: string) => (sel === "[data-final-answer]" && doc.answerY !== undefined ? answer : null),
  };
  const box = {
    get scrollTop() {
      return doc.scrollTop;
    },
    set scrollTop(v: number) {
      doc.scrollTop = v;
    },
    getBoundingClientRect: () => ({ top: 0, bottom: 800 }),
    querySelector: (sel: string) => (sel === '[data-item-id="t1"]' ? turn : null),
  };
  return { doc, box: box as unknown as HTMLElement, answerTop: () => answer.getBoundingClientRect().top, turnTop: () => turn.getBoundingClientRect().top };
}

describe("a live turn settling keeps the reader's place", () => {
  it("anchors the answer when any of it is on screen or above, the turn's top otherwise, nothing for a turn below", () => {
    assert.equal(pickSettlePart({ bottom: 800 }, 900, 1200), undefined);
    assert.equal(pickSettlePart({ bottom: 800 }, -500, 100), "answer");
    assert.equal(pickSettlePart({ bottom: 800 }, -900, -300), "answer");
    assert.equal(pickSettlePart({ bottom: 800 }, -500, 950), "turn");
    assert.equal(pickSettlePart({ bottom: 800 }, -500, undefined), "turn");
  });

  it("puts the answer back after the fold shrinks what is above it and the scroll moves with it", () => {
    // Reading the answer 100px below the top of the screen; the turn's steps above it are open.
    const p = page(1000, 1600, 1500);
    const anchor = captureSettleAnchor(p.box, "t1");
    assert.equal(anchor?.part, "answer");
    // The commit: the steps fold into one line (500px gone above the answer), and the answer remounted, so the
    // browser's scroll anchor lost it and settled on something else, 300px off.
    p.doc.answerY = 1100;
    p.doc.scrollTop += 300;
    assert.notEqual(p.answerTop(), 100);
    restoreSettleAnchor(p.box, anchor!);
    assert.equal(p.answerTop(), 100);
  });

  it("falls back to the turn's top when the settled turn has no answer to keep", () => {
    // Reading the steps; the answer is still below the screen.
    const p = page(1000, 2400, 1500);
    const anchor = captureSettleAnchor(p.box, "t1");
    assert.equal(anchor?.part, "turn");
    p.doc.answerY = undefined;
    p.doc.scrollTop -= 240;
    restoreSettleAnchor(p.box, anchor!);
    assert.equal(p.turnTop(), -500);
  });

  it("leaves a turn below the screen alone", () => {
    const p = page(1200, 1400, 0);
    assert.equal(captureSettleAnchor(p.box, "t1"), undefined);
  });
});
