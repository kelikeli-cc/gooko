// StyleX definitions for TurnProcess.tsx.
import * as stylex from "@stylexjs/stylex";
import { turnHeadMarker } from "@/theme/markers.stylex";
import { colors, controlHeight, focusRing, fontSize, layout, lineHeight, motion, radii, typography } from "@/theme/tokens.stylex";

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
    gap: 6,
    width: "fit-content",
    maxWidth: "100%",
    // As high as its words, so what is around it decides the room; a press a little beside them counts too, 24 px high.
    position: "relative",
    height: lineHeight.body,
    "::after": { content: '""', position: "absolute", insetInline: 0, insetBlock: -2 },
    paddingTop: 0,
    paddingRight: 6,
    paddingBottom: 0,
    paddingLeft: 0,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: "transparent",
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 400,
    // "Working for 1m 09s" ticks every second without the line shifting.
    fontVariantNumeric: "tabular-nums",
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    transitionProperty: "color",
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
  headStatic: {
    cursor: "default",
    color: colors.text,
  },
  label: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  labelActive: {
    color: colors.text,
  },
  triggerDot: {
    width: 6,
    height: 6,
    borderRadius: "50%",
    backgroundColor: colors.faint,
    flexShrink: 0,
  },
  chevron: {
    color: {
      default: colors.faint,
      [stylex.when.ancestor(":hover", turnHeadMarker)]: colors.muted,
    },
  },
  chevronHidden: {
    opacity: 0,
  },
  timeline: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    marginTop: 6,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 2,
    paddingTop: 2,
    paddingRight: 0,
    paddingBottom: 2,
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
    transitionDuration: motion.panel,
    transitionTimingFunction: layout.ease,
  }),
  status: {
    marginTop: 6,
    marginLeft: 2,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    // One line whether it has words or not: the slot stays while the turn is live.
    height: lineHeight.body,
    color: colors.muted,
  },
  row: {
    // The window clips what is outside it: the focus ring goes inside.
    outlineOffset: focusRing.inside,
    display: "flex",
    // The smaller tag sits on the text's baseline; one line as tall as the row keeps the text where centring put it.
    alignItems: "baseline",
    gap: 4,
    maxWidth: "100%",
    minHeight: controlHeight.sm,
    paddingBlock: 0,
    paddingInline: 6,
    borderWidth: 0,
    backgroundColor: "transparent",
    textAlign: "left",
    fontSize: fontSize.body,
    lineHeight: controlHeight.sm,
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
    fontSize: fontSize.small,
    color: colors.muted,
  },
  rowChevron: {
    alignSelf: "center",
    color: colors.faint,
  },
  rowTime: {
    flexShrink: 0,
    alignSelf: "center",
    marginLeft: 4,
    fontSize: fontSize.caption,
    lineHeight: lineHeight.caption,
    fontVariantNumeric: "tabular-nums",
    color: colors.faint,
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", turnHeadMarker)]: 1,
      [stylex.when.ancestor(":focus-visible", turnHeadMarker)]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: motion.fast,
  },
  rowTail: {
    paddingInline: 6,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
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
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  // A title with an action at its end (copy): the button sets the height, so the text keeps the plain title's place.
  detailTitleBar: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minHeight: 26,
    paddingTop: 6,
    paddingRight: 4,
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
    gap: 4,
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
    outlineOffset: focusRing.inside,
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
    fontSize: fontSize.code,
    lineHeight: lineHeight.code,
    color: colors.text,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  detailCodeCut: {
    paddingBottom: 2,
  },
  detailMore: {
    outlineOffset: focusRing.inside,
    marginBottom: 8,
    paddingBlock: 0,
    paddingInline: 10,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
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
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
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
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.text,
  },
  narrationThought: {
    // The window clips what is outside it: the focus ring goes inside.
    outlineOffset: focusRing.inside,
    float: "right",
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    height: lineHeight.body,
    marginLeft: 12,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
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
  // Drawn: nine dots in the box of a letter.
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
