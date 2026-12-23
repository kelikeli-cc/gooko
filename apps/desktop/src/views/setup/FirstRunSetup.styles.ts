import * as stylex from "@stylexjs/stylex";
import { colors, layout, motion, radii } from "@/theme/tokens.stylex";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const slideForward = stylex.keyframes({
  from: { opacity: 0, transform: "translateX(10px)" },
  to: { opacity: 1, transform: "translateX(0)" },
});

const slideBack = stylex.keyframes({
  from: { opacity: 0, transform: "translateX(-10px)" },
  to: { opacity: 1, transform: "translateX(0)" },
});

export const setupStyles = stylex.create({
  results: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    fontSize: 12,
  },
  paneForward: {
    animationName: { default: slideForward, [REDUCED_MOTION]: "none" },
    animationDuration: motion.base,
    animationTimingFunction: layout.ease,
    animationFillMode: "both",
  },
  paneBack: {
    animationName: { default: slideBack, [REDUCED_MOTION]: "none" },
    animationDuration: motion.base,
    animationTimingFunction: layout.ease,
    animationFillMode: "both",
  },
  alertBody: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    minWidth: 0,
  },
  detail: {
    fontSize: 11.5,
    opacity: 0.85,
    overflowWrap: "anywhere",
  },
  /** A step's title and its controls, moving as one. */
  step: { display: "flex", flexDirection: "column", gap: 28 },
  // A borderless button's text starts where the column does.
  flushStart: { marginInlineStart: -18 },
  more: {
    alignSelf: "flex-start",
    padding: 0,
    marginTop: -8,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: 13,
    color: { default: colors.muted, ":hover": colors.ink },
    transitionProperty: "color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  // The proxy found on this Mac, as a fact to agree with.
  found: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minHeight: 48,
    paddingBlock: 8,
    paddingInlineStart: 14,
    paddingInlineEnd: 10,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
  },
  foundIcon: { flexShrink: 0, color: colors.muted },
  foundAddress: { flex: 1, minWidth: 0, fontSize: 13, color: colors.strong, overflowWrap: "anywhere" },
  verifiedRow: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    minWidth: 0,
    paddingBlock: 12,
    paddingInline: 14,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
  },
  verifiedLogo: {
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: 36,
    height: 36,
    borderRadius: radii.sm,
    backgroundColor: colors.card,
    borderWidth: "0.5px",
    borderStyle: "solid",
    borderColor: colors.line,
    color: colors.strong,
  },
  verifiedText: {
    display: "flex",
    flexDirection: "column",
    gap: 1,
    minWidth: 0,
    flex: 1,
  },
  verifiedModel: {
    fontSize: 14,
    fontWeight: 550,
    color: colors.strong,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  verifiedProvider: {
    fontSize: 12,
    color: colors.muted,
  },
});
