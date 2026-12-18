import { NumberField } from "@base-ui/react/number-field";
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useRef } from "react";
import { UiIcon } from "@/icon";
import { IconMinusMedium, IconPlusMedium } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import { useUi } from "@/uiText";
import { fieldEndWithAction, fieldSizes, fieldStyles } from "./field.styles.ts";
import { sx, type XStyle } from "./sx.ts";

export type NumberInputProps = {
  value: number | null;
  onValueChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  /** Quiet text right after the number ("minutes"). */
  unit?: ReactNode;
  size?: "sm" | "md" | "lg";
  disabled?: boolean;
  "aria-label"?: string;
  xstyle?: XStyle;
};

/** A whole-number field with − and + at its end; arrows step it, Shift steps by ten. */
export function NumberInput({ value, onValueChange, min, max, step = 1, unit, size = "md", disabled, xstyle, ...rest }: NumberInputProps) {
  const labels = useUi();
  const input = useRef<HTMLInputElement>(null);
  return (
    <NumberField.Root
      value={value}
      onValueChange={(next) => onValueChange(next)}
      min={min}
      max={max}
      step={step}
      // Whole numbers: Alt+arrow (the small step) doesn't make a fraction, and none is shown.
      smallStep={step}
      largeStep={step * 10}
      format={{ maximumFractionDigits: 0 }}
      disabled={disabled}
      className={sx(fieldStyles.root, disabled && fieldStyles.disabled, xstyle)}
    >
      <NumberField.Group
        className={sx(fieldStyles.box, fieldSizes[size], fieldEndWithAction[size], styles.box)}
        // The input is only as wide as the number: a press anywhere else in the field (not the steppers) types there.
        onMouseDown={(e) => {
          if (disabled || (e.target as HTMLElement).closest("input, button")) return;
          e.preventDefault();
          input.current?.focus();
        }}
      >
        <NumberField.Input ref={input} aria-label={rest["aria-label"]} className={sx(fieldStyles.input, styles.input)} />
        {unit != null && <span {...stylex.props(styles.unit)}>{unit}</span>}
        <span {...stylex.props(styles.steps)}>
          <NumberField.Decrement aria-label={labels.decrease} className={sx(fieldStyles.action, disabled && styles.stepAsField)}>
            <UiIcon icon={IconMinusMedium} size={14} />
          </NumberField.Decrement>
          <NumberField.Increment aria-label={labels.increase} className={sx(fieldStyles.action, disabled && styles.stepAsField)}>
            <UiIcon icon={IconPlusMedium} size={14} />
          </NumberField.Increment>
        </span>
      </NumberField.Group>
    </NumberField.Root>
  );
}

const styles = stylex.create({
  box: { gap: 4 },
  // As wide as its text, so the unit follows the number.
  input: { flex: "0 1 auto", minWidth: "2ch", fieldSizing: "content", fontVariantNumeric: "tabular-nums" },
  unit: { flex: "0 1 auto", minWidth: 0, color: colors.muted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", userSelect: "none" },
  steps: { display: "flex", flex: "none", gap: 2, marginInlineStart: "auto", paddingInlineStart: 4 },
  // The whole field off is dimmed once, on the field; a stepper at the min or max dims itself (fieldStyles.action).
  stepAsField: { opacity: { default: null, ":disabled": 1 } },
});
