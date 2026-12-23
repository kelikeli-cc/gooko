import * as stylex from "@stylexjs/stylex";
import { colors, layout, radii, shadows, typography } from "@/theme/tokens.stylex";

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
    fontSize: 20,
    lineHeight: "32px",
    fontWeight: 500,
    letterSpacing: "-0.015em",
    color: colors.strong,
  },
  pageHeadDesc: {
    marginTop: 4,
    marginBottom: 0,
    marginInline: 0,
    fontSize: 13,
    lineHeight: "20px",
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
    fontSize: 14,
    lineHeight: "20px",
    fontWeight: 500,
    color: colors.strong,
  },
  headDesc: {
    marginTop: 2,
    marginBottom: 0,
    marginInline: 0,
    fontSize: 13,
    lineHeight: "20px",
    color: colors.muted,
  },
  card: {
    position: "relative",
    marginTop: 12,
    borderRadius: radii.md,
    backgroundColor: colors.card,
    boxShadow: shadows.card,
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
    paddingRight: 14,
    paddingBottom: 12,
    paddingLeft: 16,
  },
  rowDivider: {
    boxShadow: `inset 0 0.5px 0 ${colors.line}`,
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
    gap: 1,
    minWidth: 0,
  },
  labelOff: {
    opacity: 0.48,
    transitionProperty: "opacity",
    transitionDuration: "180ms",
    transitionTimingFunction: "ease",
  },
  labelTitle: {
    display: "inline-flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    fontSize: 13,
    lineHeight: "20px",
    fontWeight: 500,
    color: colors.strong,
    overflowWrap: "anywhere",
  },
  labelDesc: {
    fontSize: 12,
    lineHeight: "17px",
    color: colors.muted,
    overflowWrap: "anywhere",
  },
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
  field: {
    flexShrink: 0,
    width: { default: 248, [MOBILE]: "100%" },
  },
  fieldSm: {
    width: { default: 124, [MOBILE]: "100%" },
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
  // Wide enough for "Automatic (the language you write in)".
  selectReplyLanguage: {
    flexShrink: 0,
    width: { default: 248, [MOBILE]: "100%" },
  },
  selectModel: {
    flexShrink: 0,
    width: { default: 248, [MOBILE]: "100%" },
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
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
    color: colors.ink,
  },
  logoSvg: {
    width: 15,
    height: 15,
  },
  mark: {
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: 15,
    height: 15,
    color: colors.ink,
  },
  markSvg: {
    width: "100%",
    height: "100%",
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
    paddingInline: 14,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    textAlign: "left",
    color: colors.strong,
    transitionProperty: "background-color",
    transitionDuration: "140ms",
    transitionTimingFunction: "ease",
  },
  providerHeadOpen: {
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  providerHeadTitle: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontSize: 13,
    fontWeight: 500,
  },
  providerChevron: {
    flexShrink: 0,
    color: colors.faint,
    transitionProperty: { default: "rotate", [REDUCED_MOTION]: "none" },
    transitionDuration: "240ms",
    transitionTimingFunction: layout.ease,
  },
  providerChevronOpen: {
    rotate: "180deg",
  },
  providerBody: {
    display: "grid",
    gridTemplateRows: "0fr",
    transitionProperty: { default: "grid-template-rows", [REDUCED_MOTION]: "none" },
    transitionDuration: "280ms",
    transitionTimingFunction: layout.ease,
  },
  providerBodyOpen: {
    gridTemplateRows: "1fr",
  },
  providerBodyClip: {
    minHeight: 0,
    overflow: "hidden",
  },
  modelRow: {
    minHeight: 56,
    boxShadow: `inset 0 0.5px 0 ${colors.line}`,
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
  usageNum: {
    fontSize: 20,
    fontWeight: 600,
    color: colors.strong,
    fontVariantNumeric: "tabular-nums",
  },
  usageHero: {
    paddingTop: 16,
    paddingRight: 16,
    paddingBottom: 14,
    paddingLeft: 16,
  },
  usageCost: {
    fontSize: 13,
    fontWeight: 400,
    color: colors.muted,
  },
  usageDays: {
    paddingTop: 14,
    paddingRight: 16,
    paddingBottom: 16,
    paddingLeft: 16,
    boxShadow: `inset 0 0.5px 0 ${colors.line}`,
  },
  usageDaysHead: {
    fontSize: 12,
    fontWeight: 500,
    color: colors.muted,
    marginBottom: 12,
  },
  usageEmpty: {
    fontSize: 12.5,
    color: colors.muted,
    paddingTop: 4,
    paddingBottom: 2,
    paddingInline: 0,
  },
  monoVal: {
    fontFamily: typography.mono,
    fontSize: 12,
    color: colors.text,
    overflowWrap: "anywhere",
    textAlign: { default: "right", [MOBILE]: "left" },
    maxWidth: { default: 340, [MOBILE]: "none" },
  },
  noteBox: {
    display: "flex",
    alignItems: "flex-start",
    gap: 8,
    marginTop: 14,
    marginBottom: 0,
    marginInline: 0,
    paddingBlock: 10,
    paddingInline: 12,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
    fontSize: 12.5,
    lineHeight: "18px",
    color: colors.muted,
  },
  noteBoxIcon: {
    flexShrink: 0,
    marginTop: 1.5,
    color: colors.faint,
  },
  errorText: {
    color: colors.danger,
  },
  bottomError: {
    marginTop: 12,
  },
  mutedVal: {
    fontSize: 12.5,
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
    borderRadius: 0,
    transitionProperty: "background-color",
    transitionDuration: "140ms",
    transitionTimingFunction: "ease",
  },
  rowBtnFirst: {
    borderTopLeftRadius: radii.md,
    borderTopRightRadius: radii.md,
  },
  rowBtnLast: {
    borderBottomLeftRadius: radii.md,
    borderBottomRightRadius: radii.md,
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
    marginBottom: 14,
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
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
  },
  fullWidth: {
    width: "100%",
  },
});
