// What a conversation's Pi may ask about tasks through the bridge (src/shared/bridge-methods.ts, area `tasks`): an
// assistant reads and keeps its list, a session keeps its own task, and either closes a task only on its person's word.
// Assistants and routines also hang out suggestions: work they noticed, or that their person asked to note for later.

import { clientError } from "../client-errors.ts";
import { isMainId } from "../shared/conversation-ids.ts";
import type { ConversationRow } from "../store.ts";
import { checkSetAside } from "./requests.ts";
import { type SourceInput, sourceOf } from "./source-key.ts";
import { DONE_BY_SERVER } from "./state.ts";
import type { TaskResource } from "./store.ts";
import type { SuggestionRow, Suggestions } from "./suggestions.ts";
import type { TaskFieldsInput, Tasks, TaskView } from "./tasks.ts";

export interface TaskDialogContext {
  readonly tasks: Tasks;
  readonly suggestions: Suggestions;
  /** The routine a run conversation belongs to (its suggestions are that routine's to take back). */
  readonly routineOf: (row: ConversationRow) => string | undefined;
  /** Whether the turn a conversation is in began with its person's own message. */
  readonly personStartedTurn: (conversationId: string) => boolean;
  /** Whether a session is in a turn or being set up. */
  readonly isBusy: (conversationId: string) => boolean;
  /** The person's assistants' conversations, by id or name (`main` for their own Gooko): to move a task to another list. */
  readonly listOf: (row: ConversationRow, assistant: string) => string;
  /** The name a list goes by (the assistant's). */
  readonly listName: (list: string) => string;
  /** Whether a project is this person's (what they note may be about one). */
  readonly ownsProject: (row: ConversationRow, project: string) => boolean;
}

const MARKED_BY = {
  assistant: "an assistant",
  session: "its session",
  session_person: "its session, in a turn your person's own message started there",
  server: "the server",
} as const;

/** A task as an assistant reads it: what it would see on the card, in the tools' own words. */
export function taskForModel(task: TaskView, listName?: string): Record<string, unknown> {
  const { status } = task;
  return {
    id: task.id,
    title: task.title,
    ...(task.summary ? { summary: task.summary } : {}),
    attention: status.attention,
    reason: status.reason,
    ...(status.line ? { line: status.line } : {}),
    ...(status.activity ? { activity: status.activity } : {}),
    ...(task.waitingOn && !task.doneAt ? { waiting_on: task.waitingOn } : {}),
    ...(status.attention === "parked" && task.parkUntil
      ? { ...(task.parkNote ? { park_note: task.parkNote } : {}), park_until: new Date(task.parkUntil).toISOString() }
      : {}),
    ...(listName ? { list: listName } : {}),
    ...(task.projectId ? { project: task.projectId } : {}),
    ...(task.markedBy && !task.doneAt ? { marked_by: MARKED_BY[task.markedBy] } : {}),
    ...(task.resources.length ? { resources: task.resources } : {}),
    ...(task.doneAt
      ? {
          done_at: new Date(task.doneAt).toISOString(),
          ...(task.doneNote ? { done_note: task.doneNote } : {}),
          ...(task.doneBy === DONE_BY_SERVER ? { done_by: "server" } : {}),
        }
      : {}),
  };
}

/** A waiting suggestion as the one that may take it back reads it. */
export function suggestionForModel(suggestion: SuggestionRow, now: number, routineId?: string, listName?: string): Record<string, unknown> {
  return {
    id: suggestion.id,
    title: suggestion.title,
    ...(listName ? { list: listName } : {}),
    ...(suggestion.why ? { why: suggestion.why } : {}),
    ...(suggestion.noticed ? { noticed: suggestion.noticed } : {}),
    ...(suggestion.sourceLink ? { source: suggestion.sourceLink } : suggestion.sourceKey ? { source: suggestion.sourceKey } : {}),
    ...(suggestion.projectId ? { project: suggestion.projectId } : {}),
    ...(suggestion.asked ? { asked_by_person: true } : {}),
    waiting_days: Math.max(0, Math.floor((now - suggestion.createdAt) / 86_400_000)),
    ...(suggestion.routineId ? { from_routine: true } : {}),
    ...(routineId && suggestion.routineId === routineId ? { from_this_routine: true } : {}),
  };
}

/** A time a tool gave: ISO-8601 or epoch milliseconds. */
function timeOf(raw: unknown): number | undefined {
  const at = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Date.parse(raw.trim()) : Number.NaN;
  return Number.isFinite(at) && at > 0 ? at : undefined;
}

