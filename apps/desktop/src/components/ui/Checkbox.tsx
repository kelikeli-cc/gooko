import { Checkbox as Base } from "@base-ui/react/checkbox";
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useId } from "react";
import { colors, layout, shadows } from "@/theme/tokens.stylex";
import { sx, type XStyle } from "./sx.ts";

export type CheckboxProps = {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  indeterminate?: boolean;
  disabled?: boolean;
  label?: ReactNode;
  description?: ReactNode;
  /** Shown under the row in red (why it can't be picked). */
  error?: ReactNode;
  /** `card`: the row is a raised card, for picking items from a list. */
  variant?: "plain" | "card";
  "aria-label"?: string;
  xstyle?: XStyle;
};

const shows = (v: ReactNode) => v != null && typeof v !== "boolean" && v !== "";

export function Checkbox({ label, description, error, variant = "plain", disabled, xstyle, ...rest }: CheckboxProps) {
  const id = useId();
  const card = variant === "card";
  // Just the box: nothing to say beside it.
  const bare = label == null && description == null && !shows(error);
  const box = (
    <Base.Root
      {...rest}
      disabled={disabled}
      aria-invalid={error ? true : undefined}
      // Named by the label alone (see Switch).
      aria-labelledby={label != null && !rest["aria-label"] ? `${id}-label` : undefined}
      aria-describedby={[description != null ? `${id}-desc` : null, shows(error) ? `${id}-error` : null].filter(Boolean).join(" ") || undefined}
      className={(s) =>
        sx(
          styles.box,
          (s.checked || s.indeterminate) && styles.boxOn,
          Boolean(error) && !s.checked && styles.boxInvalid,
          bare && disabled && styles.disabled,
          bare && xstyle,
        )
      }
    >
      <Base.Indicator
        keepMounted
        render={(props, state) => (
          <span {...props} {...stylex.props(styles.indicator)}>
            <svg {...stylex.props(styles.mark)} viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path
                d={state.indeterminate ? "M4.5 8h7" : "M4 8.5 6.75 11.25 12 5"}
                pathLength={1}
                {...stylex.props(styles.stroke, (state.checked || state.indeterminate) && styles.drawn)}
              />
            </svg>
          </span>
        )}
      />
    </Base.Root>
  );
  if (bare) return box;
  return (
    <div {...stylex.props(styles.root, disabled && styles.disabled, xstyle)}>
      {/* biome-ignore lint/a11y/noLabelWithoutControl: Base UI's checkbox inside is the control */}
      <label {...stylex.props(stylex.defaultMarker(), styles.row, card && styles.card, card && rest.checked && styles.cardOn)}>
        <span {...stylex.props(styles.control)}>{box}</span>
        <span {...stylex.props(styles.text)}>
          {label != null && (
            <span {...stylex.props(styles.label, card && styles.labelCard)} id={`${id}-label`}>
              {label}
            </span>
          )}
          {description != null && (
            <span {...stylex.props(styles.desc)} id={`${id}-desc`}>
              {description}
            </span>
          )}
        </span>
      </label>
      {shows(error) && (
        <p {...stylex.props(styles.error, card && styles.errorCard)} id={`${id}-error`} aria-live="polite">
          {error}
        </p>
      )}
    </div>
  );
}

const styles = stylex.create({
  root: { display: "flex", flexDirection: "column", gap: 4, minWidth: 0, fontSize: 13, lineHeight: "20px", color: colors.ink },
  disabled: { opacity: 0.5, pointerEvents: "none" },
  row: { display: "flex", alignItems: "flex-start", gap: 10, minWidth: 0 },
  card: {
    paddingBlock: 10,
    paddingInline: 12,
    borderRadius: 8,
    backgroundColor: colors.card,
    boxShadow: { default: shadows.control, ":hover": shadows.controlHover },
  },
  cardOn: { backgroundColor: colors.wash },
  control: { display: "grid", flex: "none", placeItems: "center", width: 16, height: 20 },
  box: {
    display: "grid",
    placeItems: "center",
    flex: "none",
    width: 16,
    height: 16,
    padding: 0,
    borderRadius: 4.5,
    backgroundColor: colors.card,
    boxShadow: {
      default: `inset 0 0 0 1px ${colors.checkEdge}`,
      ":hover": `inset 0 0 0 1px ${colors.muted}`,
      [stylex.when.ancestor(":hover")]: `inset 0 0 0 1px ${colors.muted}`,
    },
    color: colors.onButton,
    transform: { default: null, ":active": "scale(0.9)" },
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: 2,
    transitionProperty: "background-color, transform",
    transitionDuration: "160ms",
    transitionTimingFunction: layout.ease,
  },
  boxOn: {
    backgroundColor: colors.button,
    boxShadow: { default: "none", ":hover": "none", [stylex.when.ancestor(":hover")]: "none" },
  },
  boxInvalid: {
    boxShadow: { default: `inset 0 0 0 1px ${colors.danger}`, ":hover": `inset 0 0 0 1px ${colors.danger}` },
  },
  indicator: { display: "grid", placeItems: "center" },
  mark: { display: "block", width: 16, height: 16, fill: "none", stroke: "currentColor" },
  // The tick draws itself in.
  stroke: {
    strokeWidth: 1.8,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    strokeDasharray: 1,
    strokeDashoffset: 1,
  },
  drawn: { strokeDashoffset: 0, transition: `stroke-dashoffset 260ms 40ms ${layout.ease}` },
  text: { display: "grid", minWidth: 0 },
  label: { overflowWrap: "anywhere" },
  labelCard: { fontWeight: 500 },
  desc: { fontSize: 12, lineHeight: "16px", color: colors.muted, overflowWrap: "anywhere" },
  error: { margin: 0, marginInlineStart: 26, fontSize: 12, lineHeight: "16px", color: colors.danger, overflowWrap: "anywhere" },
  errorCard: { marginInlineStart: 2 },
});
