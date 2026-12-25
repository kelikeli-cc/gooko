import { Switch as Base } from "@base-ui/react/switch";
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useId } from "react";
import { colors, layout, shadows } from "@/theme/tokens.stylex";
import { sx, type XStyle } from "./sx.ts";

export type SwitchProps = {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  label?: ReactNode;
  description?: ReactNode;
  /** `end`: the label first and the switch at the far end of the row (a settings row). */
  placement?: "start" | "end";
  size?: "sm" | "md";
  "aria-label"?: string;
  /** Without a `description`: the element that describes it (a settings row's hint beside the switch). */
  "aria-describedby"?: string;
  id?: string;
  xstyle?: XStyle;
};

/** An on/off switch, with its label and a line under it when given. */
export function Switch({ label, description, placement = "start", size = "md", xstyle, disabled, id, ...rest }: SwitchProps) {
  const descId = useId();
  const labelId = `${descId}-label`;
  const sm = size === "sm";
  const control = (
    <Base.Root
      {...rest}
      id={id}
      disabled={disabled}
      // Named by the label alone: the wrapping <label> would read the description into the name, and again as the
      // description.
      aria-labelledby={label != null && !rest["aria-label"] ? labelId : undefined}
      aria-describedby={description != null ? descId : rest["aria-describedby"]}
      className={(s) => sx(styles.track, sm && styles.trackSm, s.checked && styles.trackOn)}
    >
      <Base.Thumb className={(s) => sx(styles.thumb, sm && styles.thumbSm, s.checked && (sm ? styles.thumbOnSm : styles.thumbOn))} />
    </Base.Root>
  );
  if (label == null && description == null) return <span {...stylex.props(styles.bare, disabled && styles.disabled, xstyle)}>{control}</span>;
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: Base UI's switch inside is the control
    <label {...stylex.props(stylex.defaultMarker(), styles.row, placement === "end" && styles.rowEnd, disabled && styles.disabled, xstyle)}>
      <span {...stylex.props(styles.control)}>{control}</span>
      <span {...stylex.props(styles.text)}>
        {label != null && (
          <span {...stylex.props(styles.label)} id={labelId}>
            {label}
          </span>
        )}
        {description != null && (
          <span {...stylex.props(styles.desc)} id={descId}>
            {description}
          </span>
        )}
      </span>
    </label>
  );
}

const styles = stylex.create({
  bare: { display: "inline-grid", placeItems: "center", flex: "none" },
  row: {
    display: "flex",
    alignItems: "flex-start",
    gap: 10,
    minWidth: 0,
    fontSize: 13,
    lineHeight: "20px",
    color: colors.ink,
  },
  rowEnd: { flexDirection: "row-reverse", justifyContent: "space-between", gap: 16 },
  disabled: { opacity: 0.5, pointerEvents: "none" },
  control: { display: "grid", flex: "none", placeItems: "center", height: 20 },
  track: {
    position: "relative",
    display: "block",
    flex: "none",
    width: 32,
    height: 20,
    borderRadius: 999,
    backgroundColor: {
      default: colors.switchOff,
      ":hover": colors.switchOffHover,
      [stylex.when.ancestor(":hover")]: colors.switchOffHover,
    },
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: 2,
    transitionProperty: "background-color",
    transitionDuration: "200ms",
    // A press a little beside it counts too: 24 px high at least.
    "::after": { content: '""', position: "absolute", inset: -4 },
  },
  trackSm: { width: 26, height: 16 },
  trackOn: {
    backgroundColor: {
      default: colors.button,
      ":hover": colors.buttonHover,
      [stylex.when.ancestor(":hover")]: colors.buttonHover,
    },
  },
  thumb: {
    position: "absolute",
    top: 2,
    left: 2,
    width: 16,
    height: 16,
    borderRadius: 999,
    backgroundColor: colors.knob,
    boxShadow: shadows.thumb,
    transitionProperty: "transform, background-color",
    transitionDuration: "260ms, 200ms",
    transitionTimingFunction: `${layout.ease}, ease`,
  },
  thumbSm: { width: 12, height: 12 },
  // On a dark theme's light track the thumb takes the button's text color.
  thumbOn: { transform: "translateX(12px)", backgroundColor: colors.onButton },
  thumbOnSm: { transform: "translateX(10px)", backgroundColor: colors.onButton },
  text: { display: "grid", flex: 1, minWidth: 0 },
  label: { overflowWrap: "anywhere" },
  desc: { fontSize: 12, lineHeight: "16px", color: colors.muted, overflowWrap: "anywhere" },
});
