// The sidebar is a map: tasks by project, each in a place of its own
// whose mark changes with where it stands. Where a task stands (`attention`) is the server's; this only orders and
// counts. No React: tested from Node (test/desktop-tasks.test.ts).
import type { TaskAttention, TaskInfo } from "../../../../../src/protocol.ts";

/** The zones of an open task that is not set aside, most urgent first: the order inside a folder. */
const ZONE_RANK: Partial<Record<TaskAttention, number>> = { blocked: 0, yours: 1, news: 2, running: 3, quiet: 4 };

/** The mark before a task's title: red dot, hollow circle, small dot, spinner, or none. */
export type TaskMarkKind = "blocked" | "yours" | "running" | "news" | "none" | "done";

export const markOf = (task: Pick<TaskInfo, "attention">): TaskMarkKind =>
  task.attention === "blocked" || task.attention === "yours" || task.attention === "running" || task.attention === "news" || task.attention === "done"
    ? task.attention
    : "none";

export const isOpen = (task: Pick<TaskInfo, "attention">): boolean => task.attention !== "done";

/** Inside one zone: what is marked high first, then the latest to move. */
export const byPriorityThenNewest = (a: TaskInfo, b: TaskInfo): number =>
  Number(b.priority === "high") - Number(a.priority === "high") || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);

/** By zone (blocked, yours, news, running, quiet), then as `byPriorityThenNewest`. */
export const byZone = (a: TaskInfo, b: TaskInfo): number => (ZONE_RANK[a.attention] ?? 9) - (ZONE_RANK[b.attention] ?? 9) || byPriorityThenNewest(a, b);

export interface TaskFolder {
  /** A project's id, or `NO_PROJECT_FOLDER` for the tasks that are in none. */
  readonly id: string;
  readonly kind: "project" | "none";
  /** Its open tasks that are not set aside, by zone. */
  readonly tasks: readonly TaskInfo[];
  /** Its tasks set aside, collected in one row at the end of the folder. */
  readonly parked: readonly TaskInfo[];
}

/** The folder of tasks in no project; not a valid project id (those are directory names). */
export const NO_PROJECT_FOLDER = ":none";

/**
 * Open tasks by project: every project in the given order (an empty one is still where a session is started), then
 * one folder for the tasks in no project (or in one that is gone), whichever assistant's list they are on.
 */
export function tasksByProject(tasks: readonly TaskInfo[], projects: readonly string[]): TaskFolder[] {
  const open = tasks.filter(isOpen);
  const known = new Set(projects);
  const folder = (id: string, kind: TaskFolder["kind"], rows: readonly TaskInfo[]): TaskFolder => ({
    id,
    kind,
    tasks: rows.filter((task) => task.attention !== "parked").sort(byZone),
    parked: rows.filter((task) => task.attention === "parked").sort(byPriorityThenNewest),
  });
  const loose = open.filter((task) => !task.project || !known.has(task.project));
  return [
    ...projects.map((id) =>
      folder(
        id,
        "project",
        open.filter((task) => task.project === id),
      ),
    ),
    ...(loose.length > 0 ? [folder(NO_PROJECT_FOLDER, "none", loose)] : []),
  ];
}

/** The mark a folded folder shows: the most urgent of the tasks in it that are not set aside. */
export const folderMark = (tasks: readonly TaskInfo[]): TaskMarkKind => {
  const first = [...tasks].filter((task) => task.attention !== "parked" && isOpen(task)).sort(byZone)[0];
  return first ? markOf(first) : "none";
};

/** The two counts on the "For you" row: what is stuck on the person (red), and what is their turn or new (grey). */
export function waitingCounts(tasks: readonly TaskInfo[]): { readonly blocked: number; readonly others: number } {
  let blocked = 0;
  let others = 0;
  for (const task of tasks) {
    if (task.attention === "blocked") blocked += 1;
    else if (task.attention === "yours" || task.attention === "news") others += 1;
  }
  return { blocked, others };
}
