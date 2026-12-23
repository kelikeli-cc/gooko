import * as stylex from "@stylexjs/stylex";
import { colors, layout, motion, radii, shadows } from "@/theme/tokens.stylex";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const arrive = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(6px)" },
  to: { opacity: 1, transform: "none" },
});

const pop = stylex.keyframes({
  from: { opacity: 0, transform: "scale(0.9)" },
  to: { opacity: 1, transform: "none" },
});

export const previewStyles = stylex.create({
  stage: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    paddingInlineStart: 56,
    overflow: "hidden",
    borderRadius: radii.md,
    backgroundColor: colors.stage,
    backgroundImage: colors.stageWash,
    userSelect: "none",
    // As the column beside it and the welcome scenes: a little above the middle.
    "::before": { content: '""', flexGrow: 4 },
    "::after": { content: '""', flexGrow: 5 },
  },
  // Wider than the stage: it runs off the right by 72 px, and `chat` keeps what it says inside.
  window: {
    display: "flex",
    flexShrink: 0,
    height: "60%",
    minHeight: 420,
    maxHeight: 600,
    marginInlineEnd: -72,
    overflow: "hidden",
    borderRadius: radii.lg,
    backgroundColor: colors.page,
    boxShadow: shadows.modal,
    fontSize: 13,
    lineHeight: "20px",
    color: colors.ink,
  },
  sidebar: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    gap: 2,
    width: 184,
    padding: 12,
  },
  lights: { display: "flex", gap: 6, paddingTop: 4, paddingBottom: 14, paddingInline: 6 },
  light: { width: 9, height: 9, borderRadius: "50%", backgroundColor: colors.chipHover },
  // Icons and the face stand in slots of one width, so every name starts at the same place.
  slot: { display: "grid", flexShrink: 0, placeItems: "center", width: 20, height: 20 },
  navRow: { display: "flex", alignItems: "center", gap: 8, minHeight: 28, paddingInline: 6, fontSize: 12.5, whiteSpace: "nowrap" },
  navTitle: { paddingTop: 14, paddingBottom: 4, paddingInline: 6, fontSize: 11.5, lineHeight: "16px", color: colors.muted },
  assistant: { display: "flex", alignItems: "center", gap: 8, height: 32, paddingInline: 6, borderRadius: radii.sm, backgroundColor: colors.select },
  assistantName: { fontSize: 12.5, fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  avatar: {
    filter: "grayscale(0)",
    transitionProperty: "opacity, filter",
    transitionDuration: motion.panel,
    transitionTimingFunction: layout.ease,
  },
  asleep: { filter: "grayscale(1)", opacity: 0.45 },
  later: { color: colors.muted },
  chat: {
    display: "flex",
    flexDirection: "column",
    gap: 24,
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    margin: 8,
    marginInlineStart: 0,
    paddingBottom: 20,
    // The 72 px out of sight, less the margin, and the room to the stage's edge.
    paddingInlineStart: 28,
    paddingInlineEnd: 92,
    borderRadius: radii.sm,
    backgroundColor: colors.panel,
    boxShadow: shadows.card,
  },
  header: { flexShrink: 0, paddingTop: 12, fontSize: 12.5, fontWeight: 500, textAlign: "center", color: colors.strong },
  composer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexShrink: 0,
    paddingBlock: 8,
    paddingInlineStart: 16,
    paddingInlineEnd: 8,
    borderRadius: radii.xl,
    backgroundColor: colors.composerCard,
    boxShadow: shadows.card,
    color: colors.muted,
  },
  send: { display: "grid", placeItems: "center", width: 26, height: 26, borderRadius: "50%", backgroundColor: colors.chip, color: colors.hint },
  sendReady: { backgroundColor: colors.button, color: colors.onButton },
  thread: { display: "flex", flex: 1, flexDirection: "column", gap: 18, minHeight: 0 },
  timeline: { display: "flex", flexDirection: "column", gap: 14 },
  item: { display: "flex", alignItems: "center", gap: 10, color: colors.ink },
  done: { flexShrink: 0, color: colors.ok },
  pop: {
    animationName: { default: pop, [REDUCED_MOTION]: "none" },
    animationDuration: motion.panel,
    animationTimingFunction: layout.ease,
  },
  ring: {
    flexShrink: 0,
    width: 13,
    height: 13,
    margin: 1,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.hint,
    borderRadius: "50%",
  },
  ringBusy: { borderStyle: "solid", borderWidth: 4, borderColor: colors.strong },
  reply: { paddingTop: 2, textWrap: "pretty" },
  hello: { display: "flex", alignItems: "flex-start", gap: 10 },
  enter: {
    animationName: { default: arrive, [REDUCED_MOTION]: "none" },
    animationDuration: motion.panel,
    animationTimingFunction: layout.ease,
    animationFillMode: "both",
    animationDelay: "300ms",
  },
  delay1: { animationDelay: "900ms" },
});
