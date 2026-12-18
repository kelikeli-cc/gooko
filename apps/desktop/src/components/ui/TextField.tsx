import * as stylex from "@stylexjs/stylex";
import { type ComponentPropsWithRef, type ReactNode, useId, useRef, useState } from "react";
import { UiIcon } from "@/icon";
import { IconCheckmark1, IconCircleX, IconEyeOpen, IconEyeSlash, IconSquareBehindSquare1 } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import { useUi } from "@/uiText";
import { fieldEndWithAction, fieldSizes, fieldStyles } from "./field.styles.ts";
import { withClass, type XStyle } from "./sx.ts";
import { useCopyFeedback } from "./useCopyFeedback.ts";

export type TextFieldProps = Omit<ComponentPropsWithRef<"input">, "size" | "prefix"> & {
  label?: ReactNode;
  hint?: ReactNode;
  /** Replaces the hint, turns the field red. */
  error?: ReactNode;
  /** Inside the box before the value: an icon, or text (cut at its start when long). */
  prefix?: ReactNode;
  suffix?: ReactNode;
  size?: "sm" | "md" | "lg";
  optional?: boolean;
  /** A clear button while there is text (Esc clears too). */
  clearable?: boolean;
  copyable?: boolean;
  /** Shows length/maxLength under the field. */
  counter?: boolean;
  onClear?: () => void;
  /** Styles for the outer column (label, box, message). */
  xstyle?: XStyle;
  /** Styles for the input itself (a monospace value). */
  inputXstyle?: XStyle;
};

const shows = (v: ReactNode) => v != null && typeof v !== "boolean" && v !== "";

