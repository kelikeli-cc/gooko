import * as stylex from "@stylexjs/stylex";
import { bubbleColors, colors, layout, motion, radii, shadows } from "@/theme/tokens.stylex";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;
/** The scene grows with its stage: as drawn in the smallest window, larger in the usual one and in a large one. */
const USUAL = "@media (min-width: 1200px) and (min-height: 740px)" as const;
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
const pop = stylex.keyframes({
  from: { opacity: 0, transform: "scale(0.8)" },
  to: { opacity: 1, transform: "none" },
});
const write = stylex.keyframes({ from: { transform: "scaleX(0)" }, to: { transform: "none" } });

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
    maxWidth: 420,
    zoom: { default: 1, [USUAL]: 1.15, [LARGE]: 1.35 },
    fontSize: 13,
    lineHeight: "20px",
    color: colors.ink,
    transitionProperty: "opacity",
    transitionDuration: "240ms",
    transitionTimingFunction: layout.ease,
  },
  // One scene goes before the next comes.
  gone: { opacity: 0 },

  at: (ms: number) => ({ animationDelay: `${ms}ms` }),
  lasts: (ms: number) => ({ animationDuration: `${ms}ms` }),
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
  fadeIn: {
    animationName: { default: appear, [REDUCED_MOTION]: "none" },
    animationDuration: motion.panel,
    animationTimingFunction: layout.ease,
    animationFillMode: "backwards",
  },
  write: {
    transformOrigin: "0 50%",
    animationName: { default: write, [REDUCED_MOTION]: "none" },
    animationDuration: "360ms",
    animationTimingFunction: layout.ease,
    animationFillMode: "backwards",
  },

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
    padding: 14,
    borderRadius: radii.lg,
    backgroundColor: colors.card,
    boxShadow: shadows.modal,
  },
  cardHead: { display: "flex", alignItems: "center", gap: 10, fontWeight: 500, color: colors.strong },
  // The marks stand under the middle of the face over them, the text under the title.
  steps: { display: "flex", flexDirection: "column", gap: 8, paddingInlineStart: 3 },
  step: { display: "flex", alignItems: "center", gap: 13 },
  mark: { display: "grid", flexShrink: 0, placeItems: "center", width: 16, height: 16 },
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
  folders: { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 },
  folder: { display: "flex", flexDirection: "column", gap: 10, padding: 12, borderRadius: radii.sm, backgroundColor: colors.chip },
  quiet: { flexShrink: 0, color: colors.muted },
  // The glyph has room around it; its line stands over the first letter of the name.
  flush: { marginInlineStart: -2 },
  folderText: { display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 6 },
  folderName: { minWidth: 0, fontSize: 12, lineHeight: "16px", color: colors.strong, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  count: { fontSize: 12, lineHeight: "16px", color: colors.muted, fontVariantNumeric: "tabular-nums" },

  // The computer at home, and the phone in hand over it.
  away: { position: "relative", height: 396 },
  desktop: {
    position: "absolute",
    top: 28,
    insetInlineStart: 0,
    width: 300,
    height: 268,
    borderRadius: radii.md,
    backgroundColor: colors.card,
    boxShadow: shadows.pop,
    overflow: "hidden",
  },
  desktopHead: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    height: 40,
    paddingInline: 14,
    fontSize: 12,
    fontWeight: 500,
    color: colors.muted,
    backgroundColor: colors.chip,
  },
  lights: { display: "flex", gap: 6 },
  light: { width: 9, height: 9, borderRadius: "50%", backgroundColor: colors.chipHover },
  files: { display: "flex", flexDirection: "column", gap: 2, padding: 8 },
  fileRow: { position: "relative", display: "flex", alignItems: "center", gap: 10, height: 36, paddingInline: 10, color: colors.strong },
  fileArt: { position: "relative", display: "grid", flexShrink: 0, placeItems: "center", width: 20, color: colors.muted },
  fileName: { position: "relative", fontSize: 12.5 },
  found: { position: "absolute", inset: 0, borderRadius: radii.sm, backgroundColor: colors.select },
  phone: {
    position: "absolute",
    top: 0,
    insetInlineEnd: 0,
    width: 226,
    height: 396,
    padding: 5,
    borderRadius: 22,
    backgroundColor: colors.card,
    boxShadow: shadows.modal,
  },
  phoneScreen: {
    display: "flex",
    flexDirection: "column",
    gap: 14,
    height: "100%",
    paddingBlock: 16,
    paddingInline: 14,
    borderRadius: 17,
    boxShadow: shadows.card,
  },
  phoneHead: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 4,
    paddingBottom: 6,
    fontSize: 11.5,
    lineHeight: "16px",
    fontWeight: 500,
    color: colors.strong,
  },
  phoneComposer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: "auto",
    paddingBlock: 5,
    paddingInlineStart: 13,
    paddingInlineEnd: 5,
    borderRadius: radii.pill,
    boxShadow: shadows.control,
    fontSize: 12,
    color: colors.hint,
  },
  phoneSend: { display: "grid", placeItems: "center", width: 24, height: 24, borderRadius: "50%", backgroundColor: colors.button, color: colors.onButton },
  attachment: { display: "flex", alignItems: "center", gap: 10, padding: 12, borderRadius: radii.md, backgroundColor: colors.chip, color: colors.strong },

  // Two documents being written side by side.
  pair: { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 14 },
  document: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    borderRadius: radii.lg,
    backgroundColor: colors.card,
    boxShadow: shadows.modal,
    overflow: "hidden",
  },
  documentFoot: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    height: 46,
    paddingInline: 14,
    borderTopWidth: "0.5px",
    borderTopStyle: "solid",
    borderTopColor: colors.line,
  },
  documentName: {
    flex: 1,
    minWidth: 0,
    fontSize: 12.5,
    fontWeight: 500,
    color: colors.strong,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  page: { display: "flex", flexDirection: "column", gap: 9, height: 184, paddingBlock: 20, paddingInline: 18 },
  sheet: { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gridAutoRows: "23px", height: 184, overflow: "hidden" },
  cell: {
    display: "flex",
    alignItems: "center",
    paddingInline: 10,
    borderInlineEndWidth: "0.5px",
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.line,
    borderBottomWidth: "0.5px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.line,
  },
  cellLast: { borderInlineEndWidth: 0 },
  cellHead: { backgroundColor: colors.chip },
  line: { display: "block", flexShrink: 0, height: 5, borderRadius: radii.pill, backgroundColor: colors.chipHover },
  heading: { backgroundColor: colors.hint },
});
