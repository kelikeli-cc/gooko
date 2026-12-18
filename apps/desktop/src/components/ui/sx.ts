import * as stylex from "@stylexjs/stylex";
import type { CompiledStyles, StyleXArray } from "@stylexjs/stylex/lib/types/StyleXTypes";

/** Style overrides a caller passes to a component (`xstyle={styles.wide}`); merged last, so they win. */
export type XStyle = stylex.StyleXStyles | StyleXArray<CompiledStyles | boolean | null | undefined>;

type StyleArg = XStyle;

/** The class names of some StyleX styles, for Base UI's `className` (also its `(state) => …` form). */
export const sx = (...styles: readonly StyleArg[]): string => stylex.props(...styles).className ?? "";

/** StyleX props plus a plain class name from the caller (not a StyleX one: pass those as `xstyle`). */
export function withClass(className: string | undefined, props: { className?: string; style?: React.CSSProperties }) {
  const merged = [props.className, className].filter(Boolean).join(" ") || undefined;
  return props.style ? { className: merged, style: props.style } : { className: merged };
}
