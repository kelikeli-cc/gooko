// Keeps the reader's place through the two commits that move it under them: the live turn settling (settleAnchor.ts)
// and an older page arriving above. The browser's scroll anchoring handles the rest, and most of these two as well:
// measured in Electron, by the time componentDidUpdate reads a rect Chromium has already anchored, so the correction
// here finds nothing to do. It does when Chromium can't: at scrollTop 0 (it never anchors there), or when the node it
// anchored on was replaced (the settling answer remounting).
import { Component, type RefObject } from "react";
import { ROW_ID_ATTR, rowSelector } from "./scrollMemory.ts";
import { captureSettleAnchor, FINAL_ANSWER_ATTR, restoreSettleAnchor, type SettleAnchor } from "./settleAnchor.ts";

type Box = Pick<HTMLElement, "scrollTop" | "getBoundingClientRect" | "querySelector" | "querySelectorAll">;

/** A row's top, its answer's top, or its bottom, and where that edge was on screen before the commit. */
export interface PrependAnchor {
  readonly rowId: string;
  readonly part: "top" | "answer" | "bottom";
  readonly pos: number;
}

/**
 * What stays put while an older page arrives: the first row on screen other than the old first row, since older
 * entries can merge into the top of that one (its turn keeps its id). When that turn fills the whole view, its answer
 * if any of it is on screen or above, else its bottom edge, which moves by exactly what was added at its top.
 */
export function capturePrependAnchor(box: Box, oldFirstRowId: string): PrependAnchor | undefined {
  const view = box.getBoundingClientRect();
  let oldFirst: Element | undefined;
  for (const row of box.querySelectorAll(`[${ROW_ID_ATTR}]`)) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= view.top + 1) continue;
    if (rect.top >= view.bottom) break;
    const rowId = row.getAttribute(ROW_ID_ATTR);
    if (!rowId) continue;
    if (rowId !== oldFirstRowId) return { rowId, part: "top", pos: rect.top };
    oldFirst = row;
  }
  if (!oldFirst) return undefined;
  const answerTop = oldFirst.querySelector(`[${FINAL_ANSWER_ATTR}]`)?.getBoundingClientRect().top;
  if (answerTop !== undefined && answerTop < view.bottom) return { rowId: oldFirstRowId, part: "answer", pos: answerTop };
  return { rowId: oldFirstRowId, part: "bottom", pos: oldFirst.getBoundingClientRect().bottom };
}

export function restorePrependAnchor(box: Box, anchor: PrependAnchor): void {
  const row = box.querySelector(rowSelector(anchor.rowId));
  if (!row) return;
  const el = anchor.part === "answer" ? row.querySelector(`[${FINAL_ANSWER_ATTR}]`) : row;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const shift = (anchor.part === "bottom" ? rect.bottom : rect.top) - anchor.pos;
  if (Math.abs(shift) >= 0.5) box.scrollTop += shift;
}

interface KeeperProps {
  /** The turn rendered live, if any. */
  readonly liveTurnId: string | undefined;
  /** The first loaded entry's seq: lower than before when an older page arrived. */
  readonly firstSeq: number;
  /** The list's first row. */
  readonly firstRowId: string | undefined;
  readonly box: RefObject<HTMLElement | null>;
  readonly pinned: RefObject<boolean>;
}

type Snapshot = { readonly kind: "settle"; readonly anchor: SettleAnchor } | { readonly kind: "prepend"; readonly anchor: PrependAnchor } | null;

/**
 * Renders nothing; a class for `getSnapshotBeforeUpdate`, the one hook that reads the DOM before a commit changes it.
 * Render it after the rows, so their refs and layout effects have run when it corrects.
 */
export class AnchorKeeper extends Component<KeeperProps> {
  override getSnapshotBeforeUpdate(prev: KeeperProps): Snapshot {
    const { liveTurnId, firstSeq, box, pinned } = this.props;
    const el = box.current;
    // Following the bottom keeps following it; only a reader scrolled up has a place to keep.
    if (!el || pinned.current) return null;
    if (prev.liveTurnId && prev.liveTurnId !== liveTurnId) {
      const anchor = captureSettleAnchor(el, prev.liveTurnId);
      if (anchor) return { kind: "settle", anchor };
    }
    if (prev.firstRowId && firstSeq > 0 && prev.firstSeq > 0 && firstSeq < prev.firstSeq) {
      const anchor = capturePrependAnchor(el, prev.firstRowId);
      if (anchor) return { kind: "prepend", anchor };
    }
    return null;
  }

  override componentDidUpdate(_prev: KeeperProps, _state: unknown, snapshot: Snapshot): void {
    const el = this.props.box.current;
    if (!snapshot || !el) return;
    if (snapshot.kind === "settle") restoreSettleAnchor(el, snapshot.anchor);
    else restorePrependAnchor(el, snapshot.anchor);
  }

  override render(): null {
    return null;
  }
}