export function TextField({
  label,
  hint,
  error,
  prefix,
  suffix,
  size = "md",
  optional = false,
  clearable = false,
  copyable = false,
  counter = false,
  onClear,
  onKeyDown,
  className,
  xstyle,
  inputXstyle,
  id,
  type = "text",
  value,
  defaultValue,
  onChange,
  disabled,
  readOnly,
  maxLength,
  ref,
  "aria-describedby": describedBy,
  ...rest
}: TextFieldProps) {
  const labels = useUi();
  const autoId = useId();
  const inputId = id ?? `${autoId}-input`;
  const messageId = `${autoId}-message`;
  const counterId = `${autoId}-count`;
  const input = useRef<HTMLInputElement | null>(null);
  const [own, setOwn] = useState(String(defaultValue ?? ""));
  const text = value !== undefined && value !== null ? String(value) : own;
  const isPassword = type === "password";
  const [revealed, setRevealed] = useState(false);
  const { copied, copy: copyText } = useCopyFeedback();
  const invalid = Boolean(error) || rest["aria-invalid"] === true || rest["aria-invalid"] === "true";
  const message = shows(error) ? error : shows(hint) ? hint : null;
  const showCount = counter && typeof maxLength === "number";
  const fallbackName = label == null && !rest["aria-label"] && !rest["aria-labelledby"] && typeof rest.placeholder === "string" ? rest.placeholder : undefined;
  const showClear = clearable && !disabled && !readOnly && text.length > 0;
  const hasAction = showClear || (isPassword && !disabled) || copyable;

  const clear = () => {
    const el = input.current;
    if (!el) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(el, "");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.focus();
    onClear?.();
  };
  // When the clipboard refuses, select the text so ⌘C still works.
  const copy = async () => {
    if (!(await copyText(text))) input.current?.select();
  };

  return (
    <div {...withClass(className, stylex.props(fieldStyles.root, disabled && fieldStyles.disabled, xstyle))}>
      {label != null && (
        <div {...stylex.props(fieldStyles.head)}>
          <label {...stylex.props(fieldStyles.label)} htmlFor={inputId}>
            {label}
          </label>
          {optional && <span {...stylex.props(fieldStyles.optional)}>{labels.optional}</span>}
        </div>
      )}
      {/* A click anywhere on the box (the prefix, the padding) puts the caret in the input. */}
      <div
        {...stylex.props(
          fieldStyles.box,
          fieldSizes[size],
          hasAction && fieldEndWithAction[size],
          invalid && fieldStyles.boxInvalid,
          (readOnly || disabled) && fieldStyles.boxQuiet,
        )}
        onPointerDown={(e) => {
          if (e.target === input.current || (e.target as HTMLElement).closest("button")) return;
          e.preventDefault();
          input.current?.focus();
        }}
      >
        {prefix != null && (
          <span {...stylex.props(styles.affix, styles.affixStart)}>
            {typeof prefix === "string" ? <span {...stylex.props(styles.affixText)}>{prefix}</span> : prefix}
          </span>
        )}
        <input
          {...rest}
          ref={(el) => {
            input.current = el;
            if (typeof ref === "function") ref(el);
            else if (ref) ref.current = el;
          }}
          id={inputId}
          {...stylex.props(fieldStyles.input, prefix != null && styles.inputAfterAffix, type === "number" && styles.number, inputXstyle)}
          type={isPassword && revealed ? "text" : type}
          value={value}
          defaultValue={defaultValue}
          disabled={disabled}
          readOnly={readOnly}
          maxLength={maxLength}
          aria-label={rest["aria-label"] ?? fallbackName}
          aria-invalid={invalid || undefined}
          aria-describedby={[describedBy, message ? messageId : null, showCount ? counterId : null].filter(Boolean).join(" ") || undefined}
          dir={rest.dir ?? "auto"}
          onKeyDown={(e) => {
            if (e.key === "Escape" && showClear) {
              e.preventDefault();
              e.stopPropagation();
              clear();
            }
            onKeyDown?.(e);
          }}
          onChange={(e) => {
            if (value === undefined) setOwn(e.target.value);
            onChange?.(e);
          }}
        />
        {suffix != null && <span {...stylex.props(styles.affix, styles.affixEnd)}>{suffix}</span>}
        {showClear && (
          <button type="button" {...stylex.props(fieldStyles.action)} aria-label={labels.clear} tabIndex={-1} onClick={clear}>
            <UiIcon icon={IconCircleX} size={16} />
          </button>
        )}
        {isPassword && !disabled && (
          <button
            type="button"
            {...stylex.props(fieldStyles.action)}
            aria-label={revealed ? labels.hidePassword : labels.showPassword}
            aria-pressed={revealed}
            onClick={() => setRevealed((r) => !r)}
          >
            <UiIcon icon={revealed ? IconEyeSlash : IconEyeOpen} size={16} />
          </button>
        )}
        {copyable && (
          <button
            type="button"
            {...stylex.props(fieldStyles.action, copied && fieldStyles.actionDone)}
            aria-label={copied ? labels.copied : labels.copyPlain}
            onClick={copy}
            disabled={disabled || !text}
          >
            <UiIcon icon={copied ? IconCheckmark1 : IconSquareBehindSquare1} size={16} />
          </button>
        )}
        {copyable && (
          <span {...stylex.props(fieldStyles.sr)} role="status">
            {copied ? labels.copied : ""}
          </span>
        )}
      </div>
      {(message || showCount) && (
        <div {...stylex.props(fieldStyles.foot)}>
          {/* The error takes the hint's place, so the form below doesn't move. */}
          {/* An error is an alert, read out whether the line was there (a hint) or appears with it; the text inside is
              swapped (and rises). */}
          <p
            {...stylex.props(fieldStyles.message, shows(error) && fieldStyles.messageError)}
            id={messageId}
            dir="auto"
            role={shows(error) ? "alert" : undefined}
          >
            <span key={shows(error) ? "error" : "hint"} {...stylex.props(fieldStyles.messageText)}>
              {message}
            </span>
          </p>
          {showCount && (
            <span
              {...stylex.props(fieldStyles.count, text.length === maxLength && fieldStyles.countFull, text.length > maxLength && fieldStyles.countOver)}
              id={counterId}
            >
              {text.length}/{maxLength}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

const styles = stylex.create({
  affix: {
    display: "inline-flex",
    flex: "0 1 auto",
    alignItems: "center",
    minWidth: 0,
    maxWidth: "70%",
    color: colors.muted,
    whiteSpace: "nowrap",
    userSelect: "none",
    overflow: "hidden",
  },
  affixStart: { marginInlineEnd: -2 },
  affixEnd: { maxWidth: "40%", marginInlineStart: -2 },
  // Long text is cut at its start: the part next to the value is the one that matters.
  affixText: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", direction: "rtl", textAlign: "left" },
  inputAfterAffix: { flex: "1 0 6em", minWidth: "6em" },
  number: { fontVariantNumeric: "tabular-nums" },
});
