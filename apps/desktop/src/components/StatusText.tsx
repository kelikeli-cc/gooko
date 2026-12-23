// A state said quietly: a 6 px dot and plain text, no tinted pill (docs/design-system.md §3). A badge is for what
// needs the person; this is for the rest (connected, online, signed in, ready).
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { mergeStylexClass } from "@/theme/shared.styles";
import { colors } from "@/theme/tokens.stylex";

export type StatusTone = "ok" | "warn" | "danger" | "muted";

/** `dot={false}` for a plain attribute (primary, built-in) said in muted text. */
export function StatusText({ tone = "muted", dot = true, children, className }: { tone?: StatusTone; dot?: boolean; children: ReactNode; className?: string }) {
  return (
    <span {...mergeStylexClass(className, stylex.props(styles.root, tone === "warn" && styles.warnText, tone === "danger" && styles.dangerText))}>
      {dot && <span {...stylex.props(styles.dot, DOT[tone])} aria-hidden="true" />}
      {children}
    </span>
  );
}

const styles = stylex.create({
  root: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    color: colors.muted,
    fontSize: 12,
    fontWeight: 400,
    lineHeight: "16px",
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  },
  // The amber is too light for text (about 2.9:1 on white): the dot carries it, the words are full ink.
  warnText: {
    color: colors.ink,
  },
  dangerText: {
    color: colors.danger,
  },
  dot: {
    flex: "none",
    width: 6,
    height: 6,
    borderRadius: "50%",
  },
  ok: {
    backgroundColor: colors.ok,
  },
  warn: {
    backgroundColor: colors.dotWait,
  },
  danger: {
    backgroundColor: colors.dotFail,
  },
  muted: {
    backgroundColor: colors.faint,
  },
});

const DOT = { ok: styles.ok, warn: styles.warn, danger: styles.danger, muted: styles.muted } as const;