function sourceInput(raw: unknown): SourceInput | string | undefined {
  if (typeof raw === "string") return raw;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const { app, id, thread, link } = raw as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" && value.trim() && value.length <= LINK_MAX ? value.trim() : undefined);
  return {
    ...(text(app) ? { app: text(app)! } : {}),
    ...(text(id) ? { id: text(id)! } : {}),
    ...(text(thread) ? { thread: text(thread)! } : {}),
    ...(text(link) ? { link: text(link)! } : {}),
  };
}

/**
 * Hangs out the suggestion a tool call describes (`suggest_task`, or `notify_owner` with one), on the caller's list: a
 * routine's goes on the list of the conversation it runs for. A person's Gooko and its routines may name the assistant
 * whose work it is (`list`), so the session that starts on it is that assistant's. The answer says what became of it, in
 * the caller's words.
 */
export function hangSuggestion(
  suggestions: Suggestions,
  row: ConversationRow,
  routineId: string | undefined,
  input: Record<string, unknown>,
  listOf: (assistant: string) => string,
  /** What its person asked to have noted (`suggest_task` in a conversation): it waits until they start it or drop it. */
  asked?: { readonly project?: string },
): Record<string, unknown> {
  const text = (key: string) => (typeof input[key] === "string" && (input[key] as string).trim() ? (input[key] as string).trim() : undefined);
  const title = text("title");
  if (!title) throw new Error("title is required");
  const source = sourceOf(sourceInput(input.source));
  const sourceUpdatedAt = timeOf(input.source_updated_at);
  const mine = row.kind === "run" ? row.ownerConversation : row.id;
  const named = text("list");
  const list = named ? listOf(named) : mine;
  if (list !== mine && !isMainId(mine)) throw clientError("Only Gooko suggests work for another assistant’s list", "只有 Gooko 能把建议放到别的助手的列表");
  const outcome = suggestions.suggest({
    userId: row.userId,
    list,
    ...(list !== mine ? { movesFrom: mine } : {}),
    ...(asked ? { asked: true, ...(asked.project ? { projectId: asked.project } : {}) } : {}),
    title,
    ...(text("why") ? { why: text("why")! } : {}),
    ...(text("noticed") ? { noticed: text("noticed")! } : {}),
    ...(text("plan") ? { plan: text("plan")! } : {}),
    sourceKind: row.kind === "run" ? "routine" : "conversation",
    ...(source.key ? { sourceKey: source.key } : {}),
    ...(source.app ? { sourceApp: source.app } : {}),
    ...(source.link ? { sourceLink: source.link } : {}),
    ...(sourceUpdatedAt ? { sourceUpdatedAt } : {}),
    ...(routineId ? { routineId } : {}),
  });
  if ("suggestion" in outcome) {
    return {
      suggested: true,
      id: outcome.suggestion.id,
      ...(outcome.updated ? { note: "A suggestion for this source was already waiting; it now says this instead (nothing was added)." } : {}),
    };
  }
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return {
    suggested: false,
    reason:
      outcome.refused === "task"
        ? `This is already a task (${outcome.taskId}); nothing was added.`
        : outcome.refused === "dismissed"
          ? `Your person said no to this not long ago; it can be suggested again after ${day(outcome.until ?? 0)}.`
          : outcome.until
            ? `A suggestion for this went unanswered. It can come back once its source has moved (give source_updated_at), or after ${day(outcome.until)}.`
            : "A suggestion for this went unanswered and its source has not moved since; it comes back only when something new happens there.",
  };
}

const WATCH_HINT =
  "The task now says what it waits on; your person is asked about it when nothing moves for a week. Nobody looks for the answer by itself: when the work cannot move without it, set up a follow-up (save_schedule kind 'watch') with task set to this task's id, looking where it could come: what it finds comes back on this task as its to-do (have the watch pass wake: true when the answer should resume the task at once).";
const SESSION_WATCH_HINT =
  "The task now says what it waits on; your person is asked about it when nothing moves for a week. Nobody looks for the answer by itself: when the work cannot move without it, say so in your reply, so the assistant that opened you can set up a follow-up.";

/** A string field: its trimmed value, `null` for the word none (clears it), undefined when not given. */
function field(input: Record<string, unknown>, key: string): string | null | undefined {
  const value = input[key];
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text) return undefined;
  return /^none$/i.test(text) ? null : text;
}

