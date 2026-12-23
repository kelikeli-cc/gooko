// StyleX definitions for TurnProcess.tsx.
import * as stylex from "@stylexjs/stylex";
import { turnHeadMarker } from "@/theme/markers.stylex";
import { colors, layout, radii, typography } from "@/theme/tokens.stylex";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const thinkingPixel = stylex.keyframes({
  "0%, 100%": { opacity: 1 },
  "50%": { opacity: 0.2 },
});

export const turnProcessStyles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
  },
  head: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    width: "fit-content",
    maxWidth: "100%",
    height: 24,
    paddingTop: 0,
    paddingRight: 6,
    paddingBottom: 0,
    paddingLeft: 0,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: "transparent",
    fontSize: 12.5,
    fontWeight: 400,
    lineHeight: 1,
    // "Working for 1m 09s" ticks every second without the line shifting.
    fontVariantNumeric: "tabular-nums",
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    transitionProperty: "color",
    transitionDuration: "140ms",
    transitionTimingFunction: "ease",
  },
  headStatic: {
    cursor: "default",
    color: colors.text,
  },
  label: {
    minWidth: 0,
    // The head is set solid (line-height 1); the clip needs room for descenders ("Thinking").
    lineHeight: "16px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  labelActive: {
    color: colors.text,
  },
  chevron: {
    flexShrink: 0,
    color: {
      default: colors.faint,
      [stylex.when.ancestor(":hover", turnHeadMarker)]: colors.muted,
    },
    transitionProperty: {
      default: "rotate, color, opacity",
      [REDUCED_MOTION]: "none",
    },
    transitionDuration: "200ms, 140ms, 140ms",
    transitionTimingFunction: `${layout.ease}, ease, ease`,
  },
  chevronHidden: {
    opacity: 0,
  },
  chevronOpen: {
    rotate: "90deg",
  },
  body: {
    display: "grid",
    gridTemplateRows: "0fr",
    opacity: 0,
    transitionProperty: {
      default: "grid-template-rows, opacity",
      [REDUCED_MOTION]: "none",
    },
    transitionDuration: "240ms, 180ms",
    transitionTimingFunction: `${layout.ease}, ease`,
  },
  bodyOpen: {
    gridTemplateRows: "1fr",
    opacity: 1,
  },
  clip: {
    minHeight: 0,
    overflow: "hidden",
  },
  timeline: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    marginTop: 5,
    marginRight: 0,
    marginBottom: 6,
    marginLeft: 2,
    paddingTop: 2,
    paddingRight: 0,
    paddingBottom: 4,
    paddingLeft: 12,
    borderLeftWidth: 1,
    borderLeftStyle: "solid",
    borderLeftColor: colors.line,
  },
  window: {
    maxHeight: 400,
    overflowY: "auto",
    scrollbarWidth: "none",
    overscrollBehavior: "auto",
  },
  // The fades grow and shrink (registered lengths in base.css) instead of switching on and off.
  windowFade: (top: boolean, bottom: boolean) => ({
    "--gooko-fade-top": top ? "20px" : "0px",
    "--gooko-fade-bottom": bottom ? "20px" : "0px",
    maskImage: "linear-gradient(to bottom, transparent 0, black var(--gooko-fade-top), black calc(100% - var(--gooko-fade-bottom)), transparent 100%)",
    transitionProperty: "--gooko-fade-top, --gooko-fade-bottom",
    transitionDuration: "220ms",
    transitionTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
  }),
  status: {
    marginTop: 2,
    marginLeft: 2,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: 12.5,
    lineHeight: 1.6,
    // One line whether it has words or not: the slot stays while the turn is live.
    height: "1.6em",
    color: colors.muted,
  },
  row: {
    display: "flex",
    // The smaller tag sits on the text's baseline; one line as tall as the row keeps the text where centring put it.
    alignItems: "baseline",
    gap: 4,
    maxWidth: "100%",
    minHeight: 22,
    paddingBlock: 0,
    paddingInline: 6,
    borderWidth: 0,
    backgroundColor: "transparent",
    textAlign: "left",
    fontSize: 12.5,
    lineHeight: "22px",
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
  },
  rowText: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  rowRunning: {
    color: colors.text,
  },
  rowThought: {
    fontStyle: "italic",
  },
  rowTag: {
    flexShrink: 0,
    fontSize: 11.5,
    color: colors.muted,
  },
  rowChevron: {
    flexShrink: 0,
    alignSelf: "center",
    color: colors.faint,
    transitionProperty: "rotate",
    transitionDuration: "160ms",
  },
  rowTime: {
    flexShrink: 0,
    alignSelf: "center",
    marginLeft: 4,
    fontSize: 11,
    fontVariantNumeric: "tabular-nums",
    color: colors.faint,
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", turnHeadMarker)]: 1,
      [stylex.when.ancestor(":focus-visible", turnHeadMarker)]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: "140ms",
  },
  rowTail: {
    paddingInline: 6,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: 11.5,
    lineHeight: 1.5,
    color: colors.muted,
  },
  nested: {
    display: "flex",
    flexDirection: "column",
    paddingLeft: 10,
  },
  detail: {
    marginBlock: 4,
    marginInline: 6,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.line,
    borderRadius: radii.md,
    overflow: "hidden",
  },
  detailTitle: {
    paddingTop: 8,
    paddingInline: 10,
    fontSize: 11.5,
    color: colors.muted,
  },
  // A title with an action at its end (copy): the button sets the height, so the text keeps the plain title's place.
  detailTitleBar: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minHeight: 22,
    paddingTop: 5,
    paddingRight: 5,
  },
  detailTitleText: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  detailToggle: {
    display: "flex",
    alignItems: "center",
    gap: 3,
    width: "100%",
    paddingBottom: 0,
    borderRightWidth: 0,
    borderBottomWidth: 0,
    borderLeftWidth: 0,
    backgroundColor: "transparent",
    textAlign: "left",
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    // The card clips what is outside it: the focus ring goes inside.
    outlineOffset: -2,
  },
  detailRule: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
  },
  detailCode: {
    margin: 0,
    paddingTop: 4,
    paddingBottom: 8,
    paddingInline: 10,
    fontFamily: typography.mono,
    fontSize: 11.5,
    lineHeight: 1.55,
    color: colors.text,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  detailCodeCut: {
    paddingBottom: 2,
  },
  detailMore: {
    outlineOffset: -2,
    marginBottom: 8,
    paddingBlock: 0,
    paddingInline: 10,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: 11.5,
    color: {
      default: colors.faint,
      ":hover": colors.muted,
    },
  },
  // Before the last lines of an output: the lines it stands for are above them.
  detailMoreBefore: {
    marginTop: 2,
    marginBottom: 0,
  },
  detailLast: {
    paddingBottom: 8,
  },
  detailOutput: {
    color: colors.muted,
  },
  thought: {
    paddingBlock: 2,
    paddingInline: 6,
    fontSize: 12.5,
    lineHeight: 1.6,
    color: colors.muted,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  detailThought: {
    paddingTop: 4,
    paddingBottom: 8,
    paddingInline: 10,
  },
  narration: {
    // Holds the floated thought link.
    display: "flow-root",
    paddingBlock: 2,
    paddingInline: 6,
    fontSize: 12.5,
    lineHeight: 1.6,
    color: colors.text,
  },
  narrationThought: {
    float: "right",
    display: "inline-flex",
    alignItems: "center",
    gap: 3,
    height: 20,
    marginLeft: 12,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: 11.5,
    color: {
      default: colors.faint,
      ":hover": colors.muted,
    },
  },
  narrationThoughtLine: {
    float: "none",
    display: "flex",
    width: "fit-content",
    marginLeft: "auto",
  },
  narrationThoughtText: {
    clear: "both",
    marginTop: 2,
    paddingInline: 0,
  },
  images: {
    marginTop: 2,
    paddingTop: 2,
    paddingRight: 6,
    paddingBottom: 4,
    paddingLeft: 6,
  },
  thinkingMark: {
    display: "grid",
    gridTemplateColumns: "repeat(3, 2.5px)",
    gridAutoRows: "2.5px",
    gap: 1.5,
    placeContent: "center",
    width: 13,
    height: 13,
    flexShrink: 0,
  },
  thinkingPixel: {
    borderRadius: 0.75,
    backgroundColor: colors.accent,
    animationName: {
      default: thinkingPixel,
      [REDUCED_MOTION]: "none",
    },
    animationDuration: "1.2s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
    animationFillMode: "both",
  },
  thinkingPixelDelay: (delay: number) => ({
    animationDelay: `${delay}ms`,
  }),
});
