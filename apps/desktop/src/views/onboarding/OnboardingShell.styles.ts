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
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: { default: "46%", [NARROW]: "100%" },
    minWidth: 0,
    minHeight: 0,
  },
  aside: {
    display: { default: "block", [NARROW]: "none" },
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "54%",
    minWidth: 0,
    padding: 10,
    WebkitAppRegion: "drag",
  },
  // Matches Sidebar.styles.ts `head` (56px height, 78px left traffic-light clearance) so its content sits level with them.
  topBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    flexShrink: 0,
    height: 56,
    paddingTop: 8,
    paddingRight: 28,
    paddingLeft: 78,
    WebkitAppRegion: "drag",
  },
  foot: {
    display: "flex",
    flexShrink: 0,
    paddingTop: 8,
    paddingBottom: 16,
    paddingInline: 20,
    WebkitAppRegion: "drag",
  },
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
    alignSelf: "flex-start",
    gap: 2,
    height: 28,
    paddingInline: 8,
    // The arrow lines up with the text it sits over.
    marginInlineStart: -10,
    marginBottom: -12,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    fontSize: 13,
    color: { default: colors.muted, ":hover": colors.strong },
    transitionProperty: "color, background-color",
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
    display: "flex",
    flexDirection: "column",
    paddingTop: 8,
    paddingBottom: 24,
    paddingInline: 40,
    WebkitAppRegion: "drag",
  },
  column: {
    width: "100%",
    maxWidth: 420,
    marginInline: "auto",
    // Anchored, not centered: a block about 400px tall sits centered, anything that grows (a fold, an error, the next
    // step) grows downward and the title stays put.
    marginTop: "clamp(8px, calc(50vh - 270px), 240px)",
    marginBottom: "auto",
    display: "flex",
    flexDirection: "column",
    gap: 28,
    WebkitAppRegion: "no-drag",
    animationName: { default: columnEnter, [REDUCED_MOTION]: "none" },
    animationDuration: motion.panel,
    animationTimingFunction: layout.ease,
    animationFillMode: "both",
  },
  head: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 8,
  },
  headIcon: { display: "flex", marginBottom: 12 },
  title: {
    margin: 0,
    fontSize: 24,
    lineHeight: "32px",
    fontWeight: 600,
    color: colors.strong,
    letterSpacing: "-0.015em",
    textWrap: "balance",
  },
  subtitle: {
    margin: 0,
    fontSize: 14,
    lineHeight: "22px",
    color: colors.text,
    textWrap: "pretty",
  },
});
