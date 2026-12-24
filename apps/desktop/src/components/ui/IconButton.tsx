import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef } from "react";
import type { IconSize } from "@/icon";
import { colors, layout } from "@/theme/tokens.stylex";
import { Glyph, type GlyphSource } from "./glyph.tsx";
import { withClass, type XStyle } from "./sx.ts";

export type IconButtonProps = Omit<ComponentPropsWithRef<"button">, "children"> & {
  icon: GlyphSource;
  /** What the button does: its accessible name, and the native tooltip unless `title=""`. */
  label: string;
  /** sm: 24 × 24 · md: 28 × 28 */
  size?: "sm" | "md";
  iconSize?: IconSize;
  /** A toggle: sets aria-pressed and keeps it looking pressed while true. */
  pressed?: boolean;
  xstyle?: XStyle;
};

/** A square, quiet button that is only an icon; a soft wash on hover. */
export function IconButton({ icon, label, size = "md", iconSize = 16, pressed, title, className, xstyle, type = "button", ...rest }: IconButtonProps) {
  return (
    <button
      type={type}
      {...rest}
      {...withClass(className, stylex.props(styles.button, size === "sm" && styles.sm, pressed && styles.pressed, xstyle))}
      aria-label={label}
      title={title ?? label}
      aria-pressed={pressed}
    >
      <span {...stylex.props(styles.icon)} style={{ width: iconSize, height: iconSize }} aria-hidden="true">
        <Glyph icon={icon} size={iconSize} />
      </span>
    </button>
  );
}

const ENABLED_HOVER = ":hover:not(:disabled)";

const styles = stylex.create({
  button: {
    // An icon alone keeps the regular line in a row that sets another.
    "--icon-stroke": 1.5,
    position: "relative",
    display: "inline-grid",
    placeItems: "center",
    flex: "none",
    width: 28,
    height: 28,
    padding: 0,
    margin: 0,
    borderWidth: 0,
    borderRadius: 6,
    backgroundColor: { default: "transparent", [ENABLED_HOVER]: colors.wash },
    color: { default: colors.muted, [ENABLED_HOVER]: colors.ink },
    font: "inherit",
    userSelect: "none",
    transform: { default: null, ":active:not(:disabled)": "scale(0.94)" },
    opacity: { default: null, ":disabled": 0.4 },
    transitionProperty: "background-color, color, transform, opacity",
    transitionDuration: "140ms, 140ms, 160ms, 140ms",
    transitionTimingFunction: `ease, ease, ${layout.ease}, ease`,
  },
  sm: { width: 24, height: 24 },
  pressed: { backgroundColor: colors.chipHover, color: colors.ink },
  icon: { display: "grid", placeItems: "center", pointerEvents: "none" },
});
