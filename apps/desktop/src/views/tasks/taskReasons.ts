// What a task's row says, from why it is where it is (`reason`, worked out by the server): one table for the sidebar,
// the "For you" page and the task card. No React: tested from Node (test/desktop-tasks.test.ts).
import type { TaskInfo, TaskReason } from "../../../../../src/protocol.ts";
import type { PlainMessageKey, Translate } from "../../i18n.ts";
import { daysParked } from "./taskList.ts";

/** Every reason's own words, said when the server sent no line of its own for it. */
export const REASON_KEY = {
  question: "tasks.reason.question",
  failed: "tasks.reason.failed",
  todo: "tasks.reason.todo",
  ready: "tasks.reason.ready",
  woke: "tasks.reason.woke",
  due: "tasks.reason.due",
  reply: "tasks.reason.reply",
  running: "tasks.reason.running",
  parked: "tasks.reason.parked",
  idle: "tasks.reason.idle",
  no_session: "tasks.reason.noSession",
  mine: "tasks.reason.mine",
  done: "tasks.reason.done",
} as const satisfies Record<TaskReason, PlainMessageKey>;

/** What keeps a running task busy, or what an idle one waits for (`checks`). */
const ACTIVITY_KEY = {
  running: "tasks.state.running",
  queued: "tasks.state.queued",
  preparing: "tasks.state.preparing",
  jobs: "tasks.state.jobs",
  checks: "tasks.state.checks",
} as const satisfies Record<Exclude<NonNullable<TaskInfo["activity"]>, "handing_back">, PlainMessageKey>;

export interface ReasonTextOptions {
  readonly now?: number;
  /** A time ahead, as the interface says it ("18:00", "Dec 18, 09:00"). */
  readonly when: (at: number) => string;
  /** The assistant whose list a task is on (a result handed back goes to it). */
  readonly listName: (list: string) => string;
}

/** The words for where a task stands: its reason's word, or what is busy for one that runs or waits for its checks. */
export function reasonWord(task: TaskInfo, t: Translate, opts: Pick<ReasonTextOptions, "listName">): string {
  if ((task.reason === "running" || task.reason === "idle") && task.activity)
    return task.activity === "handing_back" ? t("tasks.state.handingBack", { name: opts.listName(task.list) }) : t(ACTIVITY_KEY[task.activity]);
  return t(REASON_KEY[task.reason]);
}

/** A set-aside task's line: its note, how long it has been set aside, until when. */
function parkedLine(task: TaskInfo, t: Translate, opts: ReasonTextOptions): string {
  const days = daysParked(task.parkedAt, opts.now);
  return [
    task.parkNote || task.line,
    days > 0 ? t("tasks.parkedDays", { count: days }) : "",
    task.parkUntil ? t("tasks.parkedUntil", { when: opts.when(task.parkUntil) }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The one muted line of a task's row. The server's line says it best (the question, what went wrong, the to-do, the
 * reply); its reason's word stands in when there is none, and leads it where the line alone would not say why
 * ("Can be finished: PR #12 merged", "Time’s up: waiting on the invoice").
 */
export function reasonText(task: TaskInfo, t: Translate, opts: ReasonTextOptions): string {
  const word = reasonWord(task, t, opts);
  switch (task.reason) {
    case "ready":
    case "woke":
      return task.line ? t("tasks.reason.withLine", { word, line: task.line }) : word;
    case "parked":
      return parkedLine(task, t, opts) || word;
    case "running":
      return word;
    case "idle":
      return task.activity ? word : task.line || task.summary || word;
    case "mine":
      return task.line || task.summary || word;
    case "done":
      return task.auto ? t("tasks.autoDone") : task.doneNote || word;
    default:
      return task.line || word;
  }
}

/**
 * The task card's line: where it stands, then its row's line, unless that already leads with the same words ("Time’s
 * up: …", "Set aside 3 days ago") or is the summary the card shows whole under it.
 */
export function cardText(task: TaskInfo, t: Translate, opts: ReasonTextOptions): string {
  const word = reasonWord(task, t, opts);
  const line = reasonText(task, t, opts);
  return line.startsWith(word) ? line : [word, line === task.summary ? "" : line].filter(Boolean).join(" · ");
}
