// PR icon + number in the PR's status color in the conversation header; the icon alone, in gray, in the sidebar rows.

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
    fontSize: 12,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    lineHeight: 1,
    color: colors.muted,
  },
  open: { color: colors.ok },
  merged: { color: colors.merged },
  failed: { color: colors.warn },
  closed: { textDecoration: "line-through" },
  numbered: { "--icon-stroke": 1.75 },
});

export function PrMark({
  number,
  tone,
  iconOnly = false,
}: {
  number: number;
  tone: PrTone;
  /** The icon alone, without color: a list of rows is not the place to say how each pull request stands. */
  iconOnly?: boolean;
}) {
  return (
    <span
      {...stylex.props(
        styles.mark,
        !iconOnly && styles.numbered,
        !iconOnly && tone === "open" && styles.open,
        !iconOnly && tone === "merged" && styles.merged,
        !iconOnly && tone === "failed" && styles.failed,
      )}
      data-tone={tone}
    >
      <Icon icon={tone === "merged" ? IconMerged : IconPullRequest} />
      {!iconOnly && <span {...stylex.props(tone === "closed" && styles.closed)}>#{number}</span>}
    </span>
  );
}

/** Opens the PR on GitHub in the system browser (the main process hands http(s) window opens to the OS). */
export function openPr(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}
