import * as stylex from "@stylexjs/stylex";
import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import { UiIcon } from "@/icon";
import { IconCheckmark1, IconSquareBehindSquare1 } from "@/icons/central";
import { colors, layout, radii, typography } from "@/theme/tokens.stylex";
import { useUi } from "@/uiText";
import { useHighlightedLines } from "../../codeHighlighter.ts";
import { withClass, type XStyle } from "./sx.ts";
import { useCopyFeedback } from "./useCopyFeedback.ts";

export type CodeBlockProps = {
  code: string;
  /** Colored by Shiki once its grammar loads (plain text meanwhile, for a log, or a file over 128 KB). */
  language?: string;
  filename?: string;
  showLineNumbers?: boolean;
  /** Long lines wrap instead of scrolling sideways (logs). */
  wrap?: boolean;
  maxHeight?: number | string;
  copyable?: boolean;
  onCopy?: (code: string) => void;
  className?: string;
  style?: CSSProperties;
  xstyle?: XStyle;
};

const NAMES: Record<string, string> = {
  ts: "TypeScript",
  typescript: "TypeScript",
  tsx: "TSX",
  js: "JavaScript",
  javascript: "JavaScript",
  jsx: "JSX",
  json: "JSON",
  bash: "Bash",
  sh: "Shell",
  zsh: "Zsh",
  python: "Python",
  py: "Python",
};

/** Code or a log in a quiet frame: a caption with its name and a copy button, line numbers that stay put. */
export function CodeBlock({
  code,
  language,
  filename,
  showLineNumbers = false,
  wrap = false,
  maxHeight,
  copyable = true,
  onCopy,
  className,
  style,
  xstyle,
}: CodeBlockProps) {
  const shown = code.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  const highlighted = useHighlightedLines(shown, language);
  const lines = shown.split("\n");
  const label = filename || (language ? (NAMES[language.toLowerCase()] ?? language) : "");
  const labels = useUi();
  const scroller = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  const { copied, copy: copyText } = useCopyFeedback();

  // A box that scrolls can be reached with the keyboard.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when what decides the size changes
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const check = () => setScrolls(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [shown, wrap, maxHeight, showLineNumbers]);

  const copy = () => copyText(code).then((ok) => ok && onCopy?.(code));
  const digits = String(lines.length).length;

  return (
    <figure {...withClass(className, stylex.props(styles.figure, xstyle))} style={style}>
      {(label || copyable) && (
        <figcaption {...stylex.props(styles.head)}>
          <span {...stylex.props(styles.label)} dir="auto" title={label || undefined}>
            {label}
          </span>
          {copyable && (
            <button
              type="button"
              {...stylex.props(styles.copy, copied && styles.copied)}
              aria-label={copied ? labels.copied : labels.copyCode}
              title={copied ? labels.copied : labels.copyCode}
              onClick={copy}
            >
              <span {...stylex.props(styles.copyIcon, copied && styles.copyIconOut)}>
                <UiIcon icon={IconSquareBehindSquare1} size={15} />
              </span>
              <span {...stylex.props(styles.copyIcon, !copied && styles.copyIconOut)}>
                <UiIcon icon={IconCheckmark1} size={15} />
              </span>
            </button>
          )}
        </figcaption>
      )}
      {/* Screen readers hear the copy; the button's new name alone isn't announced. */}
      {copyable && (
        <span {...stylex.props(styles.sr)} role="status">
          {copied ? labels.copied : ""}
        </span>
      )}
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: the label goes with the region role, both only while it scrolls */}
      <div
        ref={scroller}
        {...stylex.props(styles.scroll)}
        style={maxHeight != null ? { maxHeight } : undefined}
        tabIndex={scrolls ? 0 : undefined}
        role={scrolls ? "region" : undefined}
        aria-label={scrolls ? label || labels.code : undefined}
      >
        <pre {...stylex.props(styles.pre)} dir="ltr">
          <code {...stylex.props(styles.code, wrap && styles.codeWrap)}>
            {lines.map((line, i) => (
              <span key={i} {...stylex.props(styles.line, showLineNumbers && styles.lineNumbered)}>
                {showLineNumbers && (
                  <span {...stylex.props(styles.number)} style={{ minWidth: `calc(${digits}ch + 30px)` }} aria-hidden="true">
                    {i + 1}
                  </span>
                )}
                <span {...stylex.props(styles.text, wrap && styles.textWrap)}>
                  {highlighted
                    ? highlighted[i]?.map((span, j) => (
                        <span key={j} style={span.style}>
                          {span.content}
                        </span>
                      ))
                    : line}
                </span>
              </span>
            ))}
          </code>
        </pre>
      </div>
    </figure>
  );
}

const styles = stylex.create({
  figure: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    margin: 0,
    overflow: "hidden",
    borderRadius: radii.md,
    backgroundColor: colors.codeBg,
    boxShadow: `0 0 0 0.5px ${colors.line}`,
    color: colors.ink,
    fontFamily: typography.sans,
    fontSize: 13,
    lineHeight: "20px",
  },
  head: {
    position: "relative",
    display: "flex",
    flex: "none",
    alignItems: "center",
    gap: 8,
    height: 36,
    paddingBlock: 0,
    paddingInlineStart: 14,
    paddingInlineEnd: 6,
    boxShadow: `inset 0 -0.5px 0 ${colors.line}`,
  },
  label: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    fontSize: 12,
    lineHeight: "16px",
    fontWeight: 500,
    color: colors.muted,
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  sr: { position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)", whiteSpace: "nowrap" },
  copy: {
    position: "relative",
    display: "grid",
    flex: "none",
    placeItems: "center",
    width: 24,
    height: 24,
    padding: 0,
    borderWidth: 0,
    borderRadius: 6,
    backgroundColor: { default: "transparent", ":hover": colors.wash },
    color: { default: colors.muted, ":hover": colors.ink },
    transitionProperty: "background-color, color",
    transitionDuration: "140ms",
  },
  copied: { color: colors.ink },
  copyIcon: {
    position: "absolute",
    display: "grid",
    transitionProperty: "opacity, transform",
    transitionDuration: "180ms, 240ms",
    transitionTimingFunction: `ease, ${layout.ease}`,
  },
  copyIconOut: { opacity: 0, transform: "scale(0.7)" },
  scroll: {
    position: "relative",
    flex: "1 1 auto",
    minWidth: 0,
    minHeight: 0,
    overflow: "auto",
    overscrollBehaviorX: "contain",
    scrollbarWidth: "thin",
    outline: { default: null, ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: -2,
  },
  pre: {
    margin: 0,
    paddingBlock: 10,
    paddingInline: 0,
    fontFamily: typography.mono,
    fontSize: 12,
    lineHeight: "20px",
    color: colors.ink,
    tabSize: 2,
    textAlign: "left",
  },
  code: { display: "block", width: "max-content", minWidth: "100%", font: "inherit" },
  codeWrap: { width: "auto" },
  line: { display: "flex", minHeight: 20, paddingBlock: 0, paddingInline: 14 },
  lineNumbered: { paddingInlineStart: 0 },
  number: {
    position: "sticky",
    left: 0,
    zIndex: 1,
    flex: "none",
    paddingInlineStart: 16,
    paddingInlineEnd: 14,
    backgroundColor: colors.codeBg,
    color: colors.faint,
    textAlign: "right",
    fontVariantNumeric: "tabular-nums",
    userSelect: "none",
  },
  text: { flex: "1 0 auto", whiteSpace: "pre" },
  textWrap: { flex: "1 1 auto", minWidth: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
});
