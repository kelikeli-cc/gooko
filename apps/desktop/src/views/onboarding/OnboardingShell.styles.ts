import * as stylex from "@stylexjs/stylex";
import { colors, layout, motion, radii, shadows } from "@/theme/tokens.stylex";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;
/** Below this the picture would leave neither half enough room. */
const NARROW = "@media (max-width: 999px)" as const;

const columnEnter = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(6px)" },
  to: { opacity: 1, transform: "none" },
});

export const shellStyles = stylex.create({
  root: {
    display: "flex",
    height: "100%",
    minHeight: 0,
    backgroundColor: colors.panel,
  },
  main: {
    display: "flex",
    flexDirection: "column",
    // Whole pixels, or everything on this half is drawn between two of them.
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: { default: "round(46%, 2px)", [NARROW]: "100%" },
    minWidth: 0,
    minHeight: 0,
  },
  aside: {
    display: { default: "block", [NARROW]: "none" },
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    // As the app's own panel stands in the window, so nothing moves when setup ends.
    padding: layout.gap,
    WebkitAppRegion: "drag",
  },
  // Everything on the left half keeps to one measure, so the bars and the text share their edges.
  measure: { display: "flex", width: "100%", maxWidth: 420, marginInline: "auto" },
  toEnd: { justifyContent: "flex-end" },
  // As tall as Sidebar.styles.ts `head`, so its content sits level with the window's own buttons.
  topBar: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    height: 56,
    paddingTop: 8,
    paddingInline: 34,
    WebkitAppRegion: "drag",
  },
  // The window's own corner, under its buttons, not the text's measure: the language belongs to the app, not to the step.
  foot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexShrink: 0,
    paddingTop: 8,
    paddingBottom: 12,
    paddingInline: 12,
    WebkitAppRegion: "drag",
  },
  offline: { paddingInlineEnd: 22, fontSize: 12 },
  // Quiet: it is there for who needs it, not one of the page's choices.
  langSelect: {
    width: "auto",
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    boxShadow: { default: "none", ":focus-visible": shadows.fieldFocus },
    color: colors.muted,
    WebkitAppRegion: "no-drag",
  },
  back: {
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
    height: 28,
    paddingInline: 8,
    // The arrow lines up with the text it sits over.
    marginInlineStart: -11,
    marginBottom: -4,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    fontSize: 13,
    color: { default: colors.muted, ":hover": colors.strong },
    transform: { default: null, ":active:not(:disabled)": "scale(0.97)" },
    transitionProperty: "color, background-color, transform",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
    opacity: { default: null, ":disabled": 0.5 },
  },
  scroll: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    overflowX: "hidden",
    scrollbarWidth: "thin",
    paddingInline: 34,
    // What is left over goes a little more under the column than over it: the middle of a page looks low. In a short
    // window there is none, and the column starts at the top and scrolls. Rows, not boxes before and after: a box after
    // the column would drag the window too, and take the mouse from a fold that hangs into it (`hang`).
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "minmax(8px, 4fr) auto minmax(24px, 5fr)",
    WebkitAppRegion: "drag",
  },
  column: {
    // Over the room left under it, which an opened fold reaches into (`hang`).
    position: "relative",
    zIndex: 1,
    width: "100%",
    maxWidth: 420,
    marginInline: "auto",
    gridRow: 2,
    display: "flex",
    flexDirection: "column",
    gap: 24,
    WebkitAppRegion: "no-drag",
    animationName: { default: columnEnter, [REDUCED_MOTION]: "none" },
    animationDuration: motion.panel,
    animationTimingFunction: layout.ease,
    animationFillMode: "backwards",
  },
  // In the place of its skeleton: it is there already.
  still: { animationName: "none" },
  // Over the title: Gooko's face or the way back.
  over: { display: "flex", marginBottom: -8 },
  // Around a fold that ends a screen: opened, it hangs from the column without moving what is centered.
  hang: { height: 0 },
  head: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 6,
  },
  title: {
    margin: 0,
    fontSize: 20,
    lineHeight: "28px",
    fontWeight: 600,
    color: colors.strong,
    letterSpacing: "-0.015em",
    textWrap: "balance",
  },
  tagline: { marginTop: -6, color: colors.muted },
  subtitle: {
    margin: 0,
    fontSize: 13,
    lineHeight: "20px",
    color: colors.muted,
    // Two lines of a like length, not a word left alone on the second.
    textWrap: "balance",
  },
});
