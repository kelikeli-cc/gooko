import { ScrollArea as Base } from "@base-ui/react/scroll-area";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode, Ref } from "react";
import { colors, layout } from "@/theme/tokens.stylex";
import { sx, type XStyle } from "./sx.ts";

export type ScrollAreaProps = {
  children: ReactNode;
  orientation?: "vertical" | "horizontal";
  /** Fade the edge that has more to scroll to. */
  fade?: boolean;
  maxHeight?: number | string;
  /** The content is at least as tall as the box and lays its children out in a column (a panel that fills). */
  fill?: boolean;
  "aria-label"?: string;
  viewportRef?: Ref<HTMLDivElement>;
  xstyle?: XStyle;
};

const FADE = 24;
const edge = (v: string) => `min(${FADE}px, var(${v}, 0px))`;
const FADE_Y = `linear-gradient(to bottom, transparent, black ${edge("--scroll-area-overflow-y-start")}, black calc(100% - ${edge("--scroll-area-overflow-y-end")}), transparent)`;
const FADE_X = `linear-gradient(to right, transparent, black ${edge("--scroll-area-overflow-x-start")}, black calc(100% - ${edge("--scroll-area-overflow-x-end")}), transparent)`;

/** A scrolling box with a thin overlay scrollbar that shows while the pointer is over it or it scrolls. */
export function ScrollArea({ children, orientation = "vertical", fade = false, maxHeight, fill = false, viewportRef, xstyle, ...rest }: ScrollAreaProps) {
  const vertical = orientation === "vertical";
  return (
    <Base.Root className={sx(styles.root, xstyle)} style={maxHeight != null ? { maxHeight } : undefined}>
      <Base.Viewport
        ref={viewportRef}
        aria-label={rest["aria-label"]}
        role={rest["aria-label"] ? "region" : undefined}
        className={sx(styles.viewport, fade && (vertical ? styles.fadeY : styles.fadeX))}
        // Base UI scrolls both ways; only one axis here.
        style={vertical ? { overflowX: "hidden" } : { overflowY: "hidden" }}
      >
        {/* Base UI makes the content at least as wide as itself; a vertical one stays the viewport's width. */}
        <Base.Content className={sx(fill && styles.contentFill)} style={vertical ? { minWidth: 0 } : undefined}>
          {children}
        </Base.Content>
      </Base.Viewport>
      <Base.Scrollbar
        orientation={orientation}
        className={(s) => sx(styles.bar, vertical ? styles.barY : styles.barX, (s.hovering || s.scrolling) && styles.barShown)}
      >
        <Base.Thumb className={sx(styles.thumb, vertical ? styles.thumbY : styles.thumbX)} />
      </Base.Scrollbar>
    </Base.Root>
  );
}

const styles = stylex.create({
  root: { position: "relative", display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, overflow: "hidden" },
  viewport: {
    flex: "1 1 auto",
    minWidth: 0,
    minHeight: 0,
    borderRadius: "inherit",
    overscrollBehavior: "contain",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: -2,
  },
  fadeY: { maskImage: FADE_Y },
  fadeX: { maskImage: FADE_X },
  contentFill: { display: "flex", flexDirection: "column", minHeight: "100%" },
  bar: {
    position: "absolute",
    zIndex: 1,
    display: "flex",
    opacity: 0,
    pointerEvents: "none",
    userSelect: "none",
    touchAction: "none",
    transitionProperty: "opacity",
    transitionDuration: "280ms",
    transitionTimingFunction: layout.ease,
  },
  // Base UI sets the bar's insets inline and reads its padding for the thumb's travel, so the gap at the ends is padding.
  barY: { paddingBlock: 2, width: 10, justifyContent: "center" },
  barX: { paddingInline: 2, height: 10, alignItems: "center" },
  barShown: { opacity: 1, pointerEvents: "auto", transitionDuration: "120ms" },
  thumb: {
    borderRadius: 999,
    backgroundColor: { default: colors.scrollThumb, ":hover": colors.scrollThumbHover, ":active": colors.scrollThumbHover },
    transitionProperty: "background-color",
    transitionDuration: "150ms",
  },
  thumbY: { width: 5, height: "var(--scroll-area-thumb-height)" },
  thumbX: { height: 5, width: "var(--scroll-area-thumb-width)" },
});
