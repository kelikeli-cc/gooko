import * as stylex from "@stylexjs/stylex";
import { colors, layout, motion, radii } from "@/theme/tokens.stylex";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const columnEnter = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(6px)" },
  to: { opacity: 1, transform: "none" },
});

export const shellStyles = stylex.create({
  root: {
    height: "100%",
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    backgroundColor: colors.page,
  },
  // Matches Sidebar.styles.ts `head` (56px height, 78px left traffic-light clearance) so its controls sit level with them.
  topBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexShrink: 0,
    height: 56,
    paddingTop: 8,
    paddingRight: 20,
    paddingBottom: 0,
    paddingLeft: 78,
    WebkitAppRegion: "drag",
  },
  noDrag: {
    WebkitAppRegion: "no-drag",
  },
  langSelect: {
    width: 148,
  },
  back: {
    display: "inline-flex",
    alignItems: "center",
    alignSelf: "center",
    gap: 2,
    height: 26,
    paddingInline: 8,
    marginTop: -4,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    fontSize: 12.5,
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
    paddingRight: 24,
    paddingBottom: 24,
    paddingLeft: 24,
    WebkitAppRegion: "drag",
  },
  // A narrow column on the page, no card around it: the only shapes are its controls.
  column: {
    width: "100%",
    maxWidth: 320,
    marginInline: "auto",
    // Anchored, not centered: a block about 520px tall sits centered, anything that grows (a fold, an error, the next
    // step) grows downward and the title stays put. Slightly above center for short screens reads as centered.
    marginTop: "clamp(8px, calc(50vh - 300px), 240px)",
    marginBottom: "auto",
    display: "flex",
    flexDirection: "column",
    gap: 20,
    WebkitAppRegion: "no-drag",
    animationName: { default: columnEnter, [REDUCED_MOTION]: "none" },
    animationDuration: motion.panel,
    animationTimingFunction: layout.ease,
    animationFillMode: "both",
  },
  columnWide: {
    maxWidth: 400,
  },
  footer: {
    display: "flex",
    justifyContent: "center",
    flexShrink: 0,
    paddingTop: 16,
    WebkitAppRegion: "no-drag",
  },
  head: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 12,
    textAlign: "center",
  },
  headHero: {
    gap: 16,
  },
  headText: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 4,
    textWrap: "balance",
  },
  title: {
    margin: 0,
    fontSize: 16,
    lineHeight: 1.3,
    fontWeight: 600,
    color: colors.strong,
    letterSpacing: "-0.01em",
  },
  titleHero: {
    fontSize: 20,
    letterSpacing: "-0.015em",
  },
  subtitle: {
    margin: 0,
    fontSize: 12.5,
    lineHeight: 1.5,
    color: colors.muted,
  },
  mark: {
    display: "grid",
    placeItems: "center",
    width: 36,
    height: 36,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    borderWidth: "0.5px",
    borderStyle: "solid",
    borderColor: colors.line,
    color: colors.strong,
  },
});
