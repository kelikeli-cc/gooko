// The "For you" page is a list: across projects, only what waits on
// the person, then what is set aside, then what is done; and the times "Later" offers. The tasks come in their order
// (the server's, src/shared/task-view.ts): picked here, never sorted. No React: tested from Node
// (test/desktop-tasks.test.ts).
import type { TaskInfo } from "../../../../../src/protocol.ts";
import { waitsOnPerson } from "../../../../../src/shared/task-view.ts";
import { dayOf } from "../../days.ts";
import { momentOf } from "../../routineCadence.ts";
import { daysToWeekStart } from "./taskGroups.ts";

/** The page's filters. */
export const TASK_FILTERS = ["waiting", "parked", "done"] as const;
export type TaskFilter = (typeof TASK_FILTERS)[number];

/** The sections of the "For you" filter, top to bottom. */
export type WaitingZone = "waiting" | "news";

/**
 * Whether "Later" is offered: on an open task that is neither stopped on the person (a park would end at once, and the
 * server refuses it) nor set aside already ("Look now" is offered there instead).
 */
export const canPark = (task: Pick<TaskInfo, "attention">): boolean => task.attention !== "blocked" && task.attention !== "parked" && task.attention !== "done";

/** Suggestions shown before "N more suggestions". */
export const SUGGESTIONS_SHOWN = 3;

/** The sections that have tasks: what waits on the person (what is stopped on them first), then new replies. */
export function waitingSections(tasks: readonly TaskInfo[]): { readonly zone: WaitingZone; readonly tasks: readonly TaskInfo[] }[] {
  const sections = [
    { zone: "waiting" as const, tasks: tasks.filter(waitsOnPerson) },
    { zone: "news" as const, tasks: tasks.filter((task) => task.attention === "news") },
  ];
  return sections.filter((section) => section.tasks.length > 0);
}

/** What runs now, for the one line at the top of the "For you" filter. */
export const runningTasks = (tasks: readonly TaskInfo[]): TaskInfo[] => tasks.filter((task) => task.attention === "running");

/** What is set aside, the latest set aside first. */
export const parkedTasks = (tasks: readonly TaskInfo[]): TaskInfo[] => tasks.filter((task) => task.attention === "parked");

/** The stretches of time finished tasks are shown by, the latest first. */
export const DONE_SPANS = ["today", "yesterday", "week", "month", "earlier"] as const;
export type DoneSpan = (typeof DONE_SPANS)[number];

/**
 * What is done, by when: the live list's (the last days'), then the pages asked for so far, less what the live list
 * has, done or opened again since. Both come latest first. `week` and `month` are the last 7 and 30 days, today among them.
 */
export function doneGroups(
  pages: readonly TaskInfo[],
  live: readonly TaskInfo[],
  now = new Date(),
): { readonly span: DoneSpan; readonly tasks: readonly TaskInfo[] }[] {
  const known = new Set(live.map((task) => task.id));
  const all = [...live.filter((task) => task.attention === "done"), ...pages.filter((task) => !known.has(task.id))];
  const midnight = (daysAgo: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
  const from = { today: midnight(0), yesterday: midnight(1), week: midnight(6), month: midnight(29), earlier: 0 } satisfies Record<DoneSpan, number>;
  const spanOf = (task: TaskInfo) => DONE_SPANS.find((span) => (task.doneAt ?? task.updatedAt) >= from[span]) ?? "earlier";
  return DONE_SPANS.map((span) => ({ span, tasks: all.filter((task) => spanOf(task) === span) })).filter((group) => group.tasks.length > 0);
}

/** Hour of the day from which "later today" is not offered: by then it would be the same as tomorrow morning. */
const EVENING = 17;

/**
 * The times "Later" offers, as epoch ms: later today at 18:00 (none from 17:00 on, when "tomorrow morning" is the
 * next sensible time), tomorrow at 9:00, and 9:00 on the day next week starts (`weekStart`, Sunday 0: Monday unless
 * the region's weekend says otherwise; a week ahead on that day itself).
 */
export function parkTimes(now = new Date(), weekStart = 1): { readonly later?: number; readonly tomorrow: number; readonly nextWeek: number } {
  const at = (days: number, hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).getTime();
  return {
    ...(now.getHours() < EVENING ? { later: at(0, 18) } : {}),
    tomorrow: at(1, 9),
    nextWeek: at(daysToWeekStart(now, weekStart), 9),
  };
}

/** A day and time picked by hand ("2026-12-24T09:30"), as epoch ms; none when empty or not ahead of `now`. */
export function pickedTime(value: string, now = Date.now()): number | undefined {
  const at = momentOf(value);
  return at !== undefined && at > now ? at : undefined;
}

/** The time a picked day starts with: 9:00, but today the next full hour, as 9:00 may be over (the last minute at night). */
export function timeForDay(day: string, now = new Date()): string {
  if (day !== dayOf(now.getTime())) return "09:00";
  return now.getHours() === 23 ? "23:59" : `${String(now.getHours() + 1).padStart(2, "0")}:00`;
}
