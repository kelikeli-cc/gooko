// The last days' use as bars (settings → Usage), today's in ink. A day's tokens and cost are both in its tooltip.

import * as stylex from "@stylexjs/stylex";
import { Tooltip } from "@/components/ui/Tooltip";
import { colors, fontSize, layout, lineHeight, motion } from "@/theme/tokens.stylex";
import type { UsageAmount, UsageDay } from "../../../../../src/shared/rpc-results.ts";
import { useT } from "../../i18n.ts";
import { costAmount, shortDate, tokenAmount } from "../../time.ts";

const PLOT = 120;

export function UsageTrendChart({ days, metric, label }: { days: readonly UsageDay[]; metric: keyof UsageAmount; label: string }) {
  const t = useT();
  const max = Math.max(...days.map((d) => d[metric]));
  const last = days.length - 1;
  return (
    <ul aria-label={label} {...stylex.props(styles.chart)}>
      {days.map((d, i) => {
        const date = shortDate(new Date(`${d.day}T00:00`).getTime());
        const high = max > 0 && d[metric] > 0 ? Math.max(3, Math.round((d[metric] / max) * PLOT)) : 2;
        const facts = [
          [t("settings.usageMetricTokens"), tokenAmount(d.tokens)],
          [t("settings.usageMetricCost"), costAmount(d.cost)],
        ] as const;
        return (
          <li key={d.day} {...stylex.props(styles.column)}>
            <Tooltip
              side="top"
              content={
                <span {...stylex.props(styles.tip)}>
                  <span {...stylex.props(styles.tipDate)}>{date}</span>
                  {facts.map(([name, value]) => (
                    <span key={name} {...stylex.props(styles.tipLine)}>
                      <span>{name}</span>
                      <span>{value}</span>
                    </span>
                  ))}
                </span>
              }
            >
              <div role="img" aria-label={`${date}: ${facts.map((fact) => fact.join(" ")).join(", ")}`} {...stylex.props(stylex.defaultMarker(), styles.slot)}>
                <span {...stylex.props(styles.bar, i === last && styles.today)} style={{ transform: `translateY(${PLOT - high}px)` }} />
              </div>
            </Tooltip>
            <span aria-hidden="true" {...stylex.props(styles.tick)}>
              {i === last ? t("settings.usageTodayTag") : date}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const styles = stylex.create({
  chart: { display: "flex", gap: 8, margin: 0, padding: 0, listStyle: "none" },
  column: { display: "grid", flex: 1, minWidth: 0, justifyItems: "center", gap: 8 },
  // Every bar is as tall as the plot and stands sunk in it by what it lacks: moving it lays nothing out again.
  slot: { overflow: "hidden", width: "100%", height: PLOT },
  bar: {
    display: "block",
    width: "min(40px, 70%)",
    marginInline: "auto",
    height: "100%",
    borderRadius: "4px 4px 0 0",
    backgroundColor: { default: colors.faint, [stylex.when.ancestor(":hover")]: colors.muted },
    transitionProperty: "transform, background-color",
    transitionDuration: `${motion.panel}, ${motion.fast}`,
    transitionTimingFunction: `${layout.ease}, ease`,
  },
  today: { backgroundColor: { default: colors.ink, [stylex.when.ancestor(":hover")]: colors.ink } },
  tick: { color: colors.muted, fontSize: fontSize.small, lineHeight: lineHeight.small, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" },
  tip: { display: "grid", gap: 2, minWidth: 112, fontVariantNumeric: "tabular-nums" },
  tipDate: { fontWeight: 500 },
  tipLine: { display: "flex", justifyContent: "space-between", gap: 16 },
});
