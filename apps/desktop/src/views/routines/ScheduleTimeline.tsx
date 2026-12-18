// The routines' last six hours and next twelve: a mark per run (filled for ran, hollow for coming), a curve of how
// busy the past was, a dot at now, and a line saying what runs next. Each mark opens its routine.
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";
import { Tooltip } from "@/components/ui/Tooltip";
import { colors } from "@/theme/tokens.stylex";
import { markOf, markTone, type ScheduleItem } from "./schedule.ts";
import { useRoutineText } from "./useRoutineText.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const BEHIND = 6 * HOUR;
const AHEAD = 12 * HOUR;
const SPREAD = 12 * MIN;
const BASE = 104;
const MARK_TOP = 28;
const CURVE = 70;
const SAMPLES = 180;

export function ScheduleTimeline({ schedules, now, onOpen }: { schedules: ScheduleItem[]; now: number; onOpen: (id: string) => void }) {
  const { t, clock, when, rel } = useRoutineText();
  const headId = useId();
  const fadeId = useId();
  const start = now - BEHIND;
  const end = now + AHEAD;
  const x = (at: number) => ((at - start) / (end - start)) * 100;

  const marks = schedules.flatMap((item) =>
    item.runs.filter((at) => at >= start && at <= end).map((at) => ({ item, at, ran: at <= now, key: `${item.id}-${at}` })),
  );
  const ran = marks.filter((m) => m.ran).map((m) => m.at);
  // How busy the past was: a soft bump per run, piling up where runs crowd, flattening toward the top.
  const height = (at: number) => {
    const busy = ran.reduce((sum, r) => sum + Math.exp(-(((at - r) / SPREAD) ** 2) / 2), 0);
    return CURVE * (1 - Math.exp(-busy * 1.15));
  };
  const points = Array.from({ length: SAMPLES + 1 }, (_, i) => {
    const at = start + (BEHIND * i) / SAMPLES;
    return `${(x(at) * 10).toFixed(1)},${(BASE - height(at)).toFixed(1)}`;
  });
  const line = `M${points.join("L")}`;
  const area = `${line}L${(x(now) * 10).toFixed(1)},${BASE}L0,${BASE}Z`;

  const ticks: number[] = [];
  const hour = new Date(start);
  hour.setMinutes(0, 0, 0);
  for (; hour.getTime() <= end; hour.setHours(hour.getHours() + 1)) {
    if (hour.getTime() > start && hour.getHours() % 3 === 0) ticks.push(hour.getTime());
  }

  const running = schedules.filter((item) => item.running);
  const next = marks.filter((m) => !m.ran && !m.item.paused).sort((a, b) => a.at - b.at)[0];

  return (
    <section aria-labelledby={headId} {...stylex.props(styles.card)}>
      <div {...stylex.props(styles.head)}>
        <span id={headId}>{t("routines.aroundNow")}</span>
        <span {...stylex.props(styles.count)}>{t("routines.runsInWindow", { count: marks.length })}</span>
      </div>
      <div {...stylex.props(styles.chart)}>
        <svg aria-hidden="true" viewBox={`0 0 1000 ${BASE + 1}`} preserveAspectRatio="none" {...stylex.props(styles.svg)}>
          <defs>
            <linearGradient id={fadeId} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopOpacity="0.12" {...stylex.props(styles.stop)} />
              <stop offset="1" stopOpacity="0" {...stylex.props(styles.stop)} />
            </linearGradient>
          </defs>
          {[33.5, 57, 80.5].map((y) => (
            <line key={y} x1="0" x2="1000" y1={y} y2={y} {...stylex.props(styles.grid)} />
          ))}
          <line x1="0" x2="1000" y1={BASE} y2={BASE} {...stylex.props(styles.base)} />
          <path d={area} fill={`url(#${fadeId})`} />
          <path d={line} {...stylex.props(styles.curve)} />
        </svg>
        {marks.map(({ item, at, ran: done, key }) => (
          <Tooltip key={key} content={`${item.name} · ${when(at, now)}`}>
            <button
              type="button"
              aria-label={`${item.name} · ${clock(at)}`}
              onClick={() => onOpen(item.id)}
              style={{ left: `${x(at)}%` }}
              {...stylex.props(stylex.defaultMarker(), styles.mark)}
            >
              <span {...stylex.props(styles.stem, done ? [styles.stemRan, markTone[markOf(item)]] : styles.stemNext)} />
              <span {...stylex.props(styles.tip, done ? [styles.tipRan, markTone[markOf(item)]] : styles.tipNext)} />
            </button>
          </Tooltip>
        ))}
        <span aria-hidden="true" style={{ left: `${x(now)}%`, top: BASE - height(now) }} {...stylex.props(styles.now)}>
          <span {...stylex.props(styles.glow)} />
        </span>
        {ticks.map((at) => (
          <span key={at} aria-hidden="true" style={{ left: `${x(at)}%` }} {...stylex.props(styles.tick)}>
            {clock(at)}
          </span>
        ))}
      </div>
      <p {...stylex.props(styles.say)}>
        {running.length > 0 ? (
          <>
            <b {...stylex.props(styles.sayLabel)}>{t("routines.runningNow")}</b>
            <span dir="auto">{running.map((item) => item.name).join(t("routines.dayListSep"))}</span>
          </>
        ) : next ? (
          <>
            <b {...stylex.props(styles.sayLabel)}>{t("routines.nextLabel")}</b>
            <span dir="auto">{next.item.name}</span>
            <span {...stylex.props(styles.sayTime)}>
              · {clock(next.at)} ({rel(next.at, now)})
            </span>
          </>
        ) : (
          <span {...stylex.props(styles.sayTime)}>{t("routines.nothingNext")}</span>
        )}
      </p>
    </section>
  );
}