/** A link longer than this is not kept (a card shows it, an app opens it). */
const LINK_MAX = 2000;

function resourcesOf(raw: unknown): TaskResource[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const { kind, name, link } = item as { kind?: unknown; name?: unknown; link?: unknown };
    if (typeof name !== "string" || !name.trim()) return [];
    return [
      {
        kind: typeof kind === "string" && kind.trim() ? kind.trim().slice(0, 20) : "other",
        name: name.trim().slice(0, 60),
        ...(typeof link === "string" && link.length <= LINK_MAX && /^https?:\/\/\S+$/.test(link.trim()) ? { link: link.trim() } : {}),
      },
    ];
  });
}

/** The marks and fields of a call, as `Tasks.update` takes them. */
function fieldsOf(input: Record<string, unknown>): TaskFieldsInput {
  const needs = field(input, "needs_you");
  if (needs !== undefined && needs !== null && needs !== "input" && needs !== "review") throw new Error("needs_you is input, review or none");
  const resources = resourcesOf(input.resources);
  const waitingOn = field(input, "waiting_on");
  const needsText = field(input, "needs_text");
  const doneNote = field(input, "done_note");
  // A title is whatever it says: `none` clears other fields, but is a word like any other here.
  const title = typeof input.title === "string" && input.title.trim() ? input.title.trim() : undefined;
  const summary = field(input, "summary");
  return {
    ...(title ? { title } : {}),
    ...(summary !== undefined ? { summary: summary ?? "" } : {}),
    ...(waitingOn !== undefined ? { waitingOn } : {}),
    ...(needs !== undefined ? { needsKind: needs as "input" | "review" | null, ...(needsText !== undefined ? { needsText } : {}) } : {}),
    ...(typeof input.ready_to_close === "boolean" ? { proposedDone: input.ready_to_close, ...(doneNote !== undefined ? { doneNote } : {}) } : {}),
    ...(resources ? { resources } : {}),
  };
}

