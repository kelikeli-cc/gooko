import * as stylex from "@stylexjs/stylex";
import { colors, layout, motion, radii } from "@/theme/tokens.stylex";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;
const appear = stylex.keyframes({ from: { opacity: 0 } });

export const signInStyles = stylex.create({
  // One card for the three: they are answers to one question. A plain ground without an edge, as every card of setup.
  list: {
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    borderRadius: radii.lg,
    backgroundColor: colors.tray,
  },
  // On its ground, which its skeleton already drew.
  appear: {
    display: "flex",
    flexDirection: "column",
    animationName: { default: appear, [REDUCED_MOTION]: "none" },
    animationDuration: motion.panel,
    animationTimingFunction: layout.ease,
    animationFillMode: "backwards",
  },
  failed: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingBlock: 10,
    paddingInline: 14,
  },
  row: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 14,
    width: "100%",
    minHeight: 48,
    paddingBlock: 12,
    paddingInline: 16,
    borderWidth: 0,
    backgroundColor: { default: "transparent", ":hover:not(:disabled)": colors.trayHover, ":active:not(:disabled)": colors.select },
    color: colors.strong,
    textAlign: "start",
    outlineOffset: -2,
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
    // From the names on, as in a settings list.
    "::before": {
      content: { default: '""', ":first-child": "none" },
      position: "absolute",
      top: 0,
      insetInlineStart: 50,
      insetInlineEnd: 0,
      height: "0.5px",
      backgroundColor: colors.line,
    },
  },
  rowText: { display: "flex", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: 12, flex: 1, minWidth: 0 },
  text: { display: "flex", flexDirection: "column", gap: 1, flex: 1, minWidth: 0 },
  title: { fontSize: 13, lineHeight: "20px", fontWeight: 500, color: colors.strong, overflowWrap: "anywhere" },
  desc: { fontSize: 13, lineHeight: "20px", color: colors.muted, overflowWrap: "anywhere" },
  chevron: {
    flexShrink: 0,
    color: colors.hint,
    transform: { default: null, [stylex.when.ancestor(":hover")]: "translateX(2px)" },
    transitionProperty: "transform",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  more: { display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" },
  moreRow: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: 14,
    height: 36,
    paddingInline: 16,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: { default: "transparent", ":hover:not(:disabled)": colors.hover, ":active:not(:disabled)": colors.select },
    fontSize: 13,
    color: colors.ink,
    textAlign: "start",
    outlineOffset: -2,
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  // Right under its toggle, which stays where it was pressed.
  fold: { marginTop: -12 },
  // As wide as the list's logos, so the names line up with theirs.
  moreMark: { display: "grid", flexShrink: 0, placeItems: "center", width: 20, color: colors.muted },
  foot: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 },
  // As tall as the row, its button and the way out from the start: they come a moment later, and the page is centered.
  pane: { minHeight: 144 },
  toggle: { gap: 4, fontSize: 13, lineHeight: "20px" },
});
