// Shared pill and dropdown-header styles for NewTaskDialog and NewTaskBranchControls.
import * as stylex from "@stylexjs/stylex";
import { colors, motion, radii } from "@/theme/tokens.stylex";

export const newTaskPillStyles = stylex.create({
  menuHead: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    paddingBottom: 6,
    marginBottom: 4,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.line,
  },
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    minWidth: 0,
    maxWidth: 200,
    height: 26,
    paddingBlock: 0,
    paddingInline: 8,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: { default: colors.muted, ":hover": colors.strong },
    fontSize: 12,
    whiteSpace: "nowrap",
    transitionProperty: "background-color, color",
    transitionDuration: motion.fast,
  },
  /** It holds a choice; without one it is only words until hovered. */
  pillActive: {
    backgroundColor: { default: colors.chip, ":hover": colors.chipHover },
    color: colors.ink,
  },
  pillOpen: {
    backgroundColor: colors.chipHover,
    color: colors.strong,
  },
  /** Short words that stay whole when the line runs out of room. */
  pillWhole: { flex: "none" },
  pillIconOnly: {
    width: 26,
    paddingInline: 0,
    justifyContent: "center",
  },
  pillIcon: { flex: "none", color: colors.muted },
  pillLabel: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  pillCaret: { flex: "none", color: colors.faint },
});
