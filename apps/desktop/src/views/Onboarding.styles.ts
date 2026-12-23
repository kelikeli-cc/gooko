import * as stylex from "@stylexjs/stylex";
import { colors, layout, motion, radii, typography } from "@/theme/tokens.stylex";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const paneForward = stylex.keyframes({
  from: { opacity: 0, transform: "translateX(10px)" },
  to: { opacity: 1, transform: "translateX(0)" },
});

const paneBack = stylex.keyframes({
  from: { opacity: 0, transform: "translateX(-10px)" },
  to: { opacity: 1, transform: "translateX(0)" },
});

const noteIn = stylex.keyframes({ from: { opacity: 0 } });

export const styles = stylex.create({
  alert: {
    display: "flex",
    alignItems: "flex-start",
    gap: 8,
    paddingBlock: 10,
    paddingInline: 12,
    borderRadius: radii.md,
    backgroundColor: colors.chip,
    color: colors.ink,
    fontSize: 13,
    lineHeight: "20px",
    overflowWrap: "anywhere",
  },
  alertIcon: {
    flexShrink: 0,
    marginTop: 2,
    color: colors.warn,
  },
  choices: {
    display: "flex",
    flexDirection: "column",
    gap: 16,
  },
  otherWay: { display: "flex", flexWrap: "wrap", columnGap: 4, margin: 0, fontSize: 13, lineHeight: "20px", color: colors.muted },
  otherWayLink: {
    // Easier to hit than the word is tall, without moving it.
    position: "relative",
    "::after": { content: '""', position: "absolute", insetBlock: -8, insetInline: -6 },
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: "transparent",
    fontSize: "inherit",
    lineHeight: "inherit",
    fontWeight: 500,
    color: colors.strong,
    textDecorationLine: { default: "none", ":hover": "underline" },
    textUnderlineOffset: "3px",
    opacity: { default: null, ":disabled": 0.5 },
  },
  choiceNote: {
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
    margin: 0,
    fontSize: 13,
    color: colors.muted,
  },
  pane: {
    display: "flex",
    flexDirection: "column",
    gap: 20,
  },
  paneForward: {
    animationName: { default: paneForward, [REDUCED_MOTION]: "none" },
    animationDuration: motion.base,
    animationTimingFunction: layout.ease,
    animationFillMode: "both",
  },
  paneBack: {
    animationName: { default: paneBack, [REDUCED_MOTION]: "none" },
    animationDuration: motion.base,
    animationTimingFunction: layout.ease,
    animationFillMode: "both",
  },
  networkTip: {
    margin: 0,
    fontSize: 12,
    lineHeight: 1.45,
    color: colors.muted,
  },
  statusPanel: {
    display: "flex",
    flexDirection: "column",
    gap: 28,
  },
  checking: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    paddingBlock: 12,
    paddingInline: 0,
    fontSize: 12.5,
    color: colors.muted,
  },
  statusRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
  },
  desc: {
    margin: 0,
    fontSize: 13,
    color: colors.text,
    lineHeight: "20px",
    textWrap: "pretty",
  },
  // What installing means: a word in ink and a sentence each, so it can be read at a glance or in full.
  // Quiet beside the button: the line is read first.
  noteLink: {
    color: { default: "inherit", ":hover": colors.ink },
    whiteSpace: "nowrap",
    textDecorationLine: "underline",
    textDecorationColor: colors.hint,
    textUnderlineOffset: 3,
  },
  // Under its button, closer than the panel's own gap.
  installNote: {
    margin: 0,
    marginTop: -12,
    fontSize: 12,
    lineHeight: "18px",
    color: colors.muted,
    textWrap: "balance",
    animationName: { default: noteIn, [REDUCED_MOTION]: "none" },
    animationDuration: motion.panel,
    animationTimingFunction: layout.ease,
  },
  mountNote: {
    display: "flex",
    alignItems: "flex-start",
    gap: 8,
    paddingBlock: 10,
    paddingInline: 12,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    boxShadow: `0 0 0 0.5px ${colors.line}`,
    fontSize: 12.5,
    color: colors.ink,
    overflowWrap: "anywhere",
  },
  mountNoteIcon: {
    flexShrink: 0,
    marginTop: 2,
    color: colors.warn,
  },
  banner: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingTop: 8,
    paddingRight: 10,
    paddingBottom: 8,
    paddingLeft: 12,
    borderRadius: radii.md,
    backgroundColor: colors.accentSoft,
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
    color: colors.accent,
    fontSize: 12,
  },
  infoBanner: {
    justifyContent: "flex-start",
  },
  // The host to check, a row each on the same ground as setup's other boxes.
  confirmBox: {
    margin: 0,
    display: "flex",
    flexDirection: "column",
    borderRadius: radii.lg,
    backgroundColor: colors.tray,
  },
  confirmRow: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 12,
    paddingBlock: 12,
    marginInline: 14,
  },
  confirmRowRule: {
    borderTopWidth: "0.5px",
    borderTopStyle: "solid",
    borderTopColor: colors.line,
  },
  confirmLabel: {
    flexShrink: 0,
    fontSize: 13,
    color: colors.text,
    whiteSpace: "nowrap",
  },
  confirmValue: {
    margin: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: 4,
    minWidth: 0,
    textAlign: "end",
  },
  confirmCode: {
    fontSize: 12.5,
    color: colors.strong,
    overflowWrap: "anywhere",
  },
  urlTried: {
    display: "inline-flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
    minWidth: 0,
  },
  urlWhy: {
    fontSize: 11.5,
    color: colors.ink,
  },
  // The main action first, then the others beside it as text; they wrap in a language that needs the room.
  actions: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 },
  // First-run setup has one thing to press a page, so its buttons are larger than the app's.
  cta: { height: 36, minWidth: 88, paddingInline: 16, borderRadius: radii.md, fontSize: 13 },
  // The way out of a step, not one of its answers.
  leave: { minWidth: 0, color: colors.muted },
  // How to get the link, numbered, with a line from one step to the next.
  howTo: { display: "flex", flexDirection: "column", gap: 14, margin: 0, padding: 0, listStyleType: "none" },
  how: {
    position: "relative",
    display: "flex",
    gap: 12,
    fontSize: 13,
    lineHeight: "22px",
    color: colors.text,
    "::before": {
      content: { default: '""', ":last-child": "none" },
      position: "absolute",
      insetInlineStart: 10.5,
      top: 26,
      bottom: -10,
      width: 1,
      backgroundColor: colors.line,
    },
  },
  howNumber: {
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: 22,
    height: 22,
    borderRadius: "50%",
    backgroundColor: colors.tray,
    fontSize: 12,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    color: colors.ink,
  },
  linkRow: { display: "flex", alignItems: "flex-start", gap: 8 },
  linkField: { flex: 1, minWidth: 0 },
  linkPaste: { height: 36, paddingInline: 14, borderRadius: 8 },
  menuPath: {
    color: colors.ink,
  },
  // No device paired yet: a quiet disclosure under the field's hint, starting where the hint does (the chevron trails).
  remoteGuide: {
    display: "flex",
    flexDirection: "column",
    fontSize: 13,
    lineHeight: "20px",
    color: colors.muted,
  },
  devFoldToggle: {
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
    width: "fit-content",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: "inherit",
    lineHeight: "inherit",
    color: { default: colors.muted, ":hover": colors.ink },
    transitionProperty: "color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  devFoldChevron: {
    flexShrink: 0,
    color: colors.hint,
    transitionProperty: "transform",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  devFoldChevronOpen: {
    transform: "rotate(90deg)",
  },
  fold: {
    display: "grid",
    gridTemplateRows: "0fr",
    opacity: 0,
    // It hangs from its column, over the ground that drags the window: what it holds is pressed, not dragged.
    WebkitAppRegion: "no-drag",
    transitionProperty: "grid-template-rows, opacity",
    transitionDuration: { default: motion.base, "@media (prefers-reduced-motion: reduce)": "0s" },
    transitionTimingFunction: layout.ease,
  },
  foldOpen: {
    gridTemplateRows: "1fr",
    opacity: 1,
  },
  /** The fold's one child: a grid row that closes to nothing. */
  remoteGuideBody: {
    minHeight: 0,
    overflow: "hidden",
  },
  remoteGuideParagraph: {
    margin: 0,
    paddingTop: 6,
    lineHeight: "20px",
    textWrap: "pretty",
  },
  remoteGuideCode: {
    paddingBlock: 1,
    paddingInline: 5,
    borderRadius: radii.xs,
    backgroundColor: colors.chip,
    color: colors.ink,
    fontFamily: typography.mono,
    fontSize: 11.5,
  },
});
