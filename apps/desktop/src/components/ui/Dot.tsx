import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { colors } from "@/theme/tokens.stylex";
import type { XStyle } from "./sx.ts";

/**
 * What a dot says, the same wherever one shows and the same as on iOS (`AlertTone`): `new`, something not read yet;
 * `wait`, it waits on the person; `fail`, it went wrong. `ok` and `idle` ask for nothing (docs/design-system.md §3).
 */
export type DotTone = "new" | "wait" | "fail" | "ok" | "idle";

/** The 6 px dot before a title or a line of text. Drawn only: what it says is said in words by what holds it. */
export function Dot({ tone, xstyle }: { tone: DotTone; xstyle?: XStyle }) {
  return <span aria-hidden="true" {...stylex.props(styles.dot, TONE[tone], xstyle)} />;
}

/**
 * A picture (an avatar, a folder) with a dot on its top right corner. The picture is cut away around the dot, so it stands
 * clear on any background without knowing its color. `icon`: a 16 px icon instead of an avatar.
 */
export function WithDot({ tone, icon, children }: { tone?: DotTone; icon?: boolean; children: ReactNode }) {
  return (
    <span {...stylex.props(styles.wrap)} data-dot={tone}>
      <span {...stylex.props(styles.picture, tone && (icon ? styles.cutIcon : styles.cutAvatar))}>{children}</span>
      {tone && <span aria-hidden="true" {...stylex.props(styles.dot, icon ? styles.onIcon : styles.onAvatar, TONE[tone])} />}
    </span>
  );
}

const styles = stylex.create({
  dot: { display: "block", flexShrink: 0, width: 6, height: 6, borderRadius: "50%" },
  wrap: { position: "relative", display: "inline-flex", flexShrink: 0 },
  picture: { display: "inline-flex" },
  // Each hole is centered on its dot, 2 px wider all round.
  cutAvatar: { maskImage: "radial-gradient(circle at calc(100% - 2px) 2px, transparent 5.5px, black 6px)" },
  onAvatar: { position: "absolute", top: -2, right: -2, width: 8, height: 8 },
  cutIcon: { maskImage: "radial-gradient(circle at calc(100% - 1px) 2px, transparent 4px, black 4.5px)" },
  onIcon: { position: "absolute", top: -1, right: -2 },
});

const TONE = stylex.create({
  new: { backgroundColor: colors.dotNew },
  wait: { backgroundColor: colors.dotWait },
  fail: { backgroundColor: colors.dotFail },
  ok: { backgroundColor: colors.ok },
  idle: { backgroundColor: colors.faint },
});
