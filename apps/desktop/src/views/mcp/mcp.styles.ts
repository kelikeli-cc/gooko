import * as stylex from "@stylexjs/stylex";
import { colors } from "@/theme/tokens.stylex";

export const mcpStyles = stylex.create({
  list: {
    marginTop: 16,
  },
  formRow: {
    display: "flex",
    alignItems: "flex-start",
    gap: 12,
    flexWrap: "wrap",
  },
  formField: {
    display: "flex",
    flexDirection: "column",
    gap: 5,
    minWidth: 0,
  },
  formFieldGrow: {
    flex: 1,
    minWidth: 200,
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
  previewList: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    padding: 2,
  },
  kvRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
  },
  kvVal: {
    flex: 1,
    minWidth: 0,
  },
});
