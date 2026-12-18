import { useCallback, useEffect, useRef } from "react";

const UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);

function isEditable(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA");
}

/**
 * Tracks the reader scrolling up on the message scroller: wheel up, scroll keys outside text fields, or a drag with the
 * primary button (scrollbar, text selection). Returns whether the current scroll is theirs: rows growing and the
 * browser's scroll anchoring also move the element, and those must not take the conversation off the bottom.
 */
export function useReaderScroll(scrollEl: HTMLElement | null): () => boolean {
  const lastUpAt = useRef(0);
  const dragging = useRef(false);
  useEffect(() => {
    if (!scrollEl) return;
    const markUp = () => {
      lastUpAt.current = performance.now();
    };
    const wheel = (e: WheelEvent) => {
      if (e.deltaY < 0) markUp();
    };
    const key = (e: KeyboardEvent) => {
      if (isEditable(e.target)) return;
      if (UP_KEYS.has(e.key) || (e.key === " " && e.shiftKey)) markUp();
    };
    const down = (e: PointerEvent) => {
      if (e.button === 0) dragging.current = true;
    };
    const up = () => {
      dragging.current = false;
    };
    // Chromium can drop `pointerup` after a native scrollbar drag; the next move without buttons ends the drag.
    const move = (e: PointerEvent) => {
      if (e.buttons === 0) dragging.current = false;
    };
    scrollEl.addEventListener("wheel", wheel, { passive: true });
    scrollEl.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("pointermove", move);
    window.addEventListener("blur", up);
    return () => {
      scrollEl.removeEventListener("wheel", wheel);
      scrollEl.removeEventListener("pointerdown", down);
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("blur", up);
    };
  }, [scrollEl]);
  return useCallback(() => dragging.current || performance.now() - lastUpAt.current < 300, []);
}
