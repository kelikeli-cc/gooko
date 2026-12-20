import * as stylex from "@stylexjs/stylex";
import { type ComponentPropsWithRef, type ReactNode, useId, useState } from "react";
import { useRegionLocale } from "@/i18n";
import { UiIcon } from "@/icon";
import { IconExpand45, IconMinimize45 } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import { useUi } from "@/uiText";
import { fieldStyles } from "./field.styles.ts";
import { withClass, type XStyle } from "./sx.ts";

export type TextAreaProps = Omit<ComponentPropsWithRef<"textarea">, "rows"> & {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  optional?: boolean;
  counter?: boolean;
  /** Grows with its text between these many lines. */
  minRows?: number;
  maxRows?: number;
  /** A corner button that gives it `expandedRows` lines. */
  expandable?: boolean;
  expandedRows?: number;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** ⌘↵ / Ctrl↵ */
  onSubmitShortcut?: (value: string) => void;
  xstyle?: XStyle;
  inputXstyle?: XStyle;
};

const shows = (v: ReactNode) => v != null && typeof v !== "boolean" && v !== "";
/** The text's padding above and below (styles.input). */
const PAD = 7;

export function TextArea({
  label,
  hint,
  error,
  optional = false,
  counter = false,
  minRows = 3,
  maxRows = 10,
  expandable = false,
  expandedRows = 16,
  expanded: expandedProp,
  onExpandedChange,
  onSubmitShortcut,
  className,
  xstyle,
  inputXstyle,
  id,
  value,
  defaultValue,
  onChange,
  onKeyDown,
  disabled,
  readOnly,
  maxLength,
  ref,
  "aria-describedby": describedBy,
  ...rest
}: TextAreaProps) {
  const lang = useRegionLocale();
  const labels = useUi();
  const autoId = useId();
  const inputId = id ?? `${autoId}-input`;
  const messageId = `${autoId}-message`;
  const counterId = `${autoId}-count`;
  const [own, setOwn] = useState(String(defaultValue ?? ""));
  const text = value !== undefined && value !== null ? String(value) : own;
  const [ownExpanded, setOwnExpanded] = useState(false);
  const expanded = expandable && (expandedProp ?? ownExpanded);
  const invalid = Boolean(error) || rest["aria-invalid"] === true || rest["aria-invalid"] === "true";
  const message = shows(error) ? error : shows(hint) ? hint : null;
  const showCount = counter && typeof maxLength === "number";
  const fallbackName = label == null && !rest["aria-label"] && !rest["aria-labelledby"] && typeof rest.placeholder === "string" ? rest.placeholder : undefined;

  // The height follows the text (`field-sizing: content`) between the row limits; past the top it scrolls.
  const rowsMin = expanded ? Math.max(expandedRows, minRows) : minRows;
  const rowsMax = expanded ? Math.max(expandedRows, maxRows) : Math.max(maxRows, minRows);
  const rowLimits = { minHeight: `calc(${rowsMin}lh + ${PAD * 2}px)`, maxHeight: `calc(${rowsMax}lh + ${PAD * 2}px)` };

  const toggle = () => {
    const next = !expanded;
    if (expandedProp === undefined) setOwnExpanded(next);
    onExpandedChange?.(next);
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
      <div {...stylex.props(fieldStyles.box, styles.box, invalid && fieldStyles.boxInvalid, (readOnly || disabled) && fieldStyles.boxQuiet)}>
        <textarea
          {...rest}
          ref={ref}
          id={inputId}
          {...stylex.props(fieldStyles.input, styles.input, expandable && styles.inputExpandable, inputXstyle)}
          rows={minRows}
          style={{ ...rowLimits, ...rest.style }}
          value={value}
          defaultValue={defaultValue}
          disabled={disabled}
          readOnly={readOnly}
          maxLength={maxLength}
          dir={rest.dir ?? "auto"}
          aria-label={rest["aria-label"] ?? fallbackName}
          aria-invalid={invalid || undefined}
          aria-describedby={[describedBy, message ? messageId : null, showCount ? counterId : null].filter(Boolean).join(" ") || undefined}
          aria-keyshortcuts={onSubmitShortcut ? "Meta+Enter Control+Enter" : rest["aria-keyshortcuts"]}
          onChange={(e) => {
            if (value === undefined) setOwn(e.target.value);
            onChange?.(e);
          }}
          onKeyDown={(e) => {
            if (onSubmitShortcut && e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onSubmitShortcut(e.currentTarget.value);
            }
            onKeyDown?.(e);
          }}
        />
        {expandable && !disabled && (
          <button
            type="button"
            {...stylex.props(fieldStyles.action, styles.expand)}
            aria-label={expanded ? labels.showLess : labels.showAll}
            aria-pressed={expanded}
            aria-controls={inputId}
            onClick={toggle}
          >
            <UiIcon icon={expanded ? IconMinimize45 : IconExpand45} size={14} />
          </button>
        )}
      </div>
      {(message || showCount) && (
        <div {...stylex.props(fieldStyles.foot)}>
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
              {text.length.toLocaleString(lang)}/{maxLength.toLocaleString(lang)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

const styles = stylex.create({
  box: { position: "relative", alignItems: "stretch", padding: 0, borderRadius: 8 },
  input: {
    display: "block",
    width: "100%",
    fieldSizing: "content",
    paddingBlock: PAD,
    paddingInline: 10,
    borderRadius: "inherit",
    fontSize: 13,
    lineHeight: "20px",
    overflowWrap: "anywhere",
    resize: "none",
    overflowY: "auto",
    scrollbarWidth: "thin",
    color: colors.ink,
  },
  // The corner button keeps clear of the text.
  inputExpandable: { paddingInlineEnd: 36 },
  expand: { position: "absolute", top: 4, insetInlineEnd: 4, width: 26, height: 26 },
});
