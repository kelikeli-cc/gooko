// The usage page's figures, chart and shares; its skeleton takes the same boxes.
import * as stylex from "@stylexjs/stylex";
import { colors, fontSize, lineHeight } from "@/theme/tokens.stylex";

export const usageStyles = stylex.create({
  card: { padding: 16 },
  figures: { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 16, margin: 0, marginBottom: 20 },
  figure: { display: "grid", gap: 2, minWidth: 0 },
  figureLabel: { color: colors.muted, fontSize: fontSize.small, lineHeight: lineHeight.small },
  figureValue: {
    margin: 0,
    color: colors.strong,
    fontSize: fontSize.page,
    fontWeight: 500,
    lineHeight: lineHeight.page,
    fontVariantNumeric: "tabular-nums",
  },
  empty: { margin: 0, color: colors.muted, fontSize: fontSize.small, lineHeight: lineHeight.small },
  amount: { color: colors.text, fontSize: fontSize.body, lineHeight: lineHeight.body, fontVariantNumeric: "tabular-nums" },
  // As wide as "100%", so the amounts end in one line.
  share: { minWidth: 40, color: colors.muted, fontSize: fontSize.small, lineHeight: lineHeight.small, textAlign: "end" },
});
