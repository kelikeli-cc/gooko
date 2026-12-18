// Unified diff viewer for Session changes: virtualizes large patches on the ancestor scroll container while keeping sticky line numbers.
import * as stylex from "@stylexjs/stylex";
import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { colors, radii, shadows, typography } from "@/theme/tokens.stylex";
import { useT } from "../i18n.ts";

interface DiffLine {
  readonly kind: "meta" | "hunk" | "add" | "del" | "ctx";
  readonly oldNum?: number;
  readonly newNum?: number;
  readonly text: string;
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const HEADER_META_RE = /^(?:rename (?:from|to)|copy (?:from|to)|(?:old|new|new file|deleted file) mode|similarity index)\b/;

function parseUnifiedDiff(patch: string): DiffLine[] {
  const out: DiffLine[] = [];
  const headers: DiffLine[] = [];
  let inHunk = false;
  let oldLine = 0;
  let newLine = 0;
  const normalized = patch.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  if (!normalized) return out;
  for (const raw of normalized.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      inHunk = false;
      continue;
    }
    const hunkMatch = raw.startsWith("@@ ") ? HUNK_RE.exec(raw) : null;
    if (hunkMatch) {
      inHunk = true;
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      out.push({ kind: "hunk", text: raw });
      continue;
    }
    // Outside a hunk, skip noise headers while retaining rename/mode lines for pure-rename or empty-file diffs.
    if (!inHunk) {
      if (HEADER_META_RE.test(raw)) headers.push({ kind: "meta", text: raw });
      continue;
    }
    // Inside a hunk, deleted `-- ` (raw `--- `) and added `++ ` (raw `+++ `) lines are real file content, not headers.
    if (raw.startsWith("+")) {
      out.push({ kind: "add", newNum: newLine++, text: raw.slice(1) });
    } else if (raw.startsWith("-")) {
      out.push({ kind: "del", oldNum: oldLine++, text: raw.slice(1) });
    } else if (raw.startsWith("\\")) {
      out.push({ kind: "meta", text: raw });
    } else {
      out.push({ kind: "ctx", oldNum: oldLine++, newNum: newLine++, text: raw.startsWith(" ") ? raw.slice(1) : raw });
    }
  }
  return out.length > 0 ? out : headers;
}

export interface DiffViewerProps {
  file: string;
  patch?: string;
  binary?: boolean;
  truncated?: boolean;
  loading?: boolean;
}

const ROW_HEIGHT = 18;
const HUNK_HEIGHT = 22;
const VIRTUALIZE_THRESHOLD = 150;

function findVerticalScrollParent(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const oy = getComputedStyle(node).overflowY;
    if (oy === "auto" || oy === "scroll") return node;
    node = node.parentElement;
  }
  return null;
}

