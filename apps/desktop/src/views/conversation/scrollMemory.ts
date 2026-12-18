// Where the reader was in each conversation, kept by the row they were looking at and how far its top sat below the top
// of the view, not by a pixel offset: it survives another width, an older page loaded meanwhile, and the conversation
// being hidden behind another page. Element Web keeps its place the same way.
import { type RefObject, useLayoutEffect } from "react";

export type ConversationScrollMemory = { readonly pinned: true } | { readonly pinned: false; readonly anchorId: string; readonly offsetTop: number };

type Box = Pick<HTMLElement, "scrollTop" | "getBoundingClientRect" | "querySelector" | "querySelectorAll">;

/** Each row of the list carries its item's id. */
export const ROW_ID_ATTR = "data-row-id";

export function rowSelector(id: string): string {
  return `[${ROW_ID_ATTR}=${JSON.stringify(id)}]`;
}

/** The first row still showing below the top of the view, and how far its top sits from it (negative: above). */
export function captureViewportAnchor(box: Box): { anchorId: string; offsetTop: number } | undefined {
  const viewTop = box.getBoundingClientRect().top;
  for (const row of box.querySelectorAll(`[${ROW_ID_ATTR}]`)) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= viewTop + 1) continue;
    const anchorId = row.getAttribute(ROW_ID_ATTR);
    return anchorId ? { anchorId, offsetTop: rect.top - viewTop } : undefined;
  }
  return undefined;
}

/** Scrolls the remembered row back to where it sat; false when it is not in the list any more. */
export function restoreViewportAnchor(box: Box, anchor: { readonly anchorId: string; readonly offsetTop: number }): boolean {
  const row = box.querySelector(rowSelector(anchor.anchorId));
  if (!row) return false;
  const shift = row.getBoundingClientRect().top - box.getBoundingClientRect().top - anchor.offsetTop;
  if (Math.abs(shift) >= 0.5) box.scrollTop += shift;
  return true;
}

const MAX_SCROLL_MEMORY = 40;
const scrollMemory = new Map<string, ConversationScrollMemory>();

export function rememberScrollPosition(id: string, memory: ConversationScrollMemory): void {
  if (!id) return;
  scrollMemory.delete(id);
  scrollMemory.set(id, memory);
  if (scrollMemory.size > MAX_SCROLL_MEMORY) {
    const oldest = scrollMemory.keys().next().value;
    if (oldest !== undefined) scrollMemory.delete(oldest);
  }
}

export function getRememberedScrollPosition(id: string): ConversationScrollMemory | undefined {
  const hit = scrollMemory.get(id);
  if (!hit) return undefined;
  // Refresh LRU recency on read.
  scrollMemory.delete(id);
  scrollMemory.set(id, hit);
  return hit;
}

/** Forgets every remembered position (on unpair and in unit tests). */
export function clearScrollMemory(): void {
  scrollMemory.clear();
}

/**
 * Remembers the reader's place when the conversation goes away: switched from, unmounted, or hidden by `<Activity>`.
 * Render it before the rows: a layout cleanup runs while its later siblings are still in the document. It holds the
 * scroll element itself, not a ref, since the ref is cleared before this cleanup when `<Activity>` hides the page.
 */
export function RememberScrollPosition({
  conversationId,
  scrollEl,
  pinned,
  placed,
}: {
  conversationId: string;
  scrollEl: HTMLElement | null;
  pinned: RefObject<boolean>;
  /** Whether the position was placed yet: left before (a jump still on its way), the last one remembered stays. */
  placed: RefObject<boolean>;
}): null {
  useLayoutEffect(() => {
    if (!scrollEl) return;
    return () => {
      if (scrollEl.clientHeight <= 0 || !placed.current) return;
      const anchor = pinned.current ? undefined : captureViewportAnchor(scrollEl);
      rememberScrollPosition(conversationId, anchor ? { pinned: false, ...anchor } : { pinned: true });
    };
  }, [conversationId, scrollEl, pinned, placed]);
  return null;
}
