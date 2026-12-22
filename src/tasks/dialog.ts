// What a conversation's Pi may ask about tasks through the bridge (src/shared/bridge-methods.ts, area `tasks`): an
// assistant reads and keeps its list, a session keeps its own task, and either closes a task only on its person's word.
// Assistants and routines also hang out suggestions: work they noticed, for the person to pick up or not.

import { clientError } from "../client-errors.ts";
import { isMainId } from "../shared/conversation-ids.ts";
import type { ConversationRow } from "../store.ts";
import { type SourceInput, sourceOf } from "./source-key.ts";
import { DONE_BY_SERVER } from "./state.ts";
import type { TaskPriority, TaskResource } from "./store.ts";
import type { SuggestionRow, Suggestions } from "./suggestions.ts";
import { carriesOnInProject, type TaskFieldsInput, type Tasks, type TaskView } from "./tasks.ts";

export interface TaskDialogContext {
  readonly tasks: Tasks;
  readonly suggestions: Suggestions;
  /** The routine a run conversation belongs to (its suggestions are that routine's to take back). */
  readonly routineOf: (row: ConversationRow) => string | undefined;
  /** Whether the turn a conversation is in began with its person's own message. */
  readonly personStartedTurn: (conversationId: string) => boolean;
  /** The person's assistants' conversations, by id or name (`main` for their own Gooko): to move a task to another list. */
  readonly listOf: (row: ConversationRow, assistant: string) => string;
  /** The name a list goes by (the assistant's). */
  readonly listName: (list: string) => string;
  /** The project a session is in, if any: a task worked on there belongs to it too. */
  readonly sessionProject: (sessionId: string) => string | undefined;
}

const MARKED_BY = {
  assistant: "an assistant",
  session: "its session",
  session_person: "its session, in a turn your person's own message started there",
  server: "the server",
} as const;

const PARKED_BY = { person: "your person", assistant: "an assistant", session: "its session" } as const;

