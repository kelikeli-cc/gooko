// The words around routines: how a schedule reads, when a run is ("Tomorrow 09:45", "in 19 hr") and how it went.
import { useCallback, useMemo } from "react";
import type { ScheduleInfo } from "../../client.ts";
import { useClock } from "../../clock.ts";
import { useRegionLocale, useT } from "../../i18n.ts";
import { type CadenceLabels, describeCadence } from "../../routineCadence.ts";
import type { RunOutcome } from "./schedule.ts";

const DAY = 86_400_000;

export function useRoutineText() {
  const t = useT();
  const locale = useRegionLocale();
  const system = useClock();
  const cadenceLabels = useMemo<CadenceLabels>(
    () => ({
      daily: (time) => t("routines.cadenceDaily", { time }),
      weekdays: (time) => t("routines.cadenceWeekdays", { time }),
      weekly: (days, time) => t("routines.cadenceWeekly", { days, time }),
      monthly: (day, time) => t("routines.cadenceMonthly", { day, time }),
      once: (time) => t("routines.onceAt", { time }),
      watch: (until) => t("routines.watchUntilAt", { until }),
      manual: t("routines.cadenceManual"),
      list: (items) => items.join(t("routines.listSep")),
      every: (minutes) => (minutes % 60 ? t("routines.everyMinutes", { count: minutes }) : t("routines.everyHours", { count: minutes / 60 })),
      between: (from, to, every) => t("routines.everyBetween", { from, to, every }),
    }),
    [t],
  );
  const cadence = useCallback((schedule: ScheduleInfo) => describeCadence(schedule, cadenceLabels, locale, system), [cadenceLabels, locale, system]);

  const time = useMemo(() => {
    const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" });
    const monthDay = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
    const short = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
    // "2小时后" as the rest of the interface writes it: "2 小时后".
    const relative = (value: number, unit: Intl.RelativeTimeFormatUnit) => short.format(value, unit).replace(/(\d)(?=\p{Script=Han})/u, "$1 ");
    const dayStart = (at: number) => new Date(at).setHours(0, 0, 0, 0);
    const dayWord = (at: number, now: number) => {
      const days = Math.round((dayStart(at) - dayStart(now)) / DAY);
      return days === 0 ? t("routines.today") : days === 1 ? t("routines.tomorrow") : days === -1 ? t("routines.yesterday") : undefined;
    };
    return {
      clock: system.time,
      /** "Today", "Yesterday", "Dec 14". */
      day: (at: number) => dayWord(at, Date.now()) ?? monthDay.format(at),
      /** "Today 09:45", "Tomorrow 09:45", "Sat 09:45", "Dec 28 10:00". */
      when: (at: number, now: number) => {
        const days = Math.round((dayStart(at) - dayStart(now)) / DAY);
        const day = dayWord(at, now) ?? (Math.abs(days) < 7 ? weekday : monthDay).format(at);
        return `${day} ${system.time(at)}`;
      },
      /** "in 4 hr", "tomorrow", "3 days ago"; under a minute either way reads as a word. */
      rel: (at: number, now: number) => {
        const minutes = Math.round((at - now) / 60_000);
        if (Math.abs(minutes) < 1) return at > now ? t("routines.inAMoment") : t("routines.justNow");
        if (Math.abs(minutes) < 60) return relative(minutes, "minute");
        const hours = Math.round(minutes / 60);
        const days = Math.round((dayStart(at) - dayStart(now)) / DAY);
        // "Tomorrow" says more than "in 25 hr"; in the evening the hours to the next morning are still the shorter way.
        return days === 0 || Math.abs(hours) < 12 ? relative(hours, "hour") : relative(days, "day");
      },
    };
  }, [locale, system, t]);
  const outcome = useCallback(
    (value: RunOutcome) =>
      t(
        value === "done"
          ? "routines.statusOk"
          : value === "needs"
            ? "routines.statusNotified"
            : value === "blocked"
              ? "routines.statusBlocked"
              : value === "failed"
                ? "routines.statusError"
                : value === "skipped"
                  ? "routines.statusSkipped"
                  : "routines.statusRunning",
      ),
    [t],
  );
  return { t, locale, system, cadence, outcome, ...time };
}
