// Tasks: every session is one, with where it stands worked out from the session's facts, a few marks and its park. This is
// everything that writes a task's side of a session; who may call it (the bridge tools, the apps' requests, the hooks
// around a session's turns) is decided by its callers.
//
// The marks that say why work stopped (needs the person, ready to close, and a park its assistant or its session wrote:
// waits on someone, stuck) are the conclusion of the last stop. A new turn of the task's session clears them, and
// whoever stops next says again where it stands; writing one clears the ones it contradicts (D18). A session's to-do
// line is written as one of them when its turn ends (D29). A park its person wrote is theirs: only they, a time, or
// something that needs them ends it.

import type { TaskAttention, TaskReason } from "../protocol.ts";
import type { SessionFacts, TaskStatus } from "./state.ts";
import { attentionOf, DONE_BY_SERVER, parkDue } from "./state.ts";
import type { TaskPatch, TaskResource, TaskRow, TaskStore } from "./store.ts";

/** Finished tasks are still sent with the open ones this long (an assistant reads them to not start one again). */
export const DONE_VISIBLE_MS = 3 * 24 * 3600_000;
const TITLE_MAX = 120;
const SUMMARY_MAX = 600;
const NOTE_MAX = 280;
const RESOURCES_MAX = 5;

const clip = (text: string, max: number) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** A task as it is read: its row and where it stands. */
export interface TaskView extends TaskRow {
  readonly status: TaskStatus;
}

/** Where a task stood, as a change of it is told. */
export interface TaskPlace {
  readonly attention: TaskAttention;
  readonly reason: TaskReason;
}

/** A task whose place changed since it was last looked at. */
export interface TaskTransition {
  readonly task: TaskView;
  readonly from?: TaskPlace;
  /** Its person moved it themselves (set it aside, took it back, finished it): nothing to tell them. */
  readonly byPerson?: boolean;
  /** What moved it told its person already (a follow-up's own note): nothing more to tell them. */
  readonly told?: boolean;
}

/** The marks an assistant or a task's session may write. `null` clears one. */
export interface TaskMarksInput {
  /** Sets the task aside: who or what it waits on, or why it is stuck, one sentence. `null` takes it off. */
  readonly waitingOn?: string | null;
  /** With `waitingOn`: when it comes back by itself (epoch ms). */
  readonly until?: number | null;
  readonly needsKind?: "input" | "review" | null;
  readonly needsText?: string | null;
  readonly proposedDone?: boolean;
  readonly doneNote?: string | null;
}

export interface TaskFieldsInput extends TaskMarksInput {
  readonly title?: string;
  readonly summary?: string;
  readonly resources?: readonly TaskResource[];
  readonly list?: string;
  /** Where it was found (src/tasks/source-key.ts). */
  readonly sourceKey?: string;
  readonly sourceLink?: string;
}

export interface TasksDeps {
  readonly store: TaskStore;
  /** What the server knows about a session now (src/tasks/state.ts); `none` for one that is gone or archived. */
  readonly facts: (sessionId: string) => SessionFacts;
  readonly now?: () => number;
  /** A task was written: whoever keeps the apps and notifications in step looks again. */
  readonly changed?: () => void;
  /** A task was finished: what goes on for it (its commands, its follow-ups, its pull requests) stops. */
  readonly ended?: (id: string) => void;
  /** A finished task was opened again. */
  readonly reopened?: () => void;
}

/** A park off: nobody set it aside, and nothing came back from one. */
const PARK_OFF = { parkedBy: null, parkedAt: null, parkUntil: null, parkNote: null, wokeAt: null } satisfies TaskPatch;

export const titleKey = (title: string) => title.toLowerCase().replace(/\s+/g, " ").trim();

