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
      dayList: (days) => days.join(t("routines.dayListSep")),
    }),
    [t],
  );
  const cadence = useCallback((schedule: ScheduleInfo) => describeCadence(schedule, cadenceLabels, locale, system), [cadenceLabels, locale, system]);

  const time = useMemo(() => {
    const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" });
    const monthDay = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
    const dayStart = (at: number) => new Date(at).setHours(0, 0, 0, 0);
    return {
      clock: system.time,
      /** "Today 09:45", "Tomorrow 09:45", "Sat 09:45", "Dec 28 10:00". */
      when: (at: number, now: number) => {
        const days = Math.round((dayStart(at) - dayStart(now)) / DAY);
        const day =
          days === 0
            ? t("routines.today")
            : days === 1
              ? t("routines.tomorrow")
              : days === -1
                ? t("routines.yesterday")
                : Math.abs(days) < 7
                  ? weekday.format(at)
                  : monthDay.format(at);
        return `${day} ${system.time(at)}`;
      },
      /** "in 19 hr", "3 days ago"; under a minute either way reads as a word. */
      rel: (at: number, now: number) => {
        const minutes = Math.round((at - now) / 60_000);
        if (Math.abs(minutes) < 1) return at > now ? t("routines.inAMoment") : t("routines.justNow");
        if (Math.abs(minutes) < 60) return relative.format(minutes, "minute");
        const hours = Math.round(minutes / 60);
        if (Math.abs(hours) < 48) return relative.format(hours, "hour");
        return relative.format(Math.round(minutes / 1440), "day");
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