function DiffRow({ line, top }: { line: DiffLine; top?: number }) {
  const posStyle = top !== undefined ? { transform: `translateY(${top}px)` } : undefined;
  if (line.kind === "hunk") {
    return (
      <div {...stylex.props(styles.row, styles.rowHunk, top !== undefined && styles.rowAbs)} style={posStyle}>
        <span {...stylex.props(styles.num, styles.numOld, styles.numHunk, styles.numSpan2)}>⋯</span>
        <span {...stylex.props(styles.code, styles.codeHunk)}>{line.text}</span>
      </div>
    );
  }
  return (
    <div
      {...stylex.props(
        styles.row,
        line.kind === "add" && styles.rowAdd,
        line.kind === "del" && styles.rowDel,
        line.kind === "meta" && styles.rowMeta,
        top !== undefined && styles.rowAbs,
      )}
      style={posStyle}
    >
      <span
        {...stylex.props(
          styles.num,
          styles.numOld,
          line.kind === "add" && styles.numAdd,
          line.kind === "del" && styles.numDel,
          line.kind === "add" && styles.accentAdd,
          line.kind === "del" && styles.accentDel,
        )}
      >
        {line.oldNum ?? ""}
      </span>
      <span
        {...stylex.props(
          styles.num,
          styles.numNew,
          line.kind === "add" && styles.numAdd,
          line.kind === "del" && styles.numDel,
          line.kind === "add" && styles.accentAdd,
          line.kind === "del" && styles.accentDel,
        )}
      >
        {line.newNum ?? ""}
      </span>
      <span {...stylex.props(styles.code, line.kind === "meta" && styles.codeMeta)}>
        <span {...stylex.props(styles.sign, line.kind === "add" && styles.accentAdd, line.kind === "del" && styles.accentDel)} aria-hidden="true">
          {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
        </span>
        {line.text || " "}
      </span>
    </div>
  );
}

function VirtualizedDiffRows({ file, lines, minWidth }: { file: string; lines: readonly DiffLine[]; minWidth: number }) {
  const listRef = useRef<HTMLElement>(null);
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

  const measureOffset = useCallback((el: HTMLElement | null, scroller: HTMLElement | null) => {
    if (!el || !scroller) return;
    const next = Math.max(0, Math.round(el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop));
    setScrollMargin((prev) => (prev === next ? prev : next));
  }, []);

  useLayoutEffect(() => {
    const el = listRef.current;
    const scroller = findVerticalScrollParent(el);
    setScrollEl(scroller);
    measureOffset(el, scroller);
  }, [measureOffset]);

  useEffect(() => {
    const el = listRef.current;
    if (!el || !scrollEl || typeof ResizeObserver === "undefined") return;
    const update = () => measureOffset(el, scrollEl);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(scrollEl);
    if (scrollEl.firstElementChild) ro.observe(scrollEl.firstElementChild);
    return () => ro.disconnect();
  }, [scrollEl, measureOffset]);

  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollEl,
    estimateSize: (idx) => (lines[idx]?.kind === "hunk" ? HUNK_HEIGHT : ROW_HEIGHT),
    overscan: 20,
    scrollMargin,
  });

  // Re-measure when `lines` changes in place (same line count with shifted hunk indices would otherwise reuse cached sizes).
  // biome-ignore lint/correctness/useExhaustiveDependencies: lines identity triggers re-measurement on in-place diff refresh
  useLayoutEffect(() => {
    virtualizer.measure();
  }, [lines, virtualizer]);

  const virtualItems = virtualizer.getVirtualItems();
  const totalHeight = virtualizer.getTotalSize();

  return (
    <section ref={listRef} aria-label={file} {...stylex.props(styles.table, styles.virtualTable)} style={{ height: totalHeight, minWidth }}>
      {virtualItems.map((vItem) => (
        <DiffRow key={vItem.index} line={lines[vItem.index]!} top={vItem.start - scrollMargin} />
      ))}
    </section>
  );
}

/** Estimates rendered monospace columns, accounting for 8-col tab stops and double-width CJK/emoji characters. */
function visualColumns(text: string): number {
  let cols = 0;
  for (let i = 0; i < text.length; i += 1) {
    const cp = text.codePointAt(i)!;
    if (cp > 0xffff) i += 1;
    if (cp === 9) {
      cols += 8 - (cols % 8);
    } else if (
      cp >= 0x1100 &&
      (cp <= 0x115f ||
        (cp >= 0x2e80 && cp <= 0xa4cf) ||
        (cp >= 0xac00 && cp <= 0xd7a3) ||
        (cp >= 0xf900 && cp <= 0xfaff) ||
        (cp >= 0xfe10 && cp <= 0xfe6f) ||
        (cp >= 0xff00 && cp <= 0xff60) ||
        (cp >= 0xffe0 && cp <= 0xffe6) ||
        cp >= 0x1f000)
    ) {
      cols += 2;
    } else {
      cols += 1;
    }
  }
  return cols;
}

