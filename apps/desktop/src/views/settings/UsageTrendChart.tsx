// The last days' token use as bars (settings → Usage): three faint grid lines, a date under every third bar and
// under the last, the exact day and amount on hover or focus.

import * as stylex from "@stylexjs/stylex";
import { Tooltip } from "@/components/ui/Tooltip";
import { colors } from "@/theme/tokens.stylex";

export type UsageDay = { /** Under the bar. */ short: string /** In its tooltip. */; full: string; value: number };

const PLOT = 120;

export function UsageTrendChart({ days, format, label }: { days: UsageDay[]; format: (n: number) => string; label: string }) {
  const max = Math.max(1, ...days.map((d) => d.value));
  const last = days.length - 1;
  return (
    <ul aria-label={label} {...stylex.props(styles.chart)}>
      <li aria-hidden="true" {...stylex.props(styles.grid)}>
        <span {...stylex.props(styles.line)} />
        <span {...stylex.props(styles.line)} />
        <span {...stylex.props(styles.line)} />
      </li>
      {days.map((d, i) => (
        <li key={d.full} {...stylex.props(styles.column)}>
          <Tooltip content={`${d.full} · ${format(d.value)}`} side="top">
            <button type="button" aria-label={`${d.full}: ${format(d.value)}`} {...stylex.props(stylex.defaultMarker(), styles.slot)}>
              <span {...stylex.props(styles.bar)} style={{ height: d.value > 0 ? Math.max(2, Math.round((d.value / max) * PLOT)) : 0 }} />
            </button>
          </Tooltip>
          <span aria-hidden="true" {...stylex.props(styles.tick)}>
            {i % 3 === 0 || i === last ? d.short : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}

const styles = stylex.create({
  chart: { position: "relative", display: "flex", gap: 8, margin: 0, paddingTop: 4, paddingInline: 0, listStyle: "none" },
  grid: {
    position: "absolute",
    top: 4,
    left: 0,
    right: 0,
    height: PLOT + 2,
    display: "flex",
    flexDirection: "column",
    justifyContent: "space-between",
    pointerEvents: "none",
  },
  line: { height: 1, backgroundColor: colors.line },
  column: { position: "relative", display: "grid", flex: 1, minWidth: 0, justifyItems: "center", gap: 8 },
  slot: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "center",
    width: "100%",
    height: PLOT + 1,
    padding: 0,
    borderWidth: 0,
    borderRadius: 4,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    transitionProperty: "background-color",
    transitionDuration: "120ms",
    transitionTimingFunction: "ease",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
  },
  bar: {
    width: "min(26px, 60%)",
    borderRadius: "3px 3px 0 0",
    backgroundColor: colors.button,
    opacity: {
      default: 1,
      [stylex.when.ancestor(":hover")]: 0.78,
      [stylex.when.ancestor(":focus-visible")]: 0.78,
    },
    transitionProperty: "opacity",
    transitionDuration: "120ms",
    transitionTimingFunction: "ease",
  },
  tick: { height: 16, fontSize: 12, lineHeight: "16px", color: colors.muted, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" },
});
