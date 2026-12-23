// Tasks: every session is one, with where it stands worked out from the session's facts, a few marks and its park. This is
// everything that writes a task's side of a session; who may call it (the bridge tools, the apps' requests, the hooks
// around a session's turns) is decided by its callers.
//
// The marks that say why work stopped (needs the person, ready to close, waits on someone) are the conclusion of the last
// stop. A new turn of the task's session clears them, and whoever stops next says again where it stands; writing one
// clears the ones it contradicts (D18). A session's to-do line is written as one of them when its turn ends (D29).
// A park ("Later") is its person's alone, and always until a time: that time, they themselves, or something that needs
// them ends it. An assistant sets one only on their word.

import type { TaskAttention, TaskReason } from "../protocol.ts";
import type { SessionFacts, TaskStatus } from "./state.ts";
import { attentionOf, DONE_BY_SERVER, parkDue, parkHolds } from "./state.ts";
import type { TaskPatch, TaskResource, TaskRow, TaskStore } from "./store.ts";

/** Finished tasks are still sent with the open ones this long (an assistant reads them to not start one again). */
export const DONE_VISIBLE_MS = 3 * 24 * 3600_000;
const TITLE_MAX = 120;
const SUMMARY_MAX = 600;
const NOTE_MAX = 280;
const RESOURCES_MAX = 5;
/** Set aside with no time given (apps up to 0.3.5 offer that): this long. */
export const PARK_DEFAULT_MS = 7 * 24 * 3600_000;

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
  /** Who or what the work waits on, or why it is stuck: the line its row shows while nothing else is up. `null` takes it off. */
  readonly waitingOn?: string | null;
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

