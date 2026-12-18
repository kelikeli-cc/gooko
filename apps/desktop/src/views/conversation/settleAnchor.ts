// Keeps the reader's place when the live turn settles: it folds in that commit (its steps and the notes between them
// collapse into one line above the answer, the answer may remount), which moves what the reader is looking at unless
// the browser's own scroll anchor survives it. Read before the commit, put back after it (anchorKeeper.ts).

/** What the reader keeps their eye on: the answer, which survives the fold, or else the top of the turn. */
export type SettlePart = "answer" | "turn";

export interface SettleAnchor {
  readonly turnId: string;
  readonly part: SettlePart;
  /** Where the part's top was on screen before the commit. */
  readonly top: number;
  /** Where the turn's top was, for a turn that settles without the answer it had (it ended on steps). */
  readonly turnTop: number;
}

/** Marks the turn's last text when it is the last thing in the turn: the answer the folded turn keeps. */
export const FINAL_ANSWER_ATTR = "data-final-answer";

type Box = Pick<HTMLElement, "scrollTop" | "getBoundingClientRect" | "querySelector">;

/** A turn below the screen moves nothing the reader sees. Any of the answer on screen or above it: keep the answer. */
export function pickSettlePart(view: { readonly bottom: number }, turnTop: number, answerTop: number | undefined): SettlePart | undefined {
  if (turnTop >= view.bottom) return undefined;
  return answerTop !== undefined && answerTop < view.bottom ? "answer" : "turn";
}

function findTurn(box: Box, turnId: string): Element | null {
  return box.querySelector(`[data-item-id=${JSON.stringify(turnId)}]`);
}

export function captureSettleAnchor(box: Box, turnId: string): SettleAnchor | undefined {
  const turn = findTurn(box, turnId);
  if (!turn) return undefined;
  const turnTop = turn.getBoundingClientRect().top;
  const answerTop = turn.querySelector(`[${FINAL_ANSWER_ATTR}]`)?.getBoundingClientRect().top;
  const part = pickSettlePart(box.getBoundingClientRect(), turnTop, answerTop);
  if (!part) return undefined;
  return { turnId, part, top: part === "answer" && answerTop !== undefined ? answerTop : turnTop, turnTop };
}

/** Scrolls so the anchored part is back where it was on screen. */
export function restoreSettleAnchor(box: Box, anchor: SettleAnchor): void {
  const turn = findTurn(box, anchor.turnId);
  if (!turn) return;
  const answer = anchor.part === "answer" ? turn.querySelector(`[${FINAL_ANSWER_ATTR}]`) : null;
  const shift = answer ? answer.getBoundingClientRect().top - anchor.top : turn.getBoundingClientRect().top - anchor.turnTop;
  if (Math.abs(shift) >= 1) box.scrollTop += shift;
}
