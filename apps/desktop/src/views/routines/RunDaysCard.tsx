// How the routines did over the last days: a bar a day, as high as the runs it had, the part that failed or was blocked
// in the waiting color. Which ones they were is in the tooltip; a press opens the last of them.
import * as stylex from "@stylexjs/stylex";
import { Card } from "@/components/ui/Card";
import { Tooltip } from "@/components/ui/Tooltip";
import { colors, fontSize, lineHeight, motion } from "@/theme/tokens.stylex";
import { DAYS, type RunDay } from "./runDays.ts";
import { useRoutineText } from "./useRoutineText.ts";

const PLOT = 48;

export function RunDaysCard({ days, nameOf, onOpen }: { days: readonly RunDay[]; nameOf: (schedule: string) => string; onOpen: (schedule: string) => void }) {
  const { t, day } = useRoutineText();
  const runs = days.reduce((sum, d) => sum + d.runs, 0);
  const amiss = days.reduce((sum, d) => sum + d.amiss.length, 0);
  const most = Math.max(1, ...days.map((d) => d.runs));
  const height = (count: number) => (count ? Math.max(3, Math.round((count / most) * PLOT)) : 0);
  return (
    <Card as="section" xstyle={styles.card} aria-label={t("routines.lastDays", { count: DAYS })}>
      <div {...stylex.props(styles.head)}>
        <h2 {...stylex.props(styles.title)}>{t("routines.lastDays", { count: DAYS })}</h2>
        <span>
          {t("routines.runCount", { count: runs })}
          {amiss > 0 && <span {...stylex.props(styles.amissWords)}> · {t("routines.unfinished", { count: amiss })}</span>}
        </span>
      </div>
      <ul {...stylex.props(styles.days)}>
        {days.map((d, i) => {
          const names = [...new Set(d.amiss.map((run) => nameOf(run.schedule)))];
          const last = d.amiss.at(-1);
          const words = `${day(d.start)} · ${t("routines.runCount", { count: d.runs })}`;
          const wrong = d.amiss.length > 0 ? `${t("routines.unfinished", { count: d.amiss.length })} · ${names.join(t("routines.listSep"))}` : "";
          return (
            <li key={d.start} {...stylex.props(styles.day)}>
              <Tooltip
                content={
                  <span>
                    <span {...stylex.props(styles.line)}>{words}</span>
                    {wrong && <span {...stylex.props(styles.line)}>{wrong}</span>}
                  </span>
                }
              >
                <button
                  type="button"
                  aria-label={[words, wrong].filter(Boolean).join(" · ")}
                  aria-disabled={!last || undefined}
                  onClick={last && (() => onOpen(last.schedule))}
                  {...stylex.props(styles.slot)}
                >
                  <span {...stylex.props(styles.bar, d.runs === 0 && styles.none)} style={{ height: height(d.runs) || 2 }}>
                    {d.amiss.length > 0 && <span {...stylex.props(styles.amiss)} style={{ height: height(d.amiss.length) }} />}
                  </span>
                </button>
              </Tooltip>
              <span aria-hidden="true" {...stylex.props(styles.tick, i === days.length - 1 && styles.tickLast)}>
                {i === 0 || i === days.length - 1 ? day(d.start) : ""}
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

const styles = stylex.create({
  // Its words start where the names of the list below do.
  card: { padding: 12 },
  head: {
    display: "flex",
    justifyContent: "space-between",
    gap: 12,
    color: colors.muted,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontVariantNumeric: "tabular-nums",
  },
  title: { margin: 0, color: colors.ink, fontSize: "inherit", fontWeight: 500, lineHeight: "inherit" },
  amissWords: { color: colors.warn },
  days: { display: "flex", gap: 4, margin: 0, marginTop: 12, padding: 0, listStyle: "none" },
  day: { position: "relative", flex: 1, minWidth: 0, paddingBottom: 20 },
  slot: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "center",
    width: "100%",
    height: PLOT,
    padding: 0,
    borderWidth: 0,
    borderRadius: 4,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
  },
  bar: { display: "flex", overflow: "hidden", width: "100%", borderRadius: 3, backgroundColor: colors.faint },
  none: { backgroundColor: colors.line },
  amiss: { width: "100%", backgroundColor: colors.dotWait },
  line: { display: "block" },
  tick: {
    position: "absolute",
    bottom: 0,
    insetInlineStart: 0,
    color: colors.muted,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  },
  tickLast: { insetInlineStart: "auto", insetInlineEnd: 0 },
});
