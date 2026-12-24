import { useState } from "react";
import { TextField, type TextFieldProps } from "@/components/ui/TextField";
import { useClock } from "../clock.ts";
import { parseClock, shiftClock } from "../routineCadence.ts";

/**
 * A time of day typed as text ("930", "9:30", "21.15", "9:30 PM"), settled on blur or Enter; ↑/↓ move it by 5 minutes.
 * `value` is "HH:MM" once settled, shown as this Mac writes it. The native time picker's popup cannot be styled.
 */
export function ClockField({
  value,
  invalid = false,
  onChange,
  onSettle,
  onEnter,
  ...field
}: Pick<TextFieldProps, "size" | "xstyle" | "aria-label" | "aria-describedby"> & {
  value: string;
  invalid?: boolean;
  onChange: (value: string) => void;
  onSettle?: () => void;
  /** Enter was pressed on a time that reads as one. */
  onEnter?: (field: HTMLElement) => void;
}) {
  const clock = useClock();
  // What is being typed; a settled value shows as this Mac writes it.
  const [draft, setDraft] = useState<string>();
  const text = draft ?? clock.value(value);
  const settle = () => {
    onSettle?.();
    const next = parseClock(text);
    // Only what was typed: passing through the field changes nothing.
    if (next && draft !== undefined) {
      onChange(next);
      setDraft(undefined);
    }
    return next;
  };
  return (
    <TextField
      {...field}
      aria-invalid={invalid || undefined}
      inputMode={clock.hourCycle === "h23" ? "numeric" : "text"}
      value={text}
      placeholder={clock.value("09:00")}
      onChange={(e) => {
        setDraft(e.target.value);
        onChange(e.target.value);
      }}
      onBlur={settle}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
          e.preventDefault();
          if (settle()) onEnter?.(e.currentTarget);
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const time = parseClock(text);
          if (time) {
            onChange(shiftClock(time, e.key === "ArrowUp" ? 5 : -5));
            setDraft(undefined);
          }
        }
      }}
    />
  );
}
