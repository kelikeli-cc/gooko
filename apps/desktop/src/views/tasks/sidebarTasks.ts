// The sidebar is a map: tasks by project, each in a place of its own
// whose mark changes with where it stands. Where a task stands (`attention`) is the server's; this only orders and
// counts. No React: tested from Node (test/desktop-tasks.test.ts).
import type { TaskAttention, TaskInfo } from "../../../../../src/protocol.ts";

/** The zones of an open task that is not set aside, most urgent first: the order inside a folder. */
const ZONE_RANK: Partial<Record<TaskAttention, number>> = { blocked: 0, yours: 1, news: 2, running: 3, quiet: 4 };

/** The mark before a task's title: red dot (waits on the person), small dot (new reply), spinner, or none. */
export type TaskMarkKind = "waiting" | "running" | "news" | "none" | "done";

/** Whether a task waits on its person: stopped on them, or their turn. To them it is one thing; the line says which. */
export const waitsOnPerson = (task: Pick<TaskInfo, "attention">): boolean => task.attention === "blocked" || task.attention === "yours";

export const markOf = (task: Pick<TaskInfo, "attention">): TaskMarkKind =>
  waitsOnPerson(task) ? "waiting" : task.attention === "running" || task.attention === "news" || task.attention === "done" ? task.attention : "none";

export const isOpen = (task: Pick<TaskInfo, "attention">): boolean => task.attention !== "done";

/** Inside one zone: the latest to move first. */
export const byNewest = (a: TaskInfo, b: TaskInfo): number => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);

/** By zone (blocked, yours, news, running, quiet), then the newest. */
export const byZone = (a: TaskInfo, b: TaskInfo): number => (ZONE_RANK[a.attention] ?? 9) - (ZONE_RANK[b.attention] ?? 9) || byNewest(a, b);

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
    parked: rows.filter((task) => task.attention === "parked").sort(byNewest),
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

/** The two counts on the "For you" row: what waits on the person (red), and new replies (grey). */
export function waitingCounts(tasks: readonly TaskInfo[]): { readonly waiting: number; readonly news: number } {
  return { waiting: tasks.filter(waitsOnPerson).length, news: tasks.filter((task) => task.attention === "news").length };
}
