import * as stylex from "@stylexjs/stylex";
import { rowHoverMarker } from "@/theme/markers.stylex";
import { colors, layout, radii } from "@/theme/tokens.stylex";

export const queueDockStyles = stylex.create({
  // Sits on the composer's gray shelf, above the white input card (the shelf runs on behind the card's top).
  dock: {
    display: "flex",
    flexDirection: "column",
    paddingBottom: 6,
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    // Same height with or without the clear button (it is hidden while editing).
    minHeight: 36,
    paddingTop: 6,
    paddingRight: 6,
    paddingBottom: 0,
    paddingLeft: 16,
  },
  headerTitle: {
    fontSize: 13,
    lineHeight: "20px",
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 1,
    paddingInline: 6,
    maxHeight: 216,
    overflowY: "auto",
    scrollbarWidth: "thin",
  },
  row: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 8,
    minHeight: 36,
    paddingRight: 4,
    paddingLeft: 5,
    borderRadius: radii.md,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.chipHover,
      ":focus-within": colors.chipHover,
    },
    transitionProperty: "background-color, opacity",
    transitionDuration: "120ms",
    transitionTimingFunction: "ease",
  },
  // On its way to the agent: nothing to drag or edit, so no hover fill.
  rowWaiting: {
    backgroundColor: "transparent",
  },
  waitingMark: {
    flexShrink: 0,
    display: "grid",
    placeItems: "center",
    width: 20,
    height: 28,
    color: colors.faint,
  },
  textWaiting: {
    flexShrink: 1,
    minWidth: 0,
    color: colors.muted,
  },
  waitingStatus: {
    marginLeft: "auto",
    flexShrink: 0,
    paddingRight: 6,
    fontSize: 12.5,
    lineHeight: "20px",
    color: colors.muted,
    whiteSpace: "nowrap",
  },
  // The row being edited in the input below: no hover fill, a dashed mark instead of the handle.
  listHidden: {
    display: "none",
  },
  rowDragging: {
    opacity: 0.4,
  },
  // Insertion line shown while dragging.
  dropBefore: {
    boxShadow: `0 -1.5px 0 0 ${colors.accent}`,
  },
  dropAfter: {
    boxShadow: `0 1.5px 0 0 ${colors.accent}`,
  },
  handle: {
    flexShrink: 0,
    display: "grid",
    placeItems: "center",
    width: 20,
    height: 28,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: "transparent",
    color: {
      default: colors.faint,
      [stylex.when.ancestor(":hover", rowHoverMarker)]: colors.ink,
      ":focus-visible": colors.ink,
    },
    transitionProperty: "color",
    transitionDuration: "120ms",
    cursor: {
      default: "grab",
      ":active": "grabbing",
    },
  },
  handleDisabled: {
    opacity: 0.35,
    cursor: "default",
  },
  textBtn: {
    flexGrow: 0,
    flexShrink: 1,
    flexBasis: "auto",
    minWidth: 0,
    display: "block",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    textAlign: "left",
    fontFamily: "inherit",
  },
  text: {
    display: "block",
    fontSize: 14,
    lineHeight: "22px",
    color: colors.ink,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  textEmpty: {
    color: colors.muted,
  },
  attachmentChip: {
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "45%",
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    height: 22,
    paddingInline: 6,
    borderRadius: radii.xs,
    backgroundColor: colors.chipHover,
    fontSize: 13,
    color: colors.ink,
    fontVariantNumeric: "tabular-nums",
  },
  attachmentIcon: { flexShrink: 0 },
  attachmentName: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  actions: {
    marginLeft: "auto",
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
    // Quiet until the row is pointed at or holds keyboard focus.
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", rowHoverMarker)]: 1,
      [stylex.when.ancestor(":focus-within", rowHoverMarker)]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: "120ms",
  },
  actionBtn: {
    display: "grid",
    placeItems: "center",
    width: 28,
    height: 28,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.chipHover,
    },
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    transitionProperty: "background-color, color, transform",
    transitionDuration: "120ms",
    transitionTimingFunction: `ease, ease, ${layout.ease}`,
    transform: {
      default: null,
      ":active": "scale(0.92)",
    },
  },
  actionBtnDanger: {
    color: {
      default: colors.muted,
      ":hover": colors.danger,
    },
  },
  actionBtnDisabled: {
    opacity: 0.4,
    pointerEvents: "none",
  },
});