export function handleTaskDialog(ctx: TaskDialogContext, row: ConversationRow, method: string, input: Record<string, unknown>): unknown {
  const { tasks } = ctx;
  const own = (id: string): TaskView => {
    const task = tasks.get(id);
    if (!task || task.userId !== row.userId) throw clientError(`No such task: ${id}`, `没有这个任务：${id}`, "not_found");
    return task;
  };
  /** A task an assistant may change: one on its own list; a person's Gooko reaches the lists of their other assistants too. */
  const reachable = (id: string): TaskView => {
    const task = own(id);
    if (task.list !== row.id && !isMainId(row.id)) throw clientError(`${id} is on another assistant’s list`, `${id} 在别的助手的列表上`);
    return task;
  };
  const text = (key: string) => (typeof input[key] === "string" && (input[key] as string).trim() ? (input[key] as string).trim() : undefined);
  /** When a call sets the task aside for its person (`later_until`): theirs to say, so only in answer to them. */
  const laterUntil = (): number | undefined => {
    if (input.later_until === undefined) return undefined;
    const until = timeOf(input.later_until);
    if (until === undefined) throw new Error("later_until is a time: ISO-8601 with its offset");
    if (!ctx.personStartedTurn(row.id))
      throw clientError(
        "Only your person sets a task aside: later_until goes with a turn their message started. Say what the work waits on with waiting_on instead.",
        "只有本人能把任务放到「稍后」，later_until 只能在本人发话的这一轮用。请改用 waiting_on 说明在等什么",
      );
    return until;
  };
  /**
   * The fields of a call written on a task, and the task set aside when its person asked for that: then `waiting_on` is
   * why it is set aside, and a to-do on the task stays and comes back with it. A refused call changes nothing.
   */
  const write = (task: TaskView, fields: TaskFieldsInput, by?: "session" | "session_person"): TaskView => {
    const until = laterUntil();
    if (until === undefined) return tasks.update(task.id, fields, by);
    checkSetAside(task, until);
    const { waitingOn, ...rest } = fields;
    tasks.update(task.id, waitingOn === null ? fields : rest, by);
    return tasks.park(task.id, until, waitingOn ?? undefined);
  };

  switch (method) {
    case "list_tasks": {
      // Their Gooko sees every assistant's list unless it asks for its own: people ask it about work another assistant holds.
      const all = isMainId(row.id) ? input.list !== "mine" : false;
      // A routine reads the list of the conversation it runs for (every list when that is their Gooko).
      const list = row.kind === "run" ? row.ownerConversation : row.id;
      const everything = all || (row.kind === "run" && isMainId(list));
      // With a project: only its open ones, to see before create_session whether one of them is this work already.
      const project = row.kind === "run" ? undefined : text("project");
      const listed = tasks.list(row.userId, everything ? {} : { list });
      const found = project ? listed.filter((task) => !task.doneAt && task.projectId === project) : listed;
      const waiting = input.suggestions === true ? ctx.suggestions.waiting(row.userId, everything ? {} : { list }) : undefined;
      return {
        tasks: found.map((task) => taskForModel(task, everything ? ctx.listName(task.list) : undefined)),
        ...(waiting
          ? { suggestions: waiting.map((s) => suggestionForModel(s, Date.now(), ctx.routineOf(row), everything ? ctx.listName(s.list) : undefined)) }
          : {}),
      };
    }
    case "suggest_task": {
      const project = text("project");
      if (project && !ctx.ownsProject(row, project)) throw clientError(`Project not found: ${project}`, `找不到这个项目：${project}`, "not_found");
      // A routine's words are never its person's.
      const asked = input.asked_by_person === true && row.kind !== "run" ? { ...(project ? { project } : {}) } : undefined;
      return hangSuggestion(ctx.suggestions, row, ctx.routineOf(row), input, (assistant) => ctx.listOf(row, assistant), asked);
    }
    case "dismiss_suggestion": {
      const suggestion = ctx.suggestions.get(text("id") ?? "");
      const mine = row.kind === "run" ? row.ownerConversation : row.id;
      if (!suggestion || suggestion.userId !== row.userId || (suggestion.list !== mine && !isMainId(mine)))
        throw clientError(`No such suggestion: ${text("id") ?? ""}`, `没有这条建议：${text("id") ?? ""}`, "not_found");
      if (suggestion.state !== "waiting") return { withdrawn: false, note: `It is no longer waiting (${suggestion.state}).` };
      if (suggestion.asked && !ctx.personStartedTurn(row.id))
        return { withdrawn: false, note: "Your person asked to have this noted: it goes when they start it, remove it or tell you to." };
      ctx.suggestions.withdraw(suggestion.id);
      return { withdrawn: true };
    }
    case "update_task": {
      const target = reachable(text("task") ?? "");
      const fields = fieldsOf(input);
      const moveTo = text("list");
      const list = moveTo ? ctx.listOf(row, moveTo) : undefined;
      if (list && list !== row.id && !isMainId(row.id))
        throw clientError("Only Gooko moves a task to another assistant’s list", "只有 Gooko 能把任务移到别的助手的列表");
      const task = write(target, { ...fields, ...(list ? { list } : {}) });
      return { task: taskForModel(task), ...(fields.waitingOn && task.waitingOn && !task.parkedAt ? { note: WATCH_HINT } : {}) };
    }
    case "close_task": {
      const task = row.kind === "session" ? own(row.id) : reachable(text("task") ?? "");
      // Delivered is not finished: a task is its person's to close. Their own message has to be what this turn answers.
      if (!ctx.personStartedTurn(row.id)) {
        throw clientError(
          "A task is closed on its person’s own word, in a turn their message started. Show it as ready to close instead (ready_to_close with a done_note).",
          "任务只在本人这一轮亲口说完成时才能关。请改为标记「可完成」（ready_to_close 加 done_note）",
        );
      }
      if (task.id !== row.id && ctx.isBusy(task.id))
        throw clientError(
          "This task is still working. Stop it first (stop_session), or close it once it is done.",
          "这个任务还在进行，请先停止（stop_session），或等它结束后再关闭",
        );
      return { task: taskForModel(tasks.close(task.id, row.id)), closed: true };
    }
    case "update_own_task": {
      const task = own(row.id);
      const fields = fieldsOf(input);
      // A session keeps its own task's standing; whose it is, where it is filed and what it is called stay its assistant's.
      const { title: _title, needsKind: _needs, needsText: _needsText, ...allowed } = fields;
      const updated = write(task, allowed, ctx.personStartedTurn(row.id) ? "session_person" : "session");
      return { task: taskForModel(updated), ...(allowed.waitingOn && updated.waitingOn && !updated.parkedAt ? { note: SESSION_WATCH_HINT } : {}) };
    }
    default:
      throw new Error(`unknown task method ${method}`);
  }
}
