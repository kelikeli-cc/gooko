import * as stylex from "@stylexjs/stylex";
import { colors, fontSize, layout, lineHeight, motion, radii, shadows } from "@/theme/tokens.stylex";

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
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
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
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
    overflowWrap: "anywhere",
  },
  /** A step's title and its controls, moving as one. */
  step: { display: "flex", flexDirection: "column", gap: 24 },
  more: { alignSelf: "flex-start", marginTop: -6 },
  // The proxy found on this Mac, as a fact to agree with.
  found: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minHeight: 48,
    paddingBlock: 8,
    paddingInlineStart: 12,
    paddingInlineEnd: 10,
    borderRadius: radii.lg,
    backgroundColor: colors.tray,
  },
  foundIcon: { flexShrink: 0, color: colors.muted },
  foundAddress: { flex: 1, minWidth: 0, fontSize: fontSize.body, lineHeight: lineHeight.body, color: colors.strong, overflowWrap: "anywhere" },
  verifiedRow: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    minWidth: 0,
    paddingBlock: 12,
    paddingInlineStart: 12,
    paddingInlineEnd: 16,
    borderRadius: radii.lg,
    backgroundColor: colors.tray,
  },
  verifiedLogo: {
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: 32,
    height: 32,
    borderRadius: radii.sm,
    backgroundColor: colors.card,
    boxShadow: shadows.card,
    color: colors.ink,
  },
  verifiedText: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    minWidth: 0,
    flex: 1,
  },
  verifiedModel: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.strong,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  verifiedProvider: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
});