/** A task as an assistant reads it: what it would see on the card, in the tools' own words. */
export function taskForModel(task: TaskView, listName?: string, now = Date.now()): Record<string, unknown> {
  const { status } = task;
  const parked = status.attention === "parked" && task.parkedBy && task.parkedAt;
  return {
    id: task.id,
    title: task.title,
    ...(task.summary ? { summary: task.summary } : {}),
    attention: status.attention,
    reason: status.reason,
    ...(status.line ? { line: status.line } : {}),
    ...(status.activity ? { activity: status.activity } : {}),
    ...(parked
      ? {
          parked_by: PARKED_BY[task.parkedBy!],
          parked_days: Math.max(0, Math.floor((now - task.parkedAt!) / 86_400_000)),
          ...(task.parkNote ? { park_note: task.parkNote } : {}),
          ...(task.parkUntil ? { park_until: new Date(task.parkUntil).toISOString() } : {}),
        }
      : {}),
    ...(listName ? { list: listName } : {}),
    whose: task.owner,
    ...(task.projectId ? { project: task.projectId } : {}),
    ...(task.sessionId ? { session: task.sessionId } : {}),
    ...(task.parentId ? { parent: task.parentId } : {}),
    ...(task.markedBy && !task.doneAt ? { marked_by: MARKED_BY[task.markedBy] } : {}),
    ...(task.dueOn ? { due_on: task.dueOn } : {}),
    ...(task.priority !== "medium" ? { priority: task.priority } : {}),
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

/**
 * What a task's card says, for the first message of a session that takes the task up after another one: a record of
 * earlier work, to be checked before it is relied on.
 */
export function taskCardForBrief(task: TaskView): string {
  // What a card says was written by models, some of it out of other people's messages: it stays inside the tag.
  const safe = (text: string) => text.replace(/<\/task-card/gi, "<\\/task-card");
  const lines = [
    "<task-card>",
    "You are carrying on a task that was worked on before. This is what its card says: a record from that work, so check it against its sources before you rely on it.",
    `Title: ${safe(task.title)}`,
    ...(task.projectId ? [`Project: ${safe(task.projectId)}`] : []),
    ...(task.summary ? [`Where it stood: ${safe(task.summary)}`] : []),
    ...(task.parkedAt && task.parkNote ? [`It was set aside: ${safe(task.parkNote)}`] : []),
    ...(task.resources.length ? ["Resources:", ...task.resources.map((r) => safe(`- ${r.kind}: ${r.name}${r.link ? ` ${r.link}` : ""}`))] : []),
    ...(task.pastSessions.length || task.sessionId
      ? [`Earlier sessions: ${[...task.pastSessions, ...(task.sessionId ? [task.sessionId] : [])].join(", ")}`]
      : []),
    "</task-card>",
  ];
  return lines.join("\n");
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
): Record<string, unknown> {
  const text = (key: string) => (typeof input[key] === "string" && (input[key] as string).trim() ? (input[key] as string).trim() : undefined);
  const title = text("title");
  if (!title) throw new Error("title is required");
  const priority = text("priority");
  if (priority && !["high", "medium", "low"].includes(priority)) throw new Error("priority is high, medium or low");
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
    title,
    ...(text("why") ? { why: text("why")! } : {}),
    ...(text("noticed") ? { noticed: text("noticed")! } : {}),
    ...(text("plan") ? { plan: text("plan")! } : {}),
    ...(priority ? { priority: priority as TaskPriority } : {}),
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
  "It is now set aside, off your person's list until its time comes or something needs them. Nobody looks for the answer it waits on by itself: when the work cannot move without it, set up a follow-up (save_schedule kind 'watch') with task set to this task's id, looking where it could come: what it finds comes back on this task as its to-do (have the watch pass wake: true when the answer should resume the task at once).";
const SESSION_WATCH_HINT =
  "It is now set aside, off your person's list until its time comes or something needs them. Nobody looks for the answer it waits on by itself: when the work cannot move without it, say so in your reply, so the assistant that opened you can set up a follow-up.";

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

/** A date as a tool or an app gives it, YYYY-MM-DD: one that exists. */
export const realDay = (text: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const at = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};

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
  const priority = field(input, "priority");
  if (priority != null && !["high", "medium", "low"].includes(priority)) throw new Error("priority is high, medium or low");
  const due = field(input, "due_on");
  if (due != null && !realDay(due)) throw new Error("due_on is a date, YYYY-MM-DD");
  const resources = resourcesOf(input.resources);
  const waitingOn = field(input, "waiting_on");
  const until = input.until === undefined ? undefined : timeOf(input.until);
  if (input.until !== undefined && until === undefined) throw new Error("until is a time: ISO-8601 with its offset");
  const needsText = field(input, "needs_text");
  const doneNote = field(input, "done_note");
  // A title is whatever it says: `none` clears other fields, but is a word like any other here.
  const title = typeof input.title === "string" && input.title.trim() ? input.title.trim() : undefined;
  const summary = field(input, "summary");
  return {
    ...(title ? { title } : {}),
    ...(summary !== undefined ? { summary: summary ?? "" } : {}),
    ...(waitingOn !== undefined ? { waitingOn, ...(waitingOn && until !== undefined ? { until } : {}) } : {}),
    ...(until !== undefined && waitingOn === undefined ? { until } : {}),
    ...(needs !== undefined ? { needsKind: needs as "input" | "review" | null, ...(needsText !== undefined ? { needsText } : {}) } : {}),
    ...(typeof input.ready_to_close === "boolean" ? { proposedDone: input.ready_to_close, ...(doneNote !== undefined ? { doneNote } : {}) } : {}),
    ...(resources ? { resources } : {}),
    ...(due !== undefined ? { dueOn: due } : {}),
    ...(priority != null ? { priority: priority as TaskPriority } : {}),
  };
}

export function handleTaskDialog(ctx: TaskDialogContext, row: ConversationRow, method: string, input: Record<string, unknown>): unknown {
  const { tasks } = ctx;
  const own = (id: string): TaskView => {
    const task = tasks.get(id);
    if (!task || task.userId !== row.userId) throw clientError(`No such task: ${id}`, `没有这个任务：${id}`);
    return task;
  };
  /** A task an assistant may change: one on its own list; a person's Gooko reaches the lists of their other assistants too. */
  const reachable = (id: string): TaskView => {
    const task = own(id);
    if (task.list !== row.id && !isMainId(row.id)) throw clientError(`${id} is on another assistant’s list`, `${id} 在别的助手的列表上`);
    return task;
  };
  const text = (key: string) => (typeof input[key] === "string" && (input[key] as string).trim() ? (input[key] as string).trim() : undefined);

  switch (method) {
    case "list_tasks": {
      // Their Gooko sees every assistant's list unless it asks for its own: people ask it about work another assistant holds.
      const all = isMainId(row.id) ? input.list !== "mine" : false;
      // A routine reads the list of the conversation it runs for (every list when that is their Gooko).
      const list = row.kind === "run" ? row.ownerConversation : row.id;
      const everything = all || (row.kind === "run" && isMainId(list));
      // With a project: only its open tasks a new session there could carry on, for create_session to choose from.
      const project = row.kind === "run" ? undefined : text("project");
      const listed = tasks.list(row.userId, everything ? {} : { list });
      const found = project ? listed.filter((task) => carriesOnInProject(task, project, ctx.sessionProject)) : listed;
      const waiting = input.suggestions === true ? ctx.suggestions.waiting(row.userId, everything ? {} : { list }) : undefined;
      return {
        tasks: found.map((task) => taskForModel(task, everything ? ctx.listName(task.list) : undefined)),
        ...(waiting
          ? { suggestions: waiting.map((s) => suggestionForModel(s, Date.now(), ctx.routineOf(row), everything ? ctx.listName(s.list) : undefined)) }
          : {}),
      };
    }
    case "suggest_task":
      return hangSuggestion(ctx.suggestions, row, ctx.routineOf(row), input, (assistant) => ctx.listOf(row, assistant));
    case "dismiss_suggestion": {
      const suggestion = ctx.suggestions.get(text("id") ?? "");
      const mine = row.kind === "run" ? row.ownerConversation : row.id;
      if (!suggestion || suggestion.userId !== row.userId || (suggestion.list !== mine && !isMainId(mine)))
        throw clientError(`No such suggestion: ${text("id") ?? ""}`, `没有这条建议：${text("id") ?? ""}`);
      if (suggestion.state !== "waiting") return { withdrawn: false, note: `It is no longer waiting (${suggestion.state}).` };
      ctx.suggestions.withdraw(suggestion.id);
      return { withdrawn: true };
    }
    case "save_task": {
      const id = text("id");
      const fields = fieldsOf(input);
      const owner = text("whose");
      if (owner !== undefined && owner !== "assistant" && owner !== "person") throw new Error("whose is assistant or person");
      const moveTo = text("list");
      const list = moveTo ? ctx.listOf(row, moveTo) : undefined;
      if (list && list !== row.id && !isMainId(row.id))
        throw clientError("Only Gooko moves a task to another assistant’s list", "只有 Gooko 能把任务移到别的助手的列表");
      const parent = field(input, "parent");
      if (parent) {
        const above = own(parent);
        // An open task on the same list, and not one that is (through its own parents) part of this one.
        const loops = (from: TaskView | undefined, hops = 0): boolean =>
          Boolean(from && id && hops < 20 && (from.id === id || loops(from.parentId ? tasks.get(from.parentId) : undefined, hops + 1)));
        if (parent === id || above.archivedAt || above.doneAt || above.list !== (list ?? (id ? own(id).list : row.id)) || loops(above))
          throw clientError("A task’s parent is another open task on the same list", "父任务必须是同一个列表上另一个未完成的任务");
      }
      const hint = (task: TaskView) => (fields.waitingOn && task.parkedAt ? { note: WATCH_HINT } : {});
      if (id) {
        reachable(id);
        const task = tasks.update(id, {
          ...fields,
          ...(owner ? { owner: owner as "assistant" | "person" } : {}),
          ...(list ? { list } : {}),
          ...(parent !== undefined ? { parentId: parent } : {}),
        });
        return { task: taskForModel(task), ...hint(task) };
      }
      if (!fields.title) throw new Error("title is required for a new task");
      const target = list ?? row.id;
      const source = sourceOf(sourceInput(input.source));
      // One goal, one task: what is already there is handed back, said plainly, instead of a second row.
      const existing = tasks.existing(row.userId, target, { title: fields.title, ...(source.key ? { sourceKey: source.key } : {}) });
      if (existing)
        return {
          existing: true,
          task: taskForModel(existing),
          note: "This task is already on the list (nothing was added). Update it by its id if something changed.",
        };
      const { title: _title, summary: _summary, resources: _resources, dueOn: _due, priority: _priority, ...marks } = fields;
      const task = tasks.create({
        userId: row.userId,
        list: target,
        title: fields.title,
        ...(fields.summary ? { summary: fields.summary } : {}),
        owner: owner === "person" ? "person" : "assistant",
        ...(parent ? { parentId: parent } : {}),
        ...(fields.dueOn ? { dueOn: fields.dueOn } : {}),
        ...(fields.priority ? { priority: fields.priority } : {}),
        sourceKind: "conversation",
        ...(source.key ? { sourceKey: source.key } : {}),
        ...(source.link ? { sourceLink: source.link } : {}),
        ...(fields.resources ? { resources: fields.resources } : {}),
        ...(Object.keys(marks).length ? { marks } : {}),
      });
      // A suggestion that waited for the same thing is answered by this.
      if (source.key) ctx.suggestions.taskMade(row.userId, source.key, task.id);
      return { task: taskForModel(task), ...hint(task) };
    }
    case "archive_task": {
      const task = reachable(text("id") ?? "");
      return { task: taskForModel(tasks.archive(task.id, input.restore !== true, "assistant")), archived: input.restore !== true };
    }
    case "close_task": {
      const task = row.kind === "session" ? tasks.ofSession(row.id) : reachable(text("id") ?? "");
      if (!task) throw clientError("This session has no task", "这个会话没有任务");
      // Delivered is not finished: a task is its person's to close. Their own message has to be what this turn answers.
      if (!ctx.personStartedTurn(row.id)) {
        throw clientError(
          "A task is closed on its person’s own word, in a turn their message started. Show it as ready to close instead (ready_to_close with a done_note).",
          "任务只在本人这一轮亲口说完成时才能关。请改为标记「可完成」（ready_to_close 加 done_note）",
        );
      }
      return { task: taskForModel(tasks.close(task.id, row.id)), closed: true };
    }
    case "update_own_task": {
      const task = tasks.ofSession(row.id);
      if (!task) throw clientError("This session has no task", "这个会话没有任务");
      const fields = fieldsOf(input);
      // A session keeps its own task's standing; whose it is, where it is filed and what it is called stay its assistant's.
      const { title: _title, dueOn: _due, priority: _priority, needsKind: _needs, needsText: _needsText, ...allowed } = fields;
      const updated = tasks.update(task.id, allowed, ctx.personStartedTurn(row.id) ? "session_person" : "session");
      return { task: taskForModel(updated), ...(allowed.waitingOn && updated.parkedAt ? { note: SESSION_WATCH_HINT } : {}) };
    }
    default:
      throw new Error(`unknown task method ${method}`);
  }
}