/** Every mark that says why work stopped, off: the ones its assistant, its session and the server write. */
const MARKS_OFF = { needsKind: null, needsText: null, proposedDone: false, doneNote: null, waitingOn: null, markedBy: null } satisfies TaskPatch;
/** A park off: nobody set it aside, and nothing came back from one. */
const PARK_OFF = { parkedAt: null, parkUntil: null, parkNote: null, wokeAt: null } satisfies TaskPatch;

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
  finished(userId: string, limit: number, after?: { readonly doneAt: number; readonly id: string }): { readonly tasks: TaskView[]; readonly more: boolean } {
    const rows = this.#store.finished(userId, limit + 1, after);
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
    if (input.proposedDone === true)
      return { ...MARKS_OFF, ...PARK_OFF, markedBy: by, proposedDone: true, doneNote: input.doneNote ? clip(input.doneNote, NOTE_MAX) : null };
    if (input.needsKind) {
      const needsText = input.needsText ? clip(input.needsText, NOTE_MAX) : null;
      return { ...MARKS_OFF, ...PARK_OFF, markedBy: by, needsKind: input.needsKind, needsText };
    }
    // Its own earlier to-do is out of date: what it waits on is what stands now. A park of its person's is
    // theirs; one whose time came is answered by this.
    if (input.waitingOn) return { ...MARKS_OFF, ...(task.parkedAt ? {} : PARK_OFF), markedBy: by, waitingOn: clip(input.waitingOn, NOTE_MAX) };
    // Nothing new said: only what was explicitly taken off, and who wrote it once nothing is left.
    const off = {
      ...(input.proposedDone === false ? { proposedDone: false, doneNote: null } : {}),
      ...(input.waitingOn === null ? { waitingOn: null } : {}),
      ...(input.needsKind === null ? { needsKind: null, needsText: null } : {}),
    };
    const left = { ...task, ...off };
    const stopped = left.proposedDone || left.waitingOn || left.needsKind;
    return Object.keys(off).length && task.markedBy && !stopped ? { ...off, markedBy: null } : off;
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
    if (task.waitingOn || task.needsKind || task.proposedDone) this.#store.update(task.id, MARKS_OFF, this.#now());
  }

  /**
   * A turn of the task's session ended. The to-do line its last reply ended on is what it left its person: written as
   * "needs them, to look at", by the session, like a mark it wrote itself. Being its last word, it takes off what the
   * session marked earlier in the turn; whoever writes after it (its assistant finding the pull request waits on
   * reviewers, the server seeing it merged) replaces it in turn, and the next turn clears it.
   * A park still on after a turn its person started (`session_person`) was set during it ("remind me on Monday"), as
   * their message ends an older one: it holds, and the to-do comes back with it.
   */
  turnEnded(id: string, todo: string | undefined, by: "session" | "session_person" = "session", at = this.#now()): void {
    const task = this.#store.get(id);
    if (!todo || !task || task.doneAt) return;
    const { parkedAt, parkUntil, parkNote } = task;
    const saidLater = by === "session_person" && parkHolds(task, this.#now()) ? { parkedAt, parkUntil, parkNote } : {};
    this.#store.update(id, { ...this.#marks(task, { needsKind: "review", needsText: todo }, by), ...saidLater }, at);
    this.#changed();
  }

  /**
   * The pull request of the task's session is merged (and no other of it is open): the work is finished, and so is the
   * task, for its person, unless it is stopped on them or its session is doing something. Once for a pull request: when
   * its person takes it back or asks for more, the same merge does not finish it again. Nor does one that came while they
   * had it set aside (they said when they look at it), or while a follow-up looks after it (`followedUp`) or just
   * wrote what it found: that still has to reach them.
   */
  prMerged(id: string, pr: number, note = `PR #${pr} merged`, followedUp = false): TaskView | undefined {
    const task = this.#store.get(id);
    if (!task || task.doneAt || task.autoDonePr === pr) return undefined;
    // The server's other to-do, a week without news (`stillWaiting`), keeps what it waits on: the merge answers that one.
    const found = task.needsKind === "review" && task.markedBy === "server" && !task.waitingOn;
    if (task.parkedAt || task.wokeAt || followedUp || found) return void this.#store.update(id, { autoDonePr: pr }, task.updatedAt);
    if (task.needsKind === "input" || this.#facts(id).phase !== "idle") return undefined;
    const said = task.proposedDone && task.doneNote;
    this.#store.update(id, { ...MARKS_OFF, doneNote: said || note, autoDonePr: pr, markedBy: "server" }, this.#now());
    return this.close(id, DONE_BY_SERVER);
  }

  /**
   * A task that waits on someone, and nothing came for a week: its person is asked, with that line as the to-do, rather
   * than having it finished for them.
   */
  stillWaiting(id: string, text: string): void {
    const task = this.#store.get(id);
    if (!task || task.doneAt || !task.waitingOn) return;
    this.#changed();
    this.#store.update(id, { ...this.#marks(task, { needsKind: "review", needsText: text }, "server"), waitingOn: task.waitingOn }, this.#now());
  }

  /**
   * Marked done (`by`: `person`, the conversation it was closed in, or `DONE_BY_SERVER`). Who may do it is the caller's
   * rule (a person, or an assistant on their word). What it said stays, and its person writing there again opens it again;
   * its folder is cleaned up later (src/tasks/cleanup.ts).
   */
  close(id: string, by: string): TaskView {
    const task = this.#need(id);
    if (task.doneAt) return this.view(task);
    if (by === "person") this.#movedByPerson.add(id);
    this.#changed();
    // Done: whatever it waited on or what it needed of its person no longer says anything (a result it was ready with stays).
    const settled = { needsKind: null, needsText: null, waitingOn: null, ...PARK_OFF };
    const done = this.view(this.#store.update(id, { ...settled, doneAt: this.#now(), doneBy: by }, this.#now())!);
    this.#ended(id);
    return done;
  }

  reopen(id: string, byPerson = true): TaskView {
    this.#need(id);
    if (byPerson) this.#movedByPerson.add(id);
    this.#changed();
    const open = this.#store.update(id, { doneAt: null, doneBy: null, ...MARKS_OFF, ...PARK_OFF }, this.#now())!;
    this.#reopened();
    return this.view(open);
  }

  /** Set aside by its person until a time, with a line on why. A to-do on it stays and comes back with it. */
  park(id: string, until: number, note?: string): TaskView {
    const task = this.#need(id);
    if (task.doneAt) throw new Error("this task is done");
    this.#movedByPerson.add(id);
    this.#changed();
    const patch = {
      parkedAt: this.#now(),
      parkUntil: until,
      parkNote: note?.trim() ? clip(note, NOTE_MAX) : null,
      wokeAt: null,
    };
    return this.view(this.#store.update(id, patch, this.#now())!);
  }

  /**
   * A follow-up about the task (`save_schedule` kind `watch` with its id) came back: with what it found, or with
   * nothing by its last day. That is its person's to look at now: written as a to-do (the server's mark), which ends a
   * park. Not told as a change of the task: the follow-up's own note is how its
   * person hears of it. Undefined when the task is finished or gone.
   */
  followUpCame(id: string, text: string): TaskView | undefined {
    const task = this.#store.get(id);
    if (!task || task.doneAt) return undefined;
    this.#told.add(id);
    this.#changed();
    const patch = this.#marks(task, { needsKind: "review", needsText: text }, "server");
    return this.view(this.#store.update(id, patch, this.#now())!);
  }

  /** Taken back by its person (「现在看」): its park ends, and so does one whose time came. */
  unpark(id: string): TaskView {
    this.#need(id);
    this.#movedByPerson.add(id);
    return this.#parkEnds(id)!;
  }

  /**
   * Its person wrote in its session: a park ends (a new reply alone ends none), and one whose time came has been
   * answered.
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
    this.#changed();
    const waiting = task.needsKind || task.proposedDone;
    const patch = waiting ? PARK_OFF : { ...PARK_OFF, parkNote: task.parkNote, wokeAt: this.#now() };
    return this.view(this.#store.update(id, patch, this.#now())!);
  }

  #parkEnds(id: string): TaskView | undefined {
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
