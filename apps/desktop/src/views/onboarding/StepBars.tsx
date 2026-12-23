// Where first-run setup is, at the top of the page: a bar a step, and the count in words.

import * as stylex from "@stylexjs/stylex";
import { colors, layout, motion } from "@/theme/tokens.stylex";
import { useT } from "../../i18n.ts";

/**
 * This computer (or the pairing), the account, the first conversation; two of them for who never saw the first, because
 * Gooko was already running here. A git or proxy question belongs to the step it serves, so the count never changes.
 */
export interface SetupStage {
  readonly at: number;
  readonly of: 2 | 3;
}

export function StepBars({ stage: { at, of } }: { stage: SetupStage }) {
  const t = useT();
  return (
    <div {...stylex.props(styles.root)}>
      <span {...stylex.props(styles.bars)} aria-hidden="true">
        {Array.from({ length: of }, (_, i) => (
          <span key={i} {...stylex.props(styles.bar, i < at && styles.barReached)} />
        ))}
      </span>
      <span {...stylex.props(styles.label)}>{t("onboarding.progress", { step: at, total: of })}</span>
    </div>
  );
}

const styles = stylex.create({
  root: { display: "flex", alignItems: "center", gap: 12 },
  bars: { display: "flex", alignItems: "center", gap: 4 },
  bar: {
    width: 22,
    height: 3,
    borderRadius: 2,
    backgroundColor: colors.line,
    transitionProperty: "background-color",
    transitionDuration: motion.panel,
    transitionTimingFunction: layout.ease,
  },
  // One color for how far it is: green would say a result, and three grounds in a row read as three meanings.
  barReached: { backgroundColor: colors.strong },
  label: { fontSize: 12, color: colors.muted, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" },
});
