// PR icon + number in the PR's status color in the conversation header; the icon alone in the sidebar rows.

import * as stylex from "@stylexjs/stylex";
import { IconMerged, IconPullRequest } from "@/icons/central";
import { colors, typography } from "@/theme/tokens.stylex";
import type { PrTone } from "../../../../src/protocol.ts";
import { Icon } from "../icon.tsx";

const styles = stylex.create({
  mark: {
    display: "inline-flex",
    alignItems: "center",
    gap: 3,
    flexShrink: 0,
    fontFamily: typography.mono,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    lineHeight: 1,
    color: colors.muted,
  },
  open: { color: colors.ok },
  merged: { color: colors.merged },
  failed: { color: colors.danger },
  pending: { color: colors.warn },
  closed: { textDecoration: "line-through" },
  quiet: { color: colors.faint },
  sm: { fontSize: 11.5 },
  md: { fontSize: 12 },
});

export function PrMark({
  number,
  tone,
  size = "sm",
  label,
  quiet = false,
  iconOnly = false,
}: {
  number: number;
  tone: PrTone;
  size?: "sm" | "md";
  /** Shown instead of `#number`, e.g. `repo#12` */
  label?: string;
  /** Gray unless its checks fail (lists where many PRs sit side by side). */
  quiet?: boolean;
  /** The icon alone: its shape says open or merged, its color whether the checks fail. */
  iconOnly?: boolean;
}) {
  return (
    <span
      {...stylex.props(
        styles.mark,
        size === "md" ? styles.md : styles.sm,
        !quiet && tone === "open" && styles.open,
        !quiet && tone === "merged" && styles.merged,
        tone === "failed" && styles.failed,
        !quiet && tone === "pending" && styles.pending,
        quiet && tone !== "failed" && styles.quiet,
      )}
      data-tone={tone}
    >
      <Icon icon={tone === "merged" ? IconMerged : IconPullRequest} size={iconOnly ? 13 : size === "md" ? 12 : 11} />
      {!iconOnly && <span {...stylex.props(tone === "closed" && styles.closed)}>{label ?? `#${number}`}</span>}
    </span>
  );
}

/** Opens the PR on GitHub in the system browser (the main process hands http(s) window opens to the OS). */
export function openPr(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}
