import { PreviewCard } from "@base-ui/react/preview-card";
import * as stylex from "@stylexjs/stylex";
import type { ReactElement, ReactNode } from "react";
import { away, floatingStyles } from "./floating.tsx";
import { sx, type XStyle } from "./sx.ts";

export type HoverCardProps = {
  content: ReactNode;
  /** The trigger: an element that takes a ref and spreads the props it is given. */
  children: ReactElement;
  side?: "bottom" | "top" | "right" | "left";
  align?: "start" | "center" | "end";
  offset?: number;
  openDelay?: number;
  closeDelay?: number;
  width?: number;
  onOpenChange?: (open: boolean) => void;
  xstyle?: XStyle;
};

/**
 * A preview of what a link or a name points to, shown when the pointer rests on it or the keyboard focuses it; it
 * stays open while the pointer moves into it, so text in it can be selected and links pressed.
 */
export function HoverCard({
  content,
  children,
  side = "bottom",
  align = "start",
  offset = 8,
  openDelay = 400,
  closeDelay = 200,
  width,
  onOpenChange,
  xstyle,
}: HoverCardProps) {
  return (
    <PreviewCard.Root onOpenChange={onOpenChange ? (open) => onOpenChange(open) : undefined}>
      <PreviewCard.Trigger render={children} delay={openDelay} closeDelay={closeDelay} />
      <PreviewCard.Portal>
        <PreviewCard.Positioner side={side} align={align} sideOffset={offset} collisionPadding={8} className={sx(floatingStyles.positioner)}>
          <PreviewCard.Popup
            className={(s) => sx(floatingStyles.surface, styles.card, away(s) && floatingStyles.away, xstyle)}
            style={width != null ? { width } : undefined}
          >
            {content}
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  );
}

const styles = stylex.create({
  card: {
    display: "block",
    width: "max-content",
    maxWidth: "min(360px, calc(100vw - 16px))",
    padding: 16,
    borderRadius: 16,
    fontSize: 13.5,
    overflow: "auto",
    overflowWrap: "anywhere",
    overscrollBehavior: "contain",
  },
});
