import * as stylex from "@stylexjs/stylex";
import { bubbleColors, colors, layout, motion, radii, shadows } from "@/theme/tokens.stylex";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;
/** Drawn at the size of the app itself, so it is no louder than the page beside it; only a large window has room for more. */
const LARGE = "@media (min-width: 1500px) and (min-height: 900px)" as const;

const arrive = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(8px)" },
  to: { opacity: 1, transform: "none" },
});
const appear = stylex.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });
const vanish = stylex.keyframes({ from: { opacity: 1 }, to: { opacity: 0 } });
// A message leaves from where it was typed.
const send = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(12px) scale(0.96)" },
  to: { opacity: 1, transform: "none" },
});
// From the computer behind to the phone.
const comeOver = stylex.keyframes({
  from: { opacity: 0, transform: "translateX(-18px)" },
  to: { opacity: 1, transform: "none" },
});
// Two things fading in one over the other would show through each other: they fade as one picture, and what is nearer
// comes a longer way.
const settleFar = stylex.keyframes({ from: { transform: "translateY(8px)" }, to: { transform: "none" } });
const settleNear = stylex.keyframes({ from: { transform: "translateY(28px)" }, to: { transform: "none" } });
const pop = stylex.keyframes({
  from: { opacity: 0, transform: "scale(0.9)" },
  to: { opacity: 1, transform: "none" },
});

