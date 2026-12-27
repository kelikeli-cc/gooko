import * as stylex from "@stylexjs/stylex";
import { colors, controlHeight, focusRing, fontSize, lineHeight, radii, shadows } from "@/theme/tokens.stylex";

export const routineStyles = stylex.create({
  proStack: {
    display: "flex",
    flexDirection: "column",
    gap: 20,
    marginTop: 12,
  },
  formRow: {
    display: "flex",
    alignItems: "flex-start",
    gap: 10,
    flexWrap: "wrap",
  },
  formField: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    minWidth: 0,
  },
  grow: {
    flex: 1,
    minWidth: 180,
  },
  fieldWide: {
    width: 260,
  },
  rows: {
    display: "flex",
    flexDirection: "column",
    borderRadius: radii.md,
    boxShadow: shadows.hairlineInset,
    backgroundColor: colors.tray,
  },
  row: {
    display: "flex",
    alignItems: "flex-start",
    gap: 12,
    paddingBlock: 10,
    paddingInline: 12,
  },
  // Level with the first line of controls, also when they wrap.
  rowLabel: {
    flexShrink: 0,
    width: 72,
    lineHeight: controlHeight.md,
    fontSize: fontSize.body,
    color: colors.muted,
  },
  rowControl: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  days: {
    display: "flex",
    flexBasis: "100%",
    gap: 4,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  day: {
    minWidth: 36,
    height: controlHeight.md,
    paddingInline: 6,
    borderWidth: 0,
    borderRadius: radii.pill,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    boxShadow: shadows.hairlineInset,
    color: colors.muted,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
  },
  dayOn: {
    backgroundColor: {
      default: colors.button,
      ":hover": colors.button,
    },
    boxShadow: "none",
    color: colors.onButton,
    fontWeight: 500,
  },
  labelRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  fieldFrequency: {
    width: 136,
  },
  fieldTime: {
    width: 88,
  },
  fieldNarrow: {
    width: 148,
  },
  fieldLabel: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.strong,
  },
  fieldHint: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  foldWrap: {
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    boxShadow: shadows.hairlineInset,
    overflow: "hidden",
  },
  foldToggle: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    paddingBlock: 12,
    paddingInline: 12,
    borderWidth: 0,
    borderRadius: {
      default: null,
      ":focus-visible": radii.md,
    },
    backgroundColor: "transparent",
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
    textAlign: "left",
    outlineOffset: focusRing.inside,
  },
  // Rows like the card above.
  foldBody: {
    display: "flex",
    flexDirection: "column",
  },
  // Ended one-time routines, folded under the list.
  owners: { alignSelf: "flex-start", maxWidth: "100%" },
  endedToggle: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minHeight: 32,
    paddingInline: 2,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontFamily: "inherit",
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
  },
  endedCount: {
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  detailActions: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    width: "100%",
  },
  detailEnd: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    marginLeft: "auto",
  },
  promptProse: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
  },
});
