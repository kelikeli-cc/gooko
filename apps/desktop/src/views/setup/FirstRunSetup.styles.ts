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
  note: {
    margin: 0,
    fontSize: 12,
    color: colors.muted,
    lineHeight: 1.45,
  },
  results: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    fontSize: 12,
  },
  // Named stepper: ordered list of due steps with self-drawing checkmarks and scaleX hairline connectors.
  stepper: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  stepItem: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    flexShrink: 0,
  },
  stepCircle: {
    display: "grid",
    placeItems: "center",
    width: 18,
    height: 18,
    flexShrink: 0,
    borderRadius: "50%",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.lineStrong,
    color: colors.muted,
    fontSize: 11.5,
    fontWeight: 550,
    fontVariantNumeric: "tabular-nums",
    transitionProperty: "background-color, border-color, color",
    transitionDuration: motion.base,
    transitionTimingFunction: layout.ease,
  },
  stepCircleCurrent: {
    borderColor: colors.strong,
    color: colors.strong,
  },
  stepCircleDone: {
    borderColor: colors.button,
    backgroundColor: colors.button,
    color: colors.onButton,
  },
  stepLabel: {
    fontSize: 12,
    color: colors.muted,
    whiteSpace: "nowrap",
    transitionProperty: "color",
    transitionDuration: motion.base,
    transitionTimingFunction: layout.ease,
  },
  stepLabelCurrent: {
    color: colors.strong,
    fontWeight: 550,
  },
  // A short fixed hairline: two or three steps read as a sequence, not as a progress bar across the card.
  connector: {
    position: "relative",
    flexShrink: 0,
    width: 28,
    height: 2,
    marginInline: 2,
    borderRadius: 2,
    backgroundColor: colors.line,
    overflow: "hidden",
  },
  connectorFill: {
    position: "absolute",
    inset: 0,
    borderRadius: 2,
    backgroundColor: colors.ink,
    transformOrigin: "left center",
    transform: "scaleX(0)",
    transitionProperty: "transform",
    transitionDuration: motion.panel,
    transitionTimingFunction: layout.ease,
  },
  connectorFillDone: {
    transform: "scaleX(1)",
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
  verifyPanel: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    padding: 12,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    borderWidth: "0.5px",
    borderStyle: "solid",
    borderColor: colors.line,
  },
  verifyHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  verifyLabel: {
    fontSize: 12,
    fontWeight: 550,
    color: colors.strong,
  },
  verifiedRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minWidth: 0,
  },
  verifiedLogo: {
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: 32,
    height: 32,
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
