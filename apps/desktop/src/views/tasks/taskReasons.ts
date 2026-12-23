// The words for where a task stands. The server decides what a row says (`row`, `word`: src/shared/task-view.ts); this
// words its keys and puts the line together, for the sidebar and the "For you" page. No React: tested from Node
// (test/desktop-tasks.test.ts).
import type { TaskInfo, TaskWord } from "../../../../../src/protocol.ts";
import type { PlainMessageKey, Translate } from "../../i18n.ts";

const WORD_KEY = {
  question: "tasks.reason.question",
  failed: "tasks.reason.failed",
  todo: "tasks.reason.todo",
  ready: "tasks.reason.ready",
  woke: "tasks.reason.woke",
  reply: "tasks.reason.reply",
  running: "tasks.reason.running",
  parked: "tasks.reason.parked",
  idle: "tasks.reason.idle",
  done: "tasks.reason.done",
  queued: "tasks.state.queued",
  preparing: "tasks.state.preparing",
  jobs: "tasks.state.jobs",
  checks: "tasks.state.checks",
} as const satisfies Record<Exclude<TaskWord, "handing_back">, PlainMessageKey>;

export interface RowTextOptions {
  /** A time ahead, as the interface says it ("18:00", "Dec 18, 09:00"). */
  readonly when: (at: number) => string;
  /** The assistant whose list a task is on (a result handed back goes to it). */
  readonly listName: (list: string) => string;
}

export const wordText = (task: Pick<TaskInfo, "list">, word: TaskWord, t: Translate, opts: Pick<RowTextOptions, "listName">): string =>
  word === "handing_back" ? t("tasks.state.handingBack", { name: opts.listName(task.list) }) : t(WORD_KEY[word]);

/** The one muted line of a task's row ("Time’s up: waiting on the invoice", "Needs the design · Until 18:00"). */
export function rowText(task: Pick<TaskInfo, "list" | "row">, t: Translate, opts: RowTextOptions): string {
  const { line, until } = task.row;
  const word = task.row.word && wordText(task, task.row.word, t, opts);
  const says = word && line ? t("tasks.reason.withLine", { word, line }) : word || line;
  return [says, until ? t("tasks.parkedUntil", { when: opts.when(until) }) : ""].filter(Boolean).join(" · ");
}
