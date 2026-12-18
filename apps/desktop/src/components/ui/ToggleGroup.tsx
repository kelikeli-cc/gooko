import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup as Base } from "@base-ui/react/toggle-group";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { colors, radii } from "@/theme/tokens.stylex";
import { sx, type XStyle } from "./sx.ts";

export type ToggleGroupItem<T extends string = string> = { value: T; label: ReactNode; disabled?: boolean };

export type ToggleGroupProps<T extends string = string> = {
  items: ToggleGroupItem<T>[];
  /** The pressed items; any number of them. */
  value: T[];
  onChange: (value: T[]) => void;
  size?: "sm" | "md";
  disabled?: boolean;
  "aria-label"?: string;
  xstyle?: XStyle;
};

/** A row of outlined buttons that each turn on or off: picking several of a few options. */
export function ToggleGroup<T extends string = string>({ items, value, onChange, size = "md", disabled, xstyle, ...rest }: ToggleGroupProps<T>) {
  const sm = size === "sm";
  return (
    <Base
      {...rest}
      multiple
      value={value}
      onValueChange={(next) => onChange(items.map((it) => it.value).filter((v) => next.includes(v)))}
      disabled={disabled}
      className={sx(styles.group, sm && styles.groupSm, disabled && styles.disabled, xstyle)}
    >
      {items.map((it) => (
        <Toggle
          key={it.value}
          value={it.value}
          disabled={it.disabled}
          className={(s) => sx(styles.item, sm && styles.itemSm, s.pressed && styles.pressed, it.disabled && !disabled && styles.itemOff)}
        >
          {it.label}
        </Toggle>
      ))}
    </Base>
  );
}

const styles = stylex.create({
  group: {
    display: "inline-flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    maxWidth: "100%",
    minWidth: 0,
    verticalAlign: "middle",
    fontSize: 13,
    fontWeight: 500,
    lineHeight: "20px",
    color: colors.text,
  },
  groupSm: { gap: 6, fontSize: 12, lineHeight: "16px" },
  disabled: { opacity: 0.5 },
  item: {
    display: "inline-flex",
    flex: "none",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 28,
    height: 28,
    margin: 0,
    paddingBlock: 0,
    paddingInline: 10,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
    color: { default: "inherit", ":hover": colors.ink },
    font: "inherit",
    whiteSpace: "nowrap",
    userSelect: "none",
    transform: { default: null, ":active": "scale(0.96)" },
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: 2,
    transitionProperty: "color, background-color, transform",
    transitionDuration: "90ms, 90ms, 160ms",
  },
  // One item off (the whole group off is dimmed once, on the group).
  itemOff: { opacity: 0.4 },
  itemSm: { minWidth: 24, height: 24, paddingInline: 8 },
  pressed: { backgroundColor: { default: colors.chipHover, ":hover": colors.chipHover }, color: { default: colors.ink, ":hover": colors.ink } },
});
