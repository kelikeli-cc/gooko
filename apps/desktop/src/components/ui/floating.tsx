// Shared look of the floating layers (menus, selects, popovers, hover cards, tooltips): one surface, one way in and
// out, one row style, and the highlight that glides between rows. Layering: every portaled layer sits at
// `zIndex.overlay` and stacks by DOM order (docs/design-system.md §7), so a menu opened inside a dialog is above it.
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { colors, fontSize, layout, lineHeight, motion, radii, shadows, zIndex } from "@/theme/tokens.stylex";

type Transition = { transitionStatus?: "starting" | "ending" | "idle" | undefined; side?: string };

/** The popup is away (just mounted or leaving): Base UI waits for this transition before it unmounts the popup. */
export const away = (s: Transition) => s.transitionStatus === "starting" || s.transitionStatus === "ending";

export const floatingStyles = stylex.create({
  positioner: { zIndex: zIndex.overlay, outline: "none", WebkitAppRegion: "no-drag" },
  // A modal menu's or select's portal: Base UI's invisible backdrop inside has no z-index of its own, so without this a
  // dialog or the lightbox under the menu would take the press meant to close it.
  layer: { position: "relative", zIndex: zIndex.overlay, WebkitAppRegion: "no-drag" },
  // A menu, a select's list, a popover.
  surface: {
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
    minWidth: 168,
    maxWidth: "min(320px, calc(100vw - 16px))",
    maxHeight: "var(--available-height)",
    padding: 4,
    borderRadius: 12,
    backgroundColor: colors.popover,
    boxShadow: shadows.pop,
    color: colors.ink,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    textAlign: "start",
    outline: "none",
    WebkitAppRegion: "no-drag",
    transformOrigin: "var(--transform-origin)",
    transitionProperty: "opacity, transform",
    transitionDuration: motion.base,
    transitionTimingFunction: layout.ease,
  },
  // Entering and leaving: a little smaller and see-through, from where it is anchored. Never swallow clicks while closing.
  away: { opacity: 0, transform: "scale(0.96)", pointerEvents: "none" },
  // Rows: menu items, select options.
  list: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    // A list longer than its popup scrolls: `auto` rows would shrink to their least height instead, over each other.
    gridAutoRows: "max-content",
    alignContent: "start",
    gap: 2,
    flex: "1 1 auto",
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    scrollbarWidth: "thin",
    outline: "none",
  },
  item: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
    minHeight: 32,
    paddingBlock: 0,
    paddingInline: 10,
    borderRadius: 8,
    color: colors.ink,
    whiteSpace: "nowrap",
    userSelect: "none",
    outline: "none",
  },
  itemRich: { minHeight: 44, paddingBlock: 6 },
  itemDanger: { color: colors.danger },
  itemDisabled: { color: colors.faint },
  itemChecked: { fontWeight: 500, "--gooko-icon-stroke": 1.75 },
  icon: { display: "grid", flex: "none", placeItems: "center", width: 16, height: 16, color: colors.text },
  iconDanger: { color: colors.danger },
  iconDisabled: { opacity: 0.5 },
  label: { display: "grid", flex: 1, gap: 2, minWidth: 0 },
  text: { overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" },
  desc: {
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  trailing: { flex: "none", paddingInlineStart: 16, fontSize: fontSize.small, lineHeight: lineHeight.small, letterSpacing: "0.04em", color: colors.muted },
  mark: { display: "grid", flex: "none", placeItems: "center", width: 16, height: 16, color: colors.ink },
  more: { display: "grid", flex: "none", placeItems: "center", width: 14, height: 14, color: colors.muted },
  title: {
    display: "block",
    flex: "none",
    paddingTop: 6,
    paddingBottom: 4,
    paddingInline: 10,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
    color: colors.muted,
  },
  separator: { display: "block", height: 1, marginBlock: 4, marginInline: 6, backgroundColor: colors.line },
  empty: { display: "block", paddingBlock: 6, paddingInline: 8, color: colors.muted },
  // The highlight behind the active row; it moves (translateY) and takes the row's height at once.
  glow: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    borderRadius: 8,
    backgroundColor: colors.hover,
    pointerEvents: "none",
    transitionProperty: "transform, opacity, background-color",
    transitionDuration: `${motion.base}, ${motion.fast}, ${motion.fast}`,
    transitionTimingFunction: layout.ease,
  },
  glowDanger: { backgroundColor: colors.dangerSoft },
  glowInstant: { transitionProperty: "opacity, background-color" },
  // A tooltip: a small dark label.
  tooltip: {
    display: "flex",
    alignItems: "baseline",
    gap: 6,
    width: "max-content",
    maxWidth: "min(240px, calc(100vw - 16px))",
    paddingBlock: 4,
    paddingInline: 8,
    borderRadius: radii.sm,
    backgroundColor: colors.tooltip,
    boxShadow: shadows.tooltip,
    color: colors.onTooltip,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
    transformOrigin: "var(--transform-origin)",
    transitionProperty: "opacity, transform",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
});

