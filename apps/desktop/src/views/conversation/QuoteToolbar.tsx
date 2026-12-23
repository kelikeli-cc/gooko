// The button over text selected in a message: it puts the passage in the composer, to reply to it. It shows once the
// selection is made (not while it is dragged), stays over it as the conversation scrolls, and takes no focus.

import { Popover } from "@base-ui/react/popover";
import * as stylex from "@stylexjs/stylex";
import { memo, useContext, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button.tsx";
import { away, floatingStyles } from "@/components/ui/floating.tsx";
import { sx } from "@/components/ui/sx.ts";
import { IconArrowCornerUpLeft } from "@/icons/central";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { type DrawnMessage, QuoteActionsContext, type QuotedSelection, quotedSelection, quotedSeq } from "./quoting.ts";

/** Where the button hangs: the selection, or the part of it on screen when it starts above the conversation's top. */
function anchorOf({ range, item }: QuotedSelection, scrollEl: HTMLElement) {
  return {
    contextElement: item,
    getBoundingClientRect() {
      const rect = range.getBoundingClientRect();
      const view = scrollEl.getBoundingClientRect();
      if (rect.bottom <= view.top || rect.top >= view.bottom) return rect;
      const top = Math.max(rect.top, view.top);
      return new DOMRect(rect.left, top, rect.width, Math.min(rect.bottom, view.bottom) - top);
    },
  };
}

export const QuoteToolbar = memo(function QuoteToolbar({
  scrollEl,
  items,
}: {
  scrollEl: HTMLDivElement | null;
  items: readonly (DrawnMessage & { readonly id: string })[];
}) {
  const { quote } = useContext(QuoteActionsContext);
  const enabled = Boolean(quote);
  const t = useT();
  const popup = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<QuotedSelection>();
  // Kept while it fades out, so it leaves from where it was.
  const [anchor, setAnchor] = useState<ReturnType<typeof anchorOf>>();

  useEffect(() => {
    if (!scrollEl || !enabled) return;
    let pressing = false;
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      // A frame later: a click on the selection drops it only after the pointer is up.
      frame = requestAnimationFrame(() => {
        const next = pressing ? undefined : quotedSelection(scrollEl);
        setSelected(next);
        if (next) setAnchor(anchorOf(next, scrollEl));
      });
    };
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || popup.current?.contains(event.target as Node)) return;
      pressing = true;
      setSelected(undefined);
    };
    const onUp = () => {
      if (!pressing) return;
      pressing = false;
      read();
    };
    const onChange = () => {
      if (!pressing) read();
    };
    document.addEventListener("selectionchange", onChange);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", onChange);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      setSelected(undefined);
    };
  }, [scrollEl, enabled]);

  const take = () => {
    if (!selected || !quote) return;
    const message = items.find((item) => item.id === selected.itemId);
    const seq = message && quotedSeq(message);
    document.getSelection()?.removeAllRanges();
    setSelected(undefined);
    quote({ text: selected.text, ...(seq ? { seq } : {}) });
  };

  return (
    <Popover.Root
      open={Boolean(selected)}
      onOpenChange={(open, details) => {
        if (!open && details.reason === "escape-key") document.getSelection()?.removeAllRanges();
      }}
    >
      <Popover.Portal>
        <Popover.Positioner anchor={anchor} side="top" align="center" sideOffset={8} collisionPadding={8} className={sx(floatingStyles.positioner)}>
          <Popover.Popup
            ref={popup}
            initialFocus={false}
            finalFocus={false}
            data-quote-toolbar=""
            aria-label={t("chat.quote")}
            className={(s) => sx(floatingStyles.surface, styles.bar, away(s) && floatingStyles.away)}
          >
            {/* The press must not take the selection it is about. */}
            <Button
              variant="ghost"
              size="sm"
              icon={<Icon icon={IconArrowCornerUpLeft} size={14} />}
              onMouseDown={(event) => event.preventDefault()}
              onClick={take}
            >
              {t("chat.quote")}
            </Button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
});

const styles = stylex.create({
  bar: { minWidth: 0, padding: 3, borderRadius: 10 },
});
