// Lightweight monospace code editor with synchronized line numbers, Tab indent, and Cmd+S / Cmd+Enter save.
import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, useMemo, useRef } from "react";
import { mergeStylexClass } from "@/theme/shared.styles";
import { colors, radii, typography } from "@/theme/tokens.stylex";

export interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  onSave?: () => void;
  placeholder?: string;
  ariaLabel?: string;
  minRows?: number;
  disabled?: boolean;
  className?: string;
}

export function CodeEditor({ value, onChange, onSave, placeholder, ariaLabel, minRows = 6, disabled, className }: CodeEditorProps) {
  const gutterRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const rawLines = useMemo(() => value.split("\n").length, [value]);
  const lineCount = Math.max(minRows, rawLines);
  const visibleRows = Math.min(16, Math.max(minRows, rawLines + 1));

  const handleScroll = () => {
    if (gutterRef.current && textareaRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if ((e.metaKey || e.ctrlKey) && (e.key === "s" || e.key === "S" || e.key === "Enter")) {
      e.preventDefault();
      onSave?.();
      return;
    }
    if (e.key === "Escape") {
      // Handled: it only leaves the editor, not the page or dialog around it (and its draft).
      e.preventDefault();
      e.currentTarget.blur();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      if (e.shiftKey) {
        const lineStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
        const linePrefix = value.slice(lineStart, lineStart + 2);
        const remove = linePrefix === "  " ? 2 : linePrefix.startsWith(" ") || linePrefix.startsWith("\t") ? 1 : 0;
        if (remove > 0) {
          const next = `${value.slice(0, lineStart)}${value.slice(lineStart + remove)}`;
          onChange(next);
          requestAnimationFrame(() => {
            el.selectionStart = Math.max(lineStart, start - remove);
            el.selectionEnd = Math.max(lineStart, end - remove);
          });
        }
        return;
      }
      // Prefer execCommand("insertText") so Chromium preserves the native Cmd+Z undo stack.
      if (document.execCommand("insertText", false, "  ")) return;
      const next = `${value.slice(0, start)}  ${value.slice(end)}`;
      onChange(next);
      requestAnimationFrame(() => {
        el.selectionStart = start + 2;
        el.selectionEnd = start + 2;
      });
    }
  };

  return (
    <div {...mergeStylexClass(className, stylex.props(styles.root, styles.rootHeight(visibleRows * 20 + 20)))} data-disabled={disabled || undefined}>
      <div ref={gutterRef} {...stylex.props(styles.gutter)} aria-hidden="true">
        {Array.from({ length: lineCount }, (_, i) => (
          <span key={i}>{i + 1}</span>
        ))}
      </div>
      <textarea
        ref={textareaRef}
        {...stylex.props(styles.input)}
        aria-label={ariaLabel}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        onChange={(e) => onChange(e.target.value)}
        onScroll={handleScroll}
        onKeyDown={handleKeyDown}
      />
    </div>
  );
}

const styles = stylex.create({
  root: {
    display: "flex",
    alignItems: "stretch",
    minHeight: 100,
    maxHeight: 360,
    borderRadius: radii.sm,
    backgroundColor: colors.tray,
    boxShadow: {
      default: `inset 0 0 0 0.5px ${colors.line}`,
      ":focus-within": `inset 0 0 0 1px ${colors.accent}, 0 0 0 2px color-mix(in srgb, ${colors.accent} 16%, transparent)`,
    },
    overflow: "hidden",
  },
  rootHeight: (height: number) => ({
    height,
  }),
  gutter: {
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    minWidth: 40,
    paddingTop: 10,
    paddingRight: 8,
    paddingBottom: 10,
    paddingLeft: 6,
    backgroundColor: `color-mix(in srgb, ${colors.line} 28%, transparent)`,
    borderRightWidth: 0.5,
    borderRightStyle: "solid",
    borderRightColor: colors.line,
    color: colors.muted,
    fontFamily: typography.mono,
    fontSize: 12,
    lineHeight: "20px",
    fontVariantNumeric: "tabular-nums",
    textAlign: "right",
    userSelect: "none",
    overflow: "hidden",
  },
  input: {
    flex: 1,
    minWidth: 0,
    height: "100%",
    margin: 0,
    paddingBlock: 10,
    paddingInline: 12,
    borderWidth: 0,
    outline: "none",
    resize: "none",
    backgroundColor: "transparent",
    color: colors.ink,
    "::placeholder": {
      color: colors.faint,
    },
    fontFamily: typography.mono,
    fontSize: 12,
    lineHeight: "20px",
    tabSize: 2,
    whiteSpace: "pre",
    overflow: "auto",
    scrollbarWidth: "thin",
  },
});
