import * as stylex from "@stylexjs/stylex";
import { colors, layout, radii } from "@/theme/tokens.stylex";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

export const routineStyles = stylex.create({
  proStack: {
    display: "flex",
    flexDirection: "column",
    gap: 20,
    marginTop: 12,
  },
  skelRows: {
    display: "grid",
    gap: 2,
  },
  skelRow: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    minHeight: 44,
    paddingTop: 4,
    paddingRight: 10,
    paddingBottom: 4,
    paddingLeft: 2,
  },
  skelRowEnd: {
    display: "flex",
    alignItems: "center",
    gap: 16,
    marginLeft: "auto",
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
    gap: 5,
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
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
    backgroundColor: colors.tray,
  },
  row: {
    display: "flex",
    alignItems: "flex-start",
    gap: 12,
    paddingBlock: 10,
    paddingInline: 14,
    borderTopWidth: { default: 0.5, ":first-child": 0 },
    borderTopStyle: "solid",
    borderTopColor: colors.line,
  },
  // Level with the first line of controls (32 high), also when they wrap.
  rowLabel: {
    flexShrink: 0,
    width: 72,
    lineHeight: "32px",
    fontSize: 13,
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
    height: 32,
    paddingInline: 6,
    borderWidth: 0,
    borderRadius: radii.pill,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
    color: colors.muted,
    fontSize: 13,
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
    fontSize: 12.5,
    fontWeight: 500,
    color: colors.strong,
  },
  fieldHint: {
    fontSize: 12,
    lineHeight: "17px",
    color: colors.muted,
  },
  foldWrap: {
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
    overflow: "hidden",
  },
  foldToggle: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    paddingBlock: 12,
    paddingInline: 14,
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
    fontSize: 12,
    fontWeight: 500,
    textAlign: "left",
    outlineOffset: {
      default: null,
      ":focus-visible": -2,
    },
  },
  foldChevron: {
    transitionProperty: { default: "rotate", [REDUCED_MOTION]: "none" },
    transitionDuration: "200ms",
    transitionTimingFunction: layout.ease,
  },
  foldChevronOpen: {
    rotate: "180deg",
  },
  // Rows like the card above, under a hairline from the toggle.
  foldBody: {
    display: "flex",
    flexDirection: "column",
    borderTopWidth: 0.5,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
  },
  // Ended one-time routines, folded under the list.
  endedWrap: {
    marginTop: 12,
  },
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
    fontSize: 12,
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
    fontSize: 13,
    lineHeight: "20px",
  },
});
