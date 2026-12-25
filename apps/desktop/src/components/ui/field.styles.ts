// Shared look of text fields, text areas, selects and number inputs (docs/design-system.md §8): 28 · 32 · 36 high,
// a hairline shadow at rest, a firmer one on hover, a 1px ring when focused, an amber one when invalid.
import * as stylex from "@stylexjs/stylex";
import { colors, layout, shadows, typography } from "@/theme/tokens.stylex";

const nudge = stylex.keyframes({ "30%": { transform: "translateX(-3px)" }, "65%": { transform: "translateX(2px)" } });
const rise = stylex.keyframes({ from: { opacity: 0, transform: "translateY(-3px)" } });

export const fieldStyles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    minWidth: 0,
    fontFamily: typography.sans,
    fontSize: 13,
    lineHeight: "20px",
    color: colors.ink,
  },
  disabled: { opacity: 0.55 },
  head: { display: "flex", alignItems: "baseline", gap: 6, minWidth: 0 },
  label: { minWidth: 0, fontWeight: 500, color: colors.ink, overflowWrap: "anywhere" },
  optional: { flex: "none", fontSize: 12, lineHeight: "16px", color: colors.muted },
  box: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    paddingBlock: 0,
    backgroundColor: colors.card,
    boxShadow: { default: shadows.control, ":hover": shadows.controlHover, ":focus-within": shadows.fieldFocus },
    cursor: "text",
    transitionProperty: "background-color",
    transitionDuration: "140ms",
  },
  boxInvalid: {
    boxShadow: { default: shadows.fieldInvalid, ":focus-within": shadows.fieldInvalidFocus },
    animationName: { default: nudge, "@media (prefers-reduced-motion: reduce)": "none" },
    animationDuration: "320ms",
    animationTimingFunction: layout.ease,
  },
  boxQuiet: {
    backgroundColor: `color-mix(in srgb, ${colors.strong} 2.5%, transparent)`,
    boxShadow: `0 0 0 0.5px ${colors.line}`,
    cursor: "default",
  },
  input: {
    flex: 1,
    minWidth: 0,
    height: "100%",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    outline: "none",
    backgroundColor: "transparent",
    font: "inherit",
    color: colors.ink,
    textOverflow: "ellipsis",
    appearance: "none",
    "::placeholder": { color: colors.faint, opacity: 1 },
    "::-webkit-search-cancel-button": { display: "none" },
  },
  foot: { display: "flex", alignItems: "flex-start", gap: 12, minWidth: 0 },
  message: {
    flex: 1,
    minWidth: 0,
    margin: 0,
    fontSize: 12,
    lineHeight: "16px",
    color: colors.muted,
    overflowWrap: "anywhere",
  },
  messageText: {
    display: "block",
    animationName: { default: rise, "@media (prefers-reduced-motion: reduce)": "none" },
    animationDuration: "260ms",
    animationTimingFunction: layout.ease,
  },
  messageError: { color: colors.ink },
  count: {
    flex: "none",
    marginLeft: "auto",
    fontSize: 12,
    lineHeight: "16px",
    fontVariantNumeric: "tabular-nums",
    color: colors.muted,
  },
  countFull: { color: colors.ink },
  countOver: { color: colors.warn },
  // A small button inside the field (clear, show the password, copy).
  action: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    flex: "none",
    width: 24,
    height: 24,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: 5,
    backgroundColor: { default: "transparent", ":hover:not(:disabled)": colors.wash },
    color: { default: colors.muted, ":hover:not(:disabled)": colors.ink },
    opacity: { default: null, ":disabled": 0.4 },
    outline: { default: null, ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: -2,
    transitionProperty: "background-color, color",
    transitionDuration: "140ms",
  },
  actionDone: { color: colors.ok },
  sr: {
    position: "absolute",
    width: 1,
    height: 1,
    margin: -1,
    padding: 0,
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
    borderWidth: 0,
  },
});

/** A field that is a button: it opens what its value is picked from (a list, a calendar). */
export const fieldTrigger = stylex.create({
  box: {
    width: "100%",
    gap: 8,
    margin: 0,
    borderWidth: 0,
    font: "inherit",
    color: colors.ink,
    textAlign: "start",
    // Not the field's text cursor: a button, so the cursor layer (arrow, or the hand when it is on) decides.
    cursor: null,
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: 2,
  },
  open: { boxShadow: { default: shadows.fieldFocus, ":hover": shadows.fieldFocus } },
  value: { flex: 1, minWidth: 0, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" },
  // Read like a value ("Default"), so not as faint as a hint in a text field.
  placeholder: { color: colors.muted },
});

/** Height, padding, text size and corner by size. */
export const fieldSizes = stylex.create({
  sm: { height: 28, paddingInlineStart: 8, paddingInlineEnd: 8, borderRadius: 6, fontSize: 13 },
  md: { height: 32, paddingInlineStart: 10, paddingInlineEnd: 10, borderRadius: 7, fontSize: 13 },
  lg: { height: 36, paddingInlineStart: 12, paddingInlineEnd: 12, borderRadius: 8, fontSize: 14 },
});

/** With buttons at the end, they sit closer to the edge. */
export const fieldEndWithAction = stylex.create({
  sm: { paddingInlineEnd: 4 },
  md: { paddingInlineEnd: 6 },
  lg: { paddingInlineEnd: 8 },
});