export class Tasks {
  readonly #store: TaskStore;
  readonly #facts: TasksDeps["facts"];
  readonly #now: () => number;
  readonly #changed: () => void;
  readonly #ended: (id: string) => void;
  readonly #reopened: () => void;
  /** Each person's tasks as last looked at (`changes`): id to what a card shows. */
  readonly #seen = new Map<string, Map<string, { place: TaskPlace; shown: string }>>();
  /** What a task's assistant or session set it aside with when its session's turn began, to keep counting the days when the same is written again. */
  readonly #waited = new Map<string, { on: string; since: number }>();
  /** Tasks their person moved since the last look (`changes`): the change is theirs, not news to them. */
  readonly #movedByPerson = new Set<string>();
  /** Tasks moved since the last look by something that told their person itself (`changes`). */
  readonly #told = new Set<string>();

  constructor(deps: TasksDeps) {
    this.#store = deps.store;
    this.#facts = deps.facts;
    this.#now = deps.now ?? Date.now;
    this.#changed = deps.changed ?? (() => undefined);
    this.#ended = deps.ended ?? (() => undefined);
    this.#reopened = deps.reopened ?? (() => undefined);
  }

  view(row: TaskRow): TaskView {
    return { ...row, status: attentionOf(row, row.doneAt ? { phase: "none" } : this.#facts(row.id), this.#now()) };
  }

  get(id: string): TaskView | undefined {
    const row = this.#store.get(id);
    return row ? this.view(row) : undefined;
  }

  /** A person's open tasks and the ones finished in the last days, on one list or on all of theirs. */
  list(userId: string, options: { readonly list?: string } = {}): TaskView[] {
    return this.#store.list(userId, { ...options, doneSince: this.#now() - DONE_VISIBLE_MS }).map((row) => this.view(row));
  }

  /** A person's finished tasks, a page at a time, the last finished first. */
  finished(userId: string, limit: number, after?: string): { readonly tasks: TaskView[]; readonly more: boolean } {
    const last = after ? this.#store.get(after) : undefined;
    const rows = this.#store.finished(userId, limit + 1, last?.doneAt ? { doneAt: last.doneAt, id: last.id } : undefined);
    return { tasks: rows.slice(0, limit).map((row) => this.view(row)), more: rows.length > limit };
  }

  /** Changes a task's own fields and marks. The marks follow `#marks`. */
  update(id: string, input: TaskFieldsInput, by: "assistant" | "session" | "session_person" = "assistant"): TaskView {
    const task = this.#need(id);
    const patch: { -readonly [K in keyof TaskPatch]: TaskPatch[K] } = {};
    if (input.title !== undefined) patch.title = clip(input.title, TITLE_MAX);
    if (input.summary !== undefined) patch.summary = clip(input.summary, SUMMARY_MAX);
    if (input.resources !== undefined) patch.resources = input.resources.slice(0, RESOURCES_MAX);
    if (input.list !== undefined) patch.list = input.list;
    if (input.sourceKey !== undefined) patch.sourceKey = input.sourceKey;
    if (input.sourceLink !== undefined) patch.sourceLink = input.sourceLink;
    Object.assign(patch, this.#marks(task, input, by));
    const next = this.#store.update(id, patch, this.#now())!;
    this.#changed();
    return this.view(next);
  }

  /**
   * What writing these marks changes. A task stops for one reason: writing one takes the others off. A to-do or a result
   * needs its person now, so it ends a park whoever wrote it.
   */
  #marks(task: TaskRow, input: TaskMarksInput, by: TaskRow["markedBy"] = "assistant"): TaskPatch {
    const reason = input.proposedDone === true ? "done" : input.waitingOn ? "park" : input.needsKind ? "needs" : undefined;
    if (input.until != null && reason !== "park") throw new Error("until goes with waiting_on: when what it waits on comes back by itself");
    if (reason !== "park" && reason !== undefined) this.#waited.delete(task.id);
    if (reason === "done") return { ...this.#cleared(), markedBy: by, proposedDone: true, doneNote: input.doneNote ? clip(input.doneNote, NOTE_MAX) : null };
    if (reason === "park") {
      const on = clip(input.waitingOn!, NOTE_MAX);
      const before = this.#waited.get(task.id);
      // The same wait said again (after a new turn cleared it): its days go on counting.
      const same = task.parkedAt && task.parkedBy !== "person" && task.parkNote === on;
      const since = same ? task.parkedAt! : before?.on === on ? before.since : this.#now();
      // Its own earlier to-do is out of date: what it waits on is what stands now.
      return {
        ...this.#cleared(),
        markedBy: by,
        parkedBy: by === "assistant" ? "assistant" : "session",
        parkedAt: since,
        parkUntil: input.until ?? null,
        parkNote: on,
        wokeAt: null,
      };
    }
    if (reason === "needs")
      return {
        ...this.#cleared(),
        markedBy: by,
        needsKind: input.needsKind!,
        needsText: input.needsText ? clip(input.needsText, NOTE_MAX) : null,
      };
    // Nothing new said: only what was explicitly taken off, and who wrote it once nothing is left. A park its person
    // wrote is theirs to take off.
    const off = {
      ...(input.proposedDone === false ? { proposedDone: false, doneNote: null } : {}),
      ...(input.waitingOn === null && task.parkedAt && task.parkedBy !== "person" ? PARK_OFF : {}),
      ...(input.needsKind === null ? { needsKind: null, needsText: null } : {}),
    };
    const left = { ...task, ...off };
    const stopped = left.proposedDone || (left.parkedAt && left.parkedBy !== "person") || left.needsKind;
    return Object.keys(off).length && task.markedBy && !stopped ? { ...off, markedBy: null } : off;
  }

  /**
   * Every mark that says why work stopped, off: the ones its assistant and its session write, and a park of theirs.
   * `task` given: a park its person wrote stays, and so does one whose time came (theirs to act on). None given: those
   * go too, as the caller writes a mark that replaces them.
   */
  #cleared(task?: Pick<TaskRow, "parkedBy" | "parkedAt">): TaskPatch {
    const park = !task ? PARK_OFF : task.parkedAt && task.parkedBy !== "person" ? { ...PARK_OFF, wokeAt: undefined } : {};
    return { needsKind: null, needsText: null, proposedDone: false, doneNote: null, markedBy: null, ...park };
  }

  /**
   * A new turn of the task's session began: what the last stop concluded no longer stands. That goes for a finished one
   * too: what is at work is on its person's list (who may write in a finished task is `send_to_session`'s to say).
   */
  turnStarted(id: string): void {
    const task = this.#store.get(id);
    if (task?.doneAt) return void this.reopen(id, false);
    if (!task) return;
    // Its person's park is not the last stop's conclusion: it stays while the session goes on in the background.
    const theirs = task.parkedAt && task.parkedBy !== "person";
    if (theirs && task.parkNote) this.#waited.set(task.id, { on: task.parkNote, since: task.parkedAt! });
    else this.#waited.delete(task.id);
    const stopped = theirs || task.needsKind || task.proposedDone;
    if (stopped) this.#store.update(task.id, this.#cleared(task), this.#now());
  }

  /**
   * A turn of the task's session ended. The to-do line its last reply ended on is what it left its person: written as
   * "needs them, to look at", by the session, like a mark it wrote itself. Being its last word, it takes off what the
   * session marked earlier in the turn; whoever writes after it (its assistant finding the pull request waits on
   * reviewers, the server seeing it merged) replaces it in turn, and the next turn clears it.
   */
  turnEnded(id: string, todo: string | undefined, by: "session" | "session_person" = "session", at = this.#now()): void {
    const task = this.#store.get(id);
    if (!todo || !task || task.doneAt) return;
    this.#store.update(id, this.#marks(task, { needsKind: "review", needsText: todo }, by), at);
    this.#changed();
  }

  /**
   * The pull request of the task's session is merged (and no other of it is open): finished, for its person, unless
   * something says otherwise (it is set aside, its assistant asked its person for something, or its session is doing
   * something). One whose session left its person a to-do is ready to close first, and finished a day later (autoDone):
   * the line is most often the ask to merge, but may name what comes after it. One already marked ready by its assistant or its session is finished, with
   * the line they gave it. Once for a pull request: when its person takes it back or asks for more, the same merge does
   * not settle it again.
   */
  prMerged(id: string, pr: number, note = `PR #${pr} merged`): TaskView | undefined {
    const task = this.#store.get(id);
    if (!task || task.doneAt || task.autoDonePr === pr) return undefined;
    const marked = task.proposedDone && task.markedBy !== "server";
    if (task.proposedDone && !marked) return undefined;
    // Set aside: it waits on someone, or its person said later. Once that ends, the merge is seen again.
    if (task.parkedAt) return undefined;
    // Stopped with nothing open, or on its session's to-do line (most often the very ask to merge it).
    const sessionTodo = task.needsKind === "review" && (task.markedBy === "session" || task.markedBy === "session_person");
    if (task.needsKind && !sessionTodo) return undefined;
    if (this.#facts(id).phase !== "idle") return undefined;
    const ready = this.#store.update(
      task.id,
      { ...this.#cleared(), proposedDone: true, doneNote: (marked && task.doneNote) || note, autoDonePr: pr, markedBy: "server" },
      this.#now(),
    )!;
    return sessionTodo ? this.view(ready) : this.close(task.id, DONE_BY_SERVER);
  }

  /**
   * Marked done (`by`: `person`, the conversation it was closed in, or `DONE_BY_SERVER`). Who may do it is the caller's
   * rule (a person, or an assistant on their word). What it said stays, and its person writing there again opens it again;
   * its folder is cleaned up later (src/tasks/cleanup.ts).
   */
  close(id: string, by: string): TaskView {
    const task = this.#need(id);
    if (task.doneAt) return this.view(task);
    this.#waited.delete(id);
    if (by === "person") this.#movedByPerson.add(id);
    this.#changed();
    // Done: whatever it waited on or what it needed of its person no longer says anything (a result it was ready with stays).
    const settled = { needsKind: null, needsText: null, ...PARK_OFF };
    const done = this.view(this.#store.update(id, { ...settled, doneAt: this.#now(), doneBy: by }, this.#now())!);
    this.#ended(id);
    return done;
  }

  reopen(id: string, byPerson = true): TaskView {
    this.#need(id);
    if (byPerson) this.#movedByPerson.add(id);
    this.#changed();
    const open = this.#store.update(id, { doneAt: null, doneBy: null, ...this.#cleared() }, this.#now())!;
    this.#reopened();
    return this.view(open);
  }

  /**
   * Set aside by its person, until a time or with none (until they take it back or something needs them), with a line
   * on why. A to-do on it stays and comes back with it.
   */
  park(id: string, until?: number, note?: string): TaskView {
    const task = this.#need(id);
    if (task.doneAt) throw new Error("this task is done");
    this.#waited.delete(id);
    this.#movedByPerson.add(id);
    this.#changed();
    const patch = {
      parkedBy: "person" as const,
      parkedAt: this.#now(),
      parkUntil: until ?? null,
      parkNote: note?.trim() ? clip(note, NOTE_MAX) : null,
      wokeAt: null,
    };
    return this.view(this.#store.update(id, patch, this.#now())!);
  }

  /**
   * A follow-up about the task (`save_schedule` kind `watch` with its id) came back: with what it found, or with
   * nothing by its last day. That is its person's to look at now: written as a to-do (the server's mark), which ends a
   * park whoever wrote it. Not told as a change of the task: the follow-up's own note is how its
   * person hears of it. Undefined when the task is finished or gone.
   */
  followUpCame(id: string, text: string): TaskView | undefined {
    const task = this.#store.get(id);
    if (!task || task.doneAt) return undefined;
    this.#waited.delete(id);
    this.#told.add(id);
    this.#changed();
    const patch = this.#marks(task, { needsKind: "review", needsText: text }, "server");
    return this.view(this.#store.update(id, patch, this.#now())!);
  }

  /** Taken back by its person (「现在看」): its park ends, whoever wrote it, and so does one whose time came. */
  unpark(id: string): TaskView {
    this.#need(id);
    this.#movedByPerson.add(id);
    return this.#parkEnds(id)!;
  }

  /**
   * Its person wrote in its session: a park ends, whoever wrote it (a new reply alone ends none), and one whose time
   * came has been answered.
   */
  personWrote(id: string): void {
    const task = this.#store.get(id);
    if (task && (task.parkedAt || task.wokeAt)) this.#parkEnds(id);
  }

  /** Its session needs its person now (a question, a failure): a park does not hide that, and does not come back after. */
  needsPerson(id: string): void {
    if (this.#store.get(id)?.parkedAt) this.#parkEnds(id);
  }

  /**
   * Its park's time came. With something on it for its person (a to-do, a result), that is what comes back; with
   * nothing, it comes back as itself, the note its row's line, until they act on it. Undefined when it was not due.
   */
  parkTimeCame(id: string): TaskView | undefined {
    const task = this.#store.get(id);
    if (!task || task.doneAt || !parkDue(task, this.#now())) return undefined;
    this.#waited.delete(id);
    this.#changed();
    const waiting = task.needsKind || task.proposedDone;
    const patch = waiting ? PARK_OFF : { ...PARK_OFF, parkNote: task.parkNote, wokeAt: this.#now() };
    return this.view(this.#store.update(id, patch, this.#now())!);
  }

  #parkEnds(id: string): TaskView | undefined {
    this.#waited.delete(id);
    this.#changed();
    const row = this.#store.update(id, PARK_OFF, this.#now());
    return row ? this.view(row) : undefined;
  }

  /** The soonest time after `after` a park ends by itself (the watch looks then). */
  soonestParkEnd(after: number): number | undefined {
    return this.#store.soonestParkEnd(after);
  }

  /** An assistant is gone: what was on its list goes on another (their Gooko's). */
  moveList(userId: string, from: string, to: string): void {
    for (const row of this.#store.list(userId, { list: from, doneSince: 0 })) this.#store.update(row.id, { list: to }, this.#now());
    this.#changed();
  }

  /** The task, if it is finished. */
  finishedOf(id: string): TaskRow | undefined {
    const task = this.#store.get(id);
    return task?.doneAt ? task : undefined;
  }

  #need(id: string): TaskRow {
    const task = this.#store.get(id);
    if (!task) throw new Error(`no such task: ${id}`);
    return task;
  }

  /**
   * What changed for a person since this was last called: whether anything a card shows did, and the tasks whose place
   * (`attention` and `reason`) did. The first call after a start only takes stock (nothing is reported for what was
   * already so, nor for where tasks stand the first time this is worked out after an update).
   */
  changes(userId: string): { readonly changed: boolean; readonly transitions: TaskTransition[]; readonly tasks: TaskView[] } {
    const tasks = this.list(userId);
    const before = this.#seen.get(userId);
    const now = new Map<string, { place: TaskPlace; shown: string }>();
    const transitions: TaskTransition[] = [];
    let changed = before === undefined || before.size !== tasks.length;
    for (const task of tasks) {
      const shown = JSON.stringify([
        task.status,
        task.title,
        task.summary,
        task.list,
        task.resources,
        task.parkedBy,
        task.parkedAt,
        task.parkUntil,
        task.parkNote,
        task.doneNote,
        task.doneBy,
        task.projectId,
      ]);
      const place = { attention: task.status.attention, reason: task.status.reason };
      now.set(task.id, { place, shown });
      const was = before?.get(task.id);
      if (was?.shown !== shown) changed = true;
      if (before && (was?.place.attention !== place.attention || was.place.reason !== place.reason))
        transitions.push({
          task,
          ...(was ? { from: was.place } : {}),
          ...(this.#movedByPerson.has(task.id) ? { byPerson: true } : {}),
          ...(this.#told.has(task.id) ? { told: true } : {}),
        });
    }
    for (const task of tasks) {
      this.#movedByPerson.delete(task.id);
      this.#told.delete(task.id);
    }
    this.#seen.set(userId, now);
    return { changed, transitions, tasks };
  }

  /** Everyone with tasks, and everyone whose list was looked at before (their last task may just have gone). */
  owners(): string[] {
    return [...new Set([...this.#store.owners(), ...this.#seen.keys()])];
  }
}