export const DiffViewer = memo(function DiffViewer({ file, patch, binary, truncated, loading }: DiffViewerProps) {
  const t = useT();
  const lines = useMemo(() => (patch ? parseUnifiedDiff(patch) : []), [patch]);
  // Precompute horizontal track width (accounting for tabs and CJK double-width glyphs) so row backgrounds and sticky gutters never clip.
  const minWidth = useMemo(() => {
    let maxCols = 0;
    for (const line of lines) {
      const cols = visualColumns(line.text);
      if (cols > maxCols) maxCols = cols;
    }
    return Math.ceil(84 + maxCols * 8.0 + 48);
  }, [lines]);

  if (loading) {
    return <div {...stylex.props(styles.empty)}>{t("chat.loading")}</div>;
  }
  if (binary) {
    return <div {...stylex.props(styles.empty)}>{t("session.diffBinary")}</div>;
  }
  if (!patch || lines.length === 0) {
    return <div {...stylex.props(styles.empty)}>{t("session.diffEmpty")}</div>;
  }

  return (
    <div {...stylex.props(styles.view)}>
      <ScrollArea orientation="horizontal" fade xstyle={styles.scrollArea}>
        {lines.length > VIRTUALIZE_THRESHOLD ? (
          <VirtualizedDiffRows file={file} lines={lines} minWidth={minWidth} />
        ) : (
          <section aria-label={file} {...stylex.props(styles.table)}>
            {lines.map((line, idx) => (
              <DiffRow key={idx} line={line} />
            ))}
          </section>
        )}
      </ScrollArea>
      {truncated && <div {...stylex.props(styles.trunc)}>{t("session.diffTruncated")}</div>}
    </div>
  );
});

const styles = stylex.create({
  view: {
    borderRadius: radii.md,
    backgroundColor: colors.card,
    boxShadow: shadows.card,
    overflow: "hidden",
  },
  scrollArea: {
    width: "100%",
  },
  table: {
    display: "flex",
    flexDirection: "column",
    width: "max-content",
    minWidth: "100%",
    fontFamily: typography.mono,
    fontSize: 11.5,
    lineHeight: "18px",
  },
  virtualTable: {
    position: "relative",
    width: "100%",
  },
  row: {
    display: "flex",
    alignItems: "stretch",
    minHeight: 18,
    width: "100%",
  },
  rowAbs: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },
  num: {
    position: "sticky",
    zIndex: 1,
    flexShrink: 0,
    width: 42,
    minWidth: 42,
    fontVariantNumeric: "tabular-nums",
    paddingBlock: 0,
    paddingInline: 6,
    textAlign: "right",
    userSelect: "none",
    color: colors.muted,
    backgroundColor: colors.card,
    borderRightWidth: 1,
    borderRightStyle: "solid",
    borderRightColor: colors.line,
    boxSizing: "border-box",
  },
  numSpan2: {
    width: 84,
    minWidth: 84,
  },
  numOld: {
    left: 0,
  },
  numNew: {
    left: 42,
  },
  numAdd: {
    backgroundColor: `color-mix(in srgb, ${colors.ok} 12%, ${colors.card})`,
  },
  numDel: {
    backgroundColor: `color-mix(in srgb, ${colors.danger} 12%, ${colors.card})`,
  },
  numHunk: {
    backgroundColor: `color-mix(in srgb, ${colors.hover} 100%, ${colors.card})`,
  },
  code: {
    paddingBlock: 0,
    paddingInline: 8,
    whiteSpace: "pre",
    color: colors.ink,
  },
  sign: {
    display: "inline-block",
    width: 12,
    userSelect: "none",
  },
  rowAdd: {
    backgroundColor: `color-mix(in srgb, ${colors.ok} 12%, transparent)`,
  },
  rowDel: {
    backgroundColor: `color-mix(in srgb, ${colors.danger} 12%, transparent)`,
  },
  accentAdd: {
    color: colors.ok,
  },
  accentDel: {
    color: colors.danger,
  },
  rowHunk: {
    backgroundColor: colors.hover,
    color: colors.muted,
  },
  codeHunk: {
    color: colors.muted,
    paddingTop: 2,
    paddingBottom: 2,
  },
  rowMeta: {
    backgroundColor: colors.hover,
  },
  codeMeta: {
    color: colors.muted,
    fontStyle: "italic",
  },
  empty: {
    padding: 12,
    fontSize: 12,
    color: colors.muted,
    textAlign: "center",
  },
  trunc: {
    paddingBlock: 6,
    paddingInline: 10,
    fontSize: 12,
    color: colors.muted,
    textAlign: "left",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
  },
});
