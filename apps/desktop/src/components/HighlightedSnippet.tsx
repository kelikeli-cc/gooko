// Highlighted full-text search snippet shared by CommandPalette (⌘K) and the history panel (⌘F).
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { colors } from "@/theme/tokens.stylex";

export function HighlightedSnippet({ text, spans }: { text: string; spans?: readonly (readonly [number, number])[] }) {
  if (!spans || spans.length === 0) return <>{text}</>;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < spans.length; i += 1) {
    const [rawStart, rawEnd] = spans[i]!;
    const start = Math.max(cursor, Math.min(text.length, rawStart));
    const end = Math.max(start, Math.min(text.length, rawEnd));
    if (start > cursor) nodes.push(text.slice(cursor, start));
    if (end > start) {
      nodes.push(
        <mark key={i} {...stylex.props(styles.mark)}>
          {text.slice(start, end)}
        </mark>,
      );
    }
    cursor = Math.max(cursor, end);
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return <>{nodes}</>;
}

const styles = stylex.create({
  mark: {
    backgroundColor: colors.accentSoft,
    // Seen on a selected row too, whose gray is close to the mark's.
    fontWeight: 500,
    color: colors.ink,
    borderRadius: 3,
    paddingInline: 2,
  },
});