const glow = stylex.keyframes({
  "0%, 100%": { transform: "scale(0.7)", opacity: 0.25 },
  "50%": { transform: "scale(1.25)", opacity: 0.08 },
});

const styles = stylex.create({
  card: {
    display: "grid",
    gap: 12,
    paddingBlock: 16,
    paddingInline: 16,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.line,
    borderRadius: 12,
    backgroundColor: colors.card,
  },
  head: { display: "flex", justifyContent: "space-between", gap: 12, color: colors.muted, fontSize: 13, lineHeight: "18px" },
  count: { fontVariantNumeric: "tabular-nums" },
  chart: { position: "relative", height: BASE + 22, marginTop: 4 },
  svg: { position: "absolute", top: 0, left: 0, width: "100%", height: BASE + 1, overflow: "visible" },
  stop: { stopColor: colors.ink },
  grid: { stroke: colors.line, strokeWidth: 1, vectorEffect: "non-scaling-stroke", opacity: 0.6 },
  base: { stroke: colors.line, strokeWidth: 1, vectorEffect: "non-scaling-stroke" },
  curve: { fill: "none", stroke: colors.ink, strokeWidth: 1.5, strokeLinejoin: "round", vectorEffect: "non-scaling-stroke" },
  mark: {
    position: "absolute",
    top: MARK_TOP - 6,
    width: 14,
    height: BASE - MARK_TOP + 6,
    padding: 0,
    borderWidth: 0,
    borderRadius: 4,
    backgroundColor: "transparent",
    transform: "translateX(-50%)",
    outlineOffset: 0,
  },
  stem: { position: "absolute", top: 6, bottom: 0, left: 6 },
  stemRan: { width: 1, opacity: 0.45 },
  stemNext: { width: 0, borderLeftWidth: 1, borderLeftStyle: "dashed", borderLeftColor: colors.lineStrong },
  tip: {
    position: "absolute",
    top: 3,
    left: 4,
    width: 6,
    height: 6,
    transitionProperty: "transform",
    transitionDuration: "120ms",
    transform: { default: null, [stylex.when.ancestor(":hover")]: "scale(1.4)" },
  },
  tipRan: { borderRadius: 1 },
  tipNext: { borderWidth: 1.5, borderStyle: "solid", borderColor: colors.faint, borderRadius: "50%", backgroundColor: colors.card },
  now: {
    position: "absolute",
    width: 7,
    height: 7,
    marginTop: -3.5,
    marginLeft: -3.5,
    borderRadius: "50%",
    backgroundColor: colors.ink,
    pointerEvents: "none",
  },
  glow: {
    position: "absolute",
    inset: -7,
    borderRadius: "50%",
    backgroundColor: colors.ink,
    animationName: glow,
    animationDuration: "2.4s",
    animationIterationCount: "infinite",
    animationTimingFunction: "ease-in-out",
  },
  tick: {
    position: "absolute",
    top: BASE + 6,
    color: colors.muted,
    fontSize: 11,
    lineHeight: "14px",
    fontVariantNumeric: "tabular-nums",
    transform: "translateX(-50%)",
    pointerEvents: "none",
  },
  say: { display: "flex", alignItems: "baseline", gap: 6, minWidth: 0, margin: 0, color: colors.text, fontSize: 13, lineHeight: "18px" },
  sayLabel: { flex: "none", color: colors.ink, fontWeight: 500 },
  sayTime: { color: colors.muted, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" },
});
