import * as stylex from "@stylexjs/stylex";
import { parseDay } from "@/days";
import { UiIcon } from "@/icon";
import { IconCalendar1 } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import { fullDate } from "@/time";
import { useUi } from "@/uiText";
import { DatePicker, type DatePickerProps } from "./DatePicker.tsx";
import { fieldSizes, fieldStyles, fieldTrigger } from "./field.styles.ts";

export type DateFieldProps = Pick<DatePickerProps, "value" | "min" | "max" | "onChange" | "aria-label"> & {
  size?: "sm" | "md" | "lg";
  title?: string;
};

/** A day picked from a calendar: a field that reads as the region writes the day and opens the calendar under it. */
export function DateField({ size = "md", title, ...picker }: DateFieldProps) {
  const labels = useUi();
  const day = picker.value ? parseDay(picker.value) : undefined;
  return (
    <DatePicker
      {...picker}
      trigger={({ open, triggerProps }) => (
        <button
          {...triggerProps}
          type="button"
          title={title}
          aria-label={day ? `${picker["aria-label"]}: ${fullDate(day.getTime())}` : picker["aria-label"]}
          {...stylex.props(fieldStyles.box, fieldSizes[size], fieldTrigger.box, open && fieldTrigger.open)}
        >
          <span {...stylex.props(fieldTrigger.value, !day && fieldTrigger.placeholder)}>{day ? fullDate(day.getTime()) : labels.choose}</span>
          <span {...stylex.props(styles.icon)}>
            <UiIcon icon={IconCalendar1} size={14} />
          </span>
        </button>
      )}
    />
  );
}

const styles = stylex.create({ icon: { display: "grid", flex: "none", color: colors.muted } });
