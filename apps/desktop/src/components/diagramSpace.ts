// The room a Mermaid diagram takes, kept free while it is drawn. Drawing takes a moment even when the diagram was shown
// before, and what stands under it would jump down once it is there. The height is the one it had the last time; one
// not seen yet gets a usual height, so the jump is smaller.
import { type RefObject, useLayoutEffect } from "react";

const USUAL_HEIGHT = 280;
const MAX_HEIGHTS = 200;
const heights = new Map<string, number>();

function remember(source: string, height: number): void {
  heights.delete(source);
  heights.set(source, height);
  if (heights.size > MAX_HEIGHTS) heights.delete(heights.keys().next().value ?? "");
}

const FENCE = /(?:^|\n)[ \t>]*(`{3,}|~{3,})[ \t]*mermaid\b[^\n]*\n([\s\S]*?)\n[ \t>]*\1/gi;

/** A diagram's box, and what stands in for it the first time: the code block until Mermaid itself is loaded, then
 *  Streamdown's placeholder (which has nothing but its shape to know it by) until its drawing part is. */
const BLOCK = '[data-streamdown="mermaid-block"], [data-streamdown="code-block"][data-language="mermaid"], div:has(> [class*="h-[46px]"])';
/** Drawn (the spinner and the zoom buttons are drawings too), or its error with the code to unfold. */
const DONE = '[data-streamdown="mermaid"] svg[id^="mermaid"], details';

const PENDING = "data-diagram-pending";

/** Keeps the room in `root` for the diagrams of `text`. Not `active` while a reply streams in: it grows anyway. */
export function useDiagramSpace(root: RefObject<HTMLElement | null>, text: string, active: boolean): void {
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || !active) return;
    const sources = Array.from(text.matchAll(FENCE), (match) => match[2] ?? "");
    const sizes = new ResizeObserver((entries) => {
      for (const { target } of entries) {
        const shown = target.getBoundingClientRect().height;
        // Not while it is hidden with its page.
        if (shown === 0 || target.hasAttribute(PENDING)) continue;
        // Whole pixels, as the lines around it are (markdown.css): a drawing's own height has a fraction. Near enough
        // is left alone, or rounding in the layout (a zoomed window) could have it go back and forth.
        const drawing = target.lastElementChild as HTMLElement;
        const own = shown - (Number.parseFloat(drawing.style.paddingBottom) || 0);
        if (Math.abs(shown - Math.round(shown)) > 0.05) drawing.style.paddingBottom = `${Math.ceil(own) - own}px`;
        const source = sources[Array.from(el.querySelectorAll(BLOCK)).indexOf(target)];
        if (source !== undefined) remember(source, target.getBoundingClientRect().height);
      }
    });
    const update = () => {
      el.querySelectorAll<HTMLElement>(BLOCK).forEach((block, i) => {
        const pending = !block.querySelector(DONE);
        block.toggleAttribute(PENDING, pending);
        block.style.height = pending ? `${heights.get(sources[i] ?? "") ?? USUAL_HEIGHT}px` : "";
        if (!pending) sizes.observe(block);
      });
    };
    update();
    // Before the browser paints: what Streamdown puts in and takes out while it draws.
    const changes = new MutationObserver(update);
    changes.observe(el, { childList: true, subtree: true });
    return () => {
      changes.disconnect();
      sizes.disconnect();
      for (const block of el.querySelectorAll<HTMLElement>(BLOCK)) {
        block.removeAttribute(PENDING);
        block.style.height = "";
      }
    };
  }, [root, text, active]);
}
