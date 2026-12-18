// The look of a row on the task page, shared by a task's row and a suggestion's: the mark, a title and one muted
// line, what it is filed under at the end, and its buttons, which take that place while the pointer is on the row.
import * as stylex from "@stylexjs/stylex";
import { colors, layout, motion, radii } from "@/theme/tokens.stylex";

const NARROW = "@container tasks (max-width: 520px)";
// `stylex.when.ancestor(…)` is written out at each use: StyleX compiles it only inside `stylex.create`.
// ":has(:focus-visible)": focus reached by the keyboard, anywhere in the row (a click's focus does not count).

export const rowStyles = stylex.create({
  // The rows' text lines up with the page's title; their highlight runs 12 px past it on both sides.
  list: {
    display: "grid",
    gap: 2,
    marginBlock: 0,
    marginInline: -12,
    padding: 0,
    listStyle: "none",
    containerName: "tasks",
    containerType: "inline-size",
  },
  row: { position: "relative", display: "flex", alignItems: "center", minWidth: 0 },
  main: {
    display: "flex",
    flex: 1,
    alignItems: "flex-start",
    gap: 10,
    minWidth: 0,
    minHeight: 40,
    paddingBlock: 8,
    paddingInlineStart: 12,
    // With the keyboard on the row its buttons sit beside what it is filed under, not over it.
    paddingInlineEnd: { default: 12, [stylex.when.ancestor(":has(:focus-visible)")]: 96 },
    borderWidth: 0,
    borderRadius: radii.sm,
    // The row's, not the button's own: the buttons over its end are beside it, and it stays lit under them.
    backgroundColor: { default: "transparent", [stylex.when.ancestor(":hover")]: colors.hover, [stylex.when.ancestor(":has(:focus-visible)")]: colors.hover },
    color: colors.text,
    textAlign: "start",
    font: "inherit",
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  mainOn: { backgroundColor: colors.hover },
  markBox: { display: "grid", flex: "none", placeItems: "center", width: 12, height: 20 },
  text: { display: "flex", flex: 1, flexDirection: "column", gap: 2, minWidth: 0 },
  title: {
    overflow: "hidden",
    color: colors.ink,
    fontSize: 14,
    fontWeight: 500,
    lineHeight: "20px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  titleDone: { color: colors.muted, fontWeight: 400 },
  second: {
    overflow: "hidden",
    color: colors.muted,
    fontSize: 12.5,
    lineHeight: "18px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // Always there, at least as wide as the buttons that take its place while the pointer is on the row.
  meta: {
    flex: "none",
    minWidth: 76,
    maxWidth: { default: "40%", [NARROW]: "30%" },
    overflow: "hidden",
    color: colors.muted,
    fontSize: 11.5,
    lineHeight: "20px",
    fontVariantNumeric: "tabular-nums",
    textAlign: "end",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    // Quieter at rest, hidden under the pointer while quick actions take its place.
    opacity: { default: 0.72, [stylex.when.ancestor(":hover")]: 0, [stylex.when.ancestor(":has(:focus-visible)")]: 1 },
    transitionProperty: "opacity",
    transitionDuration: motion.fast,
  },
  metaAway: { opacity: 0 },
  late: { color: colors.danger },
  actions: {
    position: "absolute",
    insetInlineEnd: 12,
    top: 6,
    display: "flex",
    alignItems: "center",
    gap: 2,
    opacity: { default: 0, [stylex.when.ancestor(":hover")]: 1, [stylex.when.ancestor(":has(:focus-visible)")]: 1 },
    // Not there to be pressed while they cannot be seen.
    pointerEvents: { default: "none", [stylex.when.ancestor(":hover")]: "auto", [stylex.when.ancestor(":has(:focus-visible)")]: "auto" },
    transitionProperty: "opacity",
    transitionDuration: motion.fast,
  },
  actionsOn: { opacity: 1, pointerEvents: "auto" },
});