/** Leaving or entering, a tooltip shifts a couple of pixels toward its trigger and eases from 97% scale. */
export const tooltipAway = stylex.create({
  top: { opacity: 0, transform: "translateY(2px) scale(0.97)" },
  bottom: { opacity: 0, transform: "translateY(-2px) scale(0.97)" },
  left: { opacity: 0, transform: "translateX(2px) scale(0.97)" },
  right: { opacity: 0, transform: "translateX(-2px) scale(0.97)" },
});

/**
 * The highlight that glides to whichever row Base UI marks `data-highlighted` in the list it sits in. Render it as the
 * list's first child; rows need `position: relative` so they paint above it.
 */
export function Glide({ danger }: { danger?: (row: HTMLElement) => boolean }) {
  const self = useRef<HTMLSpanElement>(null);
  // `glide`: it was already showing, so it moves; appearing, it doesn't slide in from the top.
  const [at, setAt] = useState<{ y: number; h: number; danger: boolean; glide: boolean } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: watches its list once mounted
  useLayoutEffect(() => {
    const el = self.current?.parentElement;
    if (!el) return;
    const place = () => {
      const row = el.querySelector<HTMLElement>("[data-highlighted]");
      setAt((prev) => (row ? { y: row.offsetTop, h: row.offsetHeight, danger: danger?.(row) ?? false, glide: prev != null } : null));
    };
    const mo = new MutationObserver(place);
    // Rows added or removed (a filtered list) move the highlighted one too.
    mo.observe(el, { attributes: true, attributeFilter: ["data-highlighted"], childList: true, subtree: true });
    place();
    return () => mo.disconnect();
  }, []);
  return (
    <span
      ref={self}
      aria-hidden="true"
      {...stylex.props(floatingStyles.glow, at?.danger && floatingStyles.glowDanger, !at?.glide && floatingStyles.glowInstant)}
      style={{ transform: `translateY(${at?.y ?? 0}px)`, height: at?.h ?? 0, opacity: at ? 1 : 0 }}
    />
  );
}

/** A check mark that draws itself in, for the picked row. */
export function Tick(): ReactNode {
  return (
    <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true" {...stylex.props(tickStyles.svg)}>
      <path d="M3 7.5 5.75 10.25 11 4" pathLength={1} {...stylex.props(tickStyles.path)} />
    </svg>
  );
}

const draw = stylex.keyframes({ from: { strokeDashoffset: 1 }, to: { strokeDashoffset: 0 } });
const tickStyles = stylex.create({
  svg: { display: "block", fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" },
  path: {
    strokeDasharray: 1,
    animationName: { default: draw, "@media (prefers-reduced-motion: reduce)": "none" },
    animationDuration: motion.slow,
    animationDelay: "40ms",
    animationTimingFunction: layout.ease,
    animationFillMode: "both",
  },
});
