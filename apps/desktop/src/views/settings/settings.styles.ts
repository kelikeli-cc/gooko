import * as stylex from "@stylexjs/stylex";
import { colors, focusRing, fontSize, lineHeight, motion, radii, shadows, typography } from "@/theme/tokens.stylex";

const spinAnim = stylex.keyframes({
  to: { transform: "rotate(360deg)" },
});

const MOBILE = "@media (max-width: 900px)" as const;
const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

export const settingsStyles = stylex.create({
  settings: {
    position: "relative",
    flex: 1,
    minHeight: 0,
    display: "flex",
  },
  body: {
    flex: 1,
    minWidth: 0,
    overflowY: "auto",
    scrollbarGutter: "stable both-edges",
    paddingTop: 4,
    // The frame around a whole page, wider than the steps go.
    paddingBottom: { default: 64, [MOBILE]: 48 },
    paddingInline: { default: 36, [MOBILE]: 20 },
    scrollbarWidth: "thin",
  },
  inner: {
    width: "100%",
    maxWidth: 760,
    marginInline: "auto",
  },
  pageHeadTitle: {
    margin: 0,
    fontSize: fontSize.page,
    // With room for the button beside it.
    lineHeight: "32px",
    fontWeight: 500,
    letterSpacing: "-0.015em",
    color: colors.strong,
  },
  pageHeadDesc: {
    marginTop: 4,
    marginBottom: 0,
    marginInline: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.text,
  },
  head: {
    marginTop: 32,
  },
  headFirst: {
    marginTop: 24,
  },
  headRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  headTitle: {
    margin: 0,
    fontSize: fontSize.title,
    lineHeight: lineHeight.title,
    fontWeight: 500,
    color: colors.strong,
  },
  headDesc: {
    marginTop: 2,
    marginBottom: 0,
    marginInline: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.muted,
  },
  // The look of `Card flush`, its rows that of `CardRow roomy` (components/ui/Card.tsx).
  card: {
    position: "relative",
    marginTop: 12,
    borderRadius: radii.md,
    backgroundColor: colors.card,
    boxShadow: shadows.card,
    overflow: "clip",
  },
  cardFlushTop: {
    marginTop: 0,
  },
  row: {
    display: "flex",
    flexDirection: { default: "row", [MOBILE]: "column" },
    alignItems: { default: "center", [MOBILE]: "stretch" },
    justifyContent: "space-between",
    gap: { default: 20, [MOBILE]: 10 },
    minHeight: 60,
    paddingTop: 12,
    paddingRight: 16,
    paddingBottom: 12,
    paddingLeft: 16,
  },
  rowDivider: {
    position: "relative",
    "::before": {
      content: '""',
      position: "absolute",
      top: 0,
      insetInline: 16,
      borderTopWidth: 0.5,
      borderTopStyle: "solid",
      borderTopColor: colors.lineStrong,
      pointerEvents: "none",
    },
  },
  rowMain: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    minWidth: 0,
    flex: 1,
  },
  label: {
    display: "grid",
    gap: 2,
    minWidth: 0,
  },
  labelTitle: {
    display: "inline-flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.strong,
    overflowWrap: "anywhere",
    transitionProperty: "color",
    transitionDuration: motion.base,
    transitionTimingFunction: "ease",
  },
  /** Something switched off: its name as quiet as what stands under it, and still readable. */
  labelTitleOff: { color: colors.muted },
  labelVersion: {
    fontWeight: 400,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  labelDesc: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
    overflowWrap: "anywhere",
  },
  /** Several facts on one line, set apart by space. */
  facts: { display: "flex", flexWrap: "wrap", columnGap: 12 },
  control: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: 8,
  },
  controlWrap: {
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 6,
  },
  // Wide enough for "Automatic (the language you write in)".
  field: {
    flexShrink: 0,
    width: { default: 248, [MOBILE]: "100%" },
  },
  fieldGrow: {
    flex: 1,
    minWidth: 0,
    width: "auto",
  },
  rootForm: {
    gap: 10,
  },
  selectLang: {
    flexShrink: 0,
    width: { default: 172, [MOBILE]: "100%" },
  },
  // A model and its thinking level side by side, the level as a narrow select of its own.
  modelControls: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
    width: { default: "auto", [MOBILE]: "100%" },
  },
  selectThinking: {
    flexShrink: 0,
    width: 112,
  },
  // Its first option names the level it follows ("Default (Extra high)").
  selectThinkingNamed: {
    flexShrink: { default: 0, [MOBILE]: 1 },
    width: 156,
    minWidth: 0,
  },
  // In a narrow window the model select takes what the thinking select leaves. Elsewhere it keeps its width (a `null`
  // default would drop the 248 and let the model's name size it, so it jumped when the names loaded).
  selectModelBeside: {
    flexGrow: { default: 0, [MOBILE]: 1 },
    flexShrink: { default: 0, [MOBILE]: 1 },
    width: { default: 248, [MOBILE]: "auto" },
    minWidth: { default: "auto", [MOBILE]: 0 },
  },
  standaloneField: {
    marginTop: 12,
    display: "grid",
    gap: 8,
  },
  fieldFoot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },
  logo: {
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: 28,
    height: 28,
    borderRadius: radii.sm,
    backgroundColor: colors.tray,
    boxShadow: shadows.hairlineInset,
    color: colors.ink,
  },
  mark: {
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: 16,
    height: 16,
    color: colors.ink,
  },
  barHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginTop: 12,
  },
  search: {
    flex: 1,
    maxWidth: 280,
  },
  providers: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    marginTop: 12,
  },
  providerHead: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    width: "100%",
    minHeight: 54,
    paddingBlock: 0,
    paddingInline: 16,
    borderWidth: 0,
    outlineOffset: focusRing.inside,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    textAlign: "left",
    color: colors.strong,
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
  providerHeadTitle: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
  },
  providerChevron: { color: colors.faint },
  modelRow: {
    minHeight: 56,
  },
  moreModels: {
    display: "block",
    width: "100%",
    minHeight: 40,
    paddingInline: 16,
    borderWidth: 0,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    textAlign: "start",
    color: { default: colors.muted, ":hover": colors.ink },
    outlineOffset: focusRing.inside,
  },
  headSearch: {
    width: 220,
  },
  empty: {
    marginTop: 12,
  },
  inlineForm: {
    gap: 10,
  },
  inlineField: {
    flex: 1,
    minWidth: 0,
  },
  monoVal: {
    fontFamily: typography.mono,
    fontSize: fontSize.code,
    lineHeight: lineHeight.code,
    color: colors.text,
    overflowWrap: "anywhere",
    textAlign: { default: "right", [MOBILE]: "left" },
    maxWidth: { default: 340, [MOBILE]: "none" },
  },
  noteBox: {
    display: "flex",
    alignItems: "flex-start",
    gap: 8,
    marginTop: 12,
    marginBottom: 0,
    marginInline: 0,
    paddingBlock: 10,
    paddingInline: 12,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    boxShadow: shadows.hairlineInset,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  noteBoxIcon: {
    flexShrink: 0,
    color: colors.faint,
  },
  errorText: {
    color: colors.ink,
  },
  bottomError: {
    marginTop: 12,
  },
  mutedVal: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  rowBtn: {
    width: "100%",
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    textAlign: "left",
    outlineOffset: focusRing.inside,
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
  rowChevron: {
    flexShrink: 0,
    color: colors.faint,
  },
  spinIcon: {
    animationName: { default: spinAnim, [REDUCED_MOTION]: "none" },
    animationDuration: "850ms",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
  capBar: {
    marginBottom: 16,
    flexWrap: "wrap",
  },
  capToggleRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
    paddingBlock: 10,
    paddingInline: 12,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    boxShadow: shadows.hairlineInset,
  },
  fullWidth: {
    width: "100%",
  },
});