// Everything is drawn as it ends up, and held back by its animation until its time: with reduced motion the scene is
// simply finished.
export const sceneStyles = stylex.create({
  stage: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    height: "100%",
    paddingInline: 40,
    overflow: "hidden",
    borderRadius: radii.md,
    backgroundColor: colors.stage,
    backgroundImage: colors.stageWash,
    userSelect: "none",
    // As the column beside it: a little above the middle.
    "::before": { content: '""', flexGrow: 4 },
    "::after": { content: '""', flexGrow: 5 },
  },
  scene: {
    display: "flex",
    flexDirection: "column",
    gap: 16,
    flexShrink: 0,
    width: "100%",
    maxWidth: 440,
    zoom: { default: 1, [LARGE]: 1.25 },
    fontSize: 13,
    lineHeight: "20px",
    color: colors.ink,
    // Time to watch one through and read it; then it goes, all at once, before the next comes.
    animationName: { default: vanish, [REDUCED_MOTION]: "none" },
    animationDelay: "8s",
    animationDuration: "240ms",
    animationTimingFunction: layout.ease,
    animationFillMode: "forwards",
  },

  at: (ms: number) => ({ animationDelay: `${ms}ms` }),
  wide: (width: string) => ({ width }),
  send: {
    transformOrigin: "100% 100%",
    animationName: { default: send, [REDUCED_MOTION]: "none" },
    animationDuration: "320ms",
    animationTimingFunction: layout.ease,
    animationFillMode: "backwards",
  },
  comeOver: {
    animationName: { default: comeOver, [REDUCED_MOTION]: "none" },
    animationDuration: "420ms",
    animationTimingFunction: layout.ease,
    animationFillMode: "backwards",
  },
  arrive: {
    animationName: { default: arrive, [REDUCED_MOTION]: "none" },
    animationDuration: "360ms",
    animationTimingFunction: layout.ease,
    animationFillMode: "backwards",
  },
  settle: {
    animationName: { default: settleFar, [REDUCED_MOTION]: "none" },
    animationDuration: "560ms",
    animationTimingFunction: layout.ease,
    animationFillMode: "backwards",
  },
  near: { animationName: { default: settleNear, [REDUCED_MOTION]: "none" } },
  fadeIn: {
    animationName: { default: appear, [REDUCED_MOTION]: "none" },
    animationDuration: motion.panel,
    animationTimingFunction: layout.ease,
    animationFillMode: "backwards",
  },
  asOne: { animationDuration: "420ms" },

  // What the person says.
  ask: {
    alignSelf: "flex-end",
    maxWidth: "88%",
    paddingBlock: 9,
    paddingInline: 14,
    borderRadius: radii.lg,
    backgroundColor: bubbleColors.bg,
    color: bubbleColors.ink,
  },
  reply: { color: colors.strong, textWrap: "pretty" },

  // What Gooko does about it.
  card: {
    display: "flex",
    flexDirection: "column",
    gap: 14,
    padding: 16,
    borderRadius: radii.lg,
    backgroundColor: colors.stageCard,
    boxShadow: shadows.pop,
  },
  cardHead: { display: "flex", alignItems: "center", gap: 10, fontWeight: 500, color: colors.strong },
  step: { display: "flex", alignItems: "center", gap: 9, color: colors.text },
  mark: { display: "grid", flexShrink: 0, placeItems: "center", width: 16, height: 16 },
  // A ring has room around it; this puts its line on the edge of the text over it.
  flush: { marginInlineStart: -1 },
  marked: { display: "grid", gridArea: "1 / 1", placeItems: "center" },
  busy: {
    opacity: 0,
    color: colors.muted,
    animationName: { default: vanish, [REDUCED_MOTION]: "none" },
    animationDuration: motion.fast,
    animationFillMode: "backwards",
  },
  done: {
    color: colors.ok,
    animationName: { default: pop, [REDUCED_MOTION]: "none" },
    animationDuration: motion.panel,
    animationTimingFunction: layout.ease,
    animationFillMode: "backwards",
  },
  failed: { color: colors.warn },
  // Two texts in one place, the second instead of the first.
  turn: { display: "grid" },
  strong: { color: colors.strong },
  quiet: { color: colors.muted },
  when: { display: "inline-flex", alignItems: "center", gap: 5, marginInlineStart: "auto", fontSize: 12, fontWeight: 400, color: colors.muted },
  // Closer to the step that found them than to the one after.
  list: {
    display: "flex",
    flexDirection: "column",
    marginTop: -6,
    marginBottom: 2,
    gap: 8,
    paddingBlock: 9,
    paddingInline: 12,
    borderRadius: radii.sm,
    backgroundColor: colors.chip,
  },
  point: { color: colors.text },
  problem: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, color: colors.strong },
  outcome: { display: "grid", flexShrink: 0, justifyItems: "end", fontSize: 12 },

  // The computer at home, and the phone in hand over it.
  // One size of text in both, a step under the scenes that are drawn at full size; weight and color tell its parts apart.
  away: { position: "relative", display: "flex", justifyContent: "flex-end", fontSize: 12, lineHeight: "18px" },
  desktop: {
    position: "absolute",
    top: 52,
    insetInlineStart: 0,
    width: 300,
    borderRadius: radii.md,
    backgroundColor: colors.stageCard,
    boxShadow: shadows.pop,
    overflow: "hidden",
  },
  desktopHead: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    height: 38,
    paddingInline: 22,
    fontWeight: 500,
    color: colors.muted,
    backgroundColor: colors.chip,
  },
  lights: { display: "flex", gap: 6 },
  light: { width: 8, height: 8, borderRadius: "50%", backgroundColor: colors.chipHover },
  files: { display: "flex", flexDirection: "column", gap: 2, padding: 8 },
  fileRow: { position: "relative", display: "flex", alignItems: "center", gap: 10, height: 36, paddingInline: 10, color: colors.strong },
  fileArt: { position: "relative", display: "grid", flexShrink: 0, placeItems: "center", width: 20, color: colors.muted },
  fileName: { position: "relative" },
  found: { position: "absolute", inset: 0, borderRadius: radii.sm, backgroundColor: colors.select },
  // One edge, and the bar at the foot every phone has: enough to say what it is.
  phone: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: 12,
    width: 224,
    paddingTop: 20,
    paddingBottom: 20,
    paddingInline: 16,
    borderRadius: 20,
    backgroundColor: colors.stageCard,
    boxShadow: shadows.modal,
    "::after": {
      content: '""',
      position: "absolute",
      bottom: 7,
      insetInlineStart: "50%",
      width: 72,
      height: 3,
      borderRadius: radii.pill,
      backgroundColor: colors.chipHover,
      transform: "translateX(-50%)",
    },
  },
  phoneHead: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 4,
    paddingBottom: 6,
    fontWeight: 500,
    color: colors.strong,
  },
  // Eleven characters to a line, so that the question breaks between words.
  phoneAsk: { maxWidth: 160, paddingBlock: 8, paddingInline: 12 },
  // What Gooko did follows the question at a distance, and what it found belongs to it.
  phoneStep: { display: "flex", flexDirection: "column", gap: 8, marginTop: 4 },
  phoneComposer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 8,
    paddingBlock: 5,
    paddingInlineStart: 12,
    paddingInlineEnd: 5,
    borderRadius: radii.pill,
    boxShadow: shadows.control,
    color: colors.hint,
  },
  phoneSend: { display: "grid", placeItems: "center", width: 24, height: 24, borderRadius: "50%", backgroundColor: colors.button, color: colors.onButton },
  // One edge for all it says, the one the composer's text has too. Lines of text bring room of their own above and below.
  attachment: { display: "flex", flexDirection: "column", gap: 4, paddingBlock: 9, paddingInline: 12, borderRadius: radii.md, backgroundColor: colors.chip },
  attachmentName: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, paddingBottom: 2, fontWeight: 500, color: colors.strong },
  line: { display: "block", flexShrink: 0, height: 5, borderRadius: radii.pill, backgroundColor: colors.chipHover },

  // Two tasks side by side.
  pair: { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 },
  task: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    borderRadius: radii.lg,
    backgroundColor: colors.stageCard,
    boxShadow: shadows.pop,
  },
  taskBody: { display: "flex", flexDirection: "column", gap: 10, padding: 16 },
  taskTitle: { paddingBottom: 2, fontWeight: 500, color: colors.strong },
  taskFoot: {
    display: "grid",
    alignItems: "center",
    height: 42,
    paddingInline: 16,
    borderTopWidth: "0.5px",
    borderTopStyle: "solid",
    borderTopColor: colors.line,
    fontSize: 12,
  },
  status: { gridArea: "1 / 1" },
  over: { fontWeight: 500, color: colors.strong },
});
