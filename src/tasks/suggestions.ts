// What waits for its person to start it: work a routine or an assistant noticed and thinks worth doing (a suggestion),
// and work the person asked to have noted for later (`asked`). Neither is a task: it becomes one when a session starts on it.
// What keeps the same thing from being hung out again and again is here, in code: one waiting suggestion per source,
// nothing for a source that already is a task, a quiet period after the person said no, and after one went unanswered
// nothing until its source moves again.
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { DONE_VISIBLE_MS, titleKey } from "./tasks.ts";

export type SuggestionState = "waiting" | "added" | "dismissed" | "expired" | "withdrawn";
/** Why the person said no: it tells more about what is wrong with the suggestions than how many were taken. */
export type DismissReason = "irrelevant" | "handled" | "later";

export interface SuggestionRow {
  readonly id: string;
  readonly userId: string;
  /** The conversation whose list it would go on: the person's Gooko or one of their assistants. */
  readonly list: string;
  readonly title: string;
  /** Why now, one line. */
  readonly why: string;
  /** What was seen, a sentence or two. */
  readonly noticed: string;
  /** How it would be gone about, two to four steps. */
  readonly plan: string;
  /** Its person asked for it to be noted, to start on later: it never goes by itself and nothing pushes it out. */
  readonly asked: boolean;
  /** The project it is about, for the session that starts on it. */
  readonly projectId: string | null;
  /** `routine` or `conversation`: who hung it out. */
  readonly sourceKind: string;
  readonly sourceKey: string | null;
  readonly sourceApp: string | null;
  readonly sourceLink: string | null;
  /** When its source last moved, as the one who suggested it read it there. */
  readonly sourceUpdatedAt: number | null;
  /** The routine that hung it out, so that routine can take it back once it no longer holds. */
  readonly routineId: string | null;
  readonly state: SuggestionState;
  readonly dismissReason: DismissReason | null;
  /** The session that started on it. */
  readonly taskId: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly expiresAt: number;
  /** When it left `waiting`. */
  readonly decidedAt: number | null;
}

export interface NewSuggestion {
  readonly userId: string;
  readonly list: string;
  /** The caller's own list when it names another's: a suggestion for the same source that waits there moves to `list`. */
  readonly movesFrom?: string;
  readonly title: string;
  readonly why?: string;
  readonly noticed?: string;
  readonly plan?: string;
  readonly asked?: boolean;
  readonly projectId?: string;
  readonly sourceKind: string;
  readonly sourceKey?: string;
  readonly sourceApp?: string;
  readonly sourceLink?: string;
  readonly sourceUpdatedAt?: number;
  readonly routineId?: string;
}

/** Why a suggestion was not hung out, in words for the one that tried. */
export type Refusal = "task" | "dismissed" | "expired";

export type SuggestOutcome =
  { readonly suggestion: SuggestionRow; readonly updated: boolean } | { readonly refused: Refusal; readonly until?: number; readonly taskId?: string };

const DAY = 86_400_000;
/** Unanswered this long, a suggestion goes by itself. */
export const SUGGESTION_LIFE_MS = 5 * DAY;
/** The most that wait on one list: a new one past this pushes the oldest out. */
export const SUGGESTIONS_PER_LIST = 20;
/** After "not relevant" or "already handled": nothing about that source this long. After "later": three days. */
export const DISMISSED_QUIET_MS = 14 * DAY;
export const LATER_QUIET_MS = 3 * DAY;
/** After one went unanswered, with no word on when its source last moved: nothing this long. */
export const EXPIRED_QUIET_MS = 14 * DAY;
/** A task finished this recently still stands for its source (the same as the task list shows). */
const DONE_STANDS_MS = DONE_VISIBLE_MS;

/** How a suggestion pushed out by a full list is told from one nobody answered (kept in `dismiss_reason`). */
const PUSHED_OUT = "pushed_out";

const TITLE_MAX = 80;
const WHY_MAX = 100;
const NOTICED_MAX = 400;
const PLAN_MAX = 600;

type Sql = Record<string, string | number | null>;
const str = (value: unknown) => (typeof value === "string" ? value : null);
const num = (value: unknown) => (typeof value === "number" ? value : null);
const clip = (text: string | undefined, max: number) => {
  const one = (text ?? "").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

const toRow = (r: Sql): SuggestionRow => ({
  id: String(r.id),
  userId: String(r.user_id),
  list: String(r.list),
  title: String(r.title),
  why: str(r.why) ?? "",
  noticed: str(r.noticed) ?? "",
  plan: str(r.plan) ?? "",
  asked: r.asked === 1,
  projectId: str(r.project_id),
  sourceKind: str(r.source_kind) ?? "conversation",
  sourceKey: str(r.source_key),
  sourceApp: str(r.source_app),
  sourceLink: str(r.source_link),
  sourceUpdatedAt: num(r.source_updated_at),
  routineId: str(r.routine_id),
  state: (["waiting", "added", "dismissed", "expired", "withdrawn"] as const).find((s) => s === r.state) ?? "waiting",
  dismissReason: (["irrelevant", "handled", "later"] as const).find((s) => s === r.dismiss_reason) ?? null,
  taskId: str(r.task_id),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
  expiresAt: Number(r.expires_at),
  decidedAt: num(r.decided_at),
});

export interface SuggestionsDeps {
  readonly db: DatabaseSync;
  /** The task that stands for a source now: not finished, or finished in the last days. */
  readonly taskOfSource: (userId: string, sourceKey: string, doneSince: number) => string | undefined;
  readonly now?: () => number;
}

export class Suggestions {
  readonly #db: DatabaseSync;
  readonly #taskOfSource: SuggestionsDeps["taskOfSource"];
  readonly #now: () => number;
  /** A suggestion was written: whoever keeps the apps in step looks again (src/tasks/watch.ts sets it). */
  onChange: () => void = () => undefined;

  constructor(deps: SuggestionsDeps) {
    this.#db = deps.db;
    this.#taskOfSource = deps.taskOfSource;
    this.#now = deps.now ?? Date.now;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS task_suggestions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        list TEXT NOT NULL,
        title TEXT NOT NULL,
        why TEXT,
        noticed TEXT,
        plan TEXT,
        asked INTEGER NOT NULL DEFAULT 0,
        project_id TEXT,
        source_kind TEXT,
        source_key TEXT,
        source_app TEXT,
        source_link TEXT,
        source_updated_at INTEGER,
        routine_id TEXT,
        state TEXT NOT NULL DEFAULT 'waiting',
        dismiss_reason TEXT,
        task_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        decided_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_task_suggestions_waiting ON task_suggestions (user_id, list) WHERE state = 'waiting';
      CREATE INDEX IF NOT EXISTS idx_task_suggestions_source ON task_suggestions (user_id, source_key) WHERE source_key IS NOT NULL;
      -- A suggestion that was not hung out (a repeat): counted for the usage report, nothing else reads it.
      CREATE TABLE IF NOT EXISTS task_suggestion_refusals (
        at INTEGER NOT NULL,
        user_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        source_key TEXT
      );
    `);
  }

  get(id: string): SuggestionRow | undefined {
    // One past its time is no longer waiting, whenever it is looked at (not only at the hourly look).
    this.expire();
    const row = this.#db.prepare("SELECT * FROM task_suggestions WHERE id = ?").get(id) as Sql | undefined;
    return row ? toRow(row) : undefined;
  }

  /** What waits for the person, newest first; `list` keeps one assistant's. Lets the ones past their time go first. */
  waiting(userId: string, options: { readonly list?: string } = {}): SuggestionRow[] {
    this.expire();
    const rows = this.#db
      .prepare(`SELECT * FROM task_suggestions WHERE user_id = ? AND state = 'waiting'${options.list ? " AND list = ?" : ""} ORDER BY created_at DESC, id`)
      .all(...([userId, ...(options.list ? [options.list] : [])] as string[])) as Sql[];
    return rows.map(toRow);
  }

  /** Everyone who ever had a suggestion (their apps are told when the last one goes). */
  owners(): string[] {
    return (this.#db.prepare("SELECT DISTINCT user_id FROM task_suggestions").all() as { user_id: string }[]).map((r) => r.user_id);
  }

  /** An assistant is gone: what waited on its list waits on another (their Gooko's). */
  moveList(userId: string, from: string, to: string): void {
    const moved = this.#db.prepare("UPDATE task_suggestions SET list = ? WHERE user_id = ? AND list = ? AND state = 'waiting'").run(to, userId, from);
    if (Number(moved.changes) > 0) this.onChange();
  }

  /** Suggestions nobody answered in time go by themselves. Whether any did. */
  expire(): boolean {
    const now = this.#now();
    const gone = this.#db
      .prepare("UPDATE task_suggestions SET state = 'expired', decided_at = ?, updated_at = ? WHERE state = 'waiting' AND asked = 0 AND expires_at <= ?")
      .run(now, now, now);
    return Number(gone.changes) > 0;
  }

  /**
   * Hangs a suggestion out, or says why not. The same source again while one waits updates that one. Refused: its
   * source already is a task; the person said no to it not long ago; one for it went unanswered and its source has not
   * moved since (a routine that runs three times a day would otherwise put the same thing back up each time). What its
   * person asked to note is refused only when it already is a task.
   */
  suggest(input: NewSuggestion): SuggestOutcome {
    const now = this.#now();
    this.expire();
    const fields = {
      title: clip(input.title, TITLE_MAX),
      why: clip(input.why, WHY_MAX),
      noticed: clip(input.noticed, NOTICED_MAX),
      plan: clip(input.plan, PLAN_MAX),
    };
    if (!fields.title) throw new Error("title is required");
    const key = input.sourceKey;
    const refuse = (refused: Refusal, extra: { until?: number; taskId?: string } = {}): SuggestOutcome => {
      this.#db
        .prepare("INSERT INTO task_suggestion_refusals (at, user_id, reason, source_key) VALUES (?, ?, ?, ?)")
        .run(now, input.userId, refused, key ?? null);
      return { refused, ...extra };
    };
    if (key) {
      const taskId = this.#taskOfSource(input.userId, key, now - DONE_STANDS_MS);
      if (taskId) return refuse("task", { taskId });
    }
    // The one that waits for this source; without a source, the one on this list with these very words.
    const waiting = (
      key
        ? (this.#db.prepare("SELECT * FROM task_suggestions WHERE user_id = ? AND source_key = ? AND state = 'waiting'").get(input.userId, key) as
            | Sql
            | undefined)
        : (
            this.#db
              .prepare("SELECT * FROM task_suggestions WHERE user_id = ? AND list = ? AND state = 'waiting' AND source_key IS NULL")
              .all(input.userId, input.list) as Sql[]
          ).find((r) => titleKey(String(r.title)) === titleKey(fields.title))
    ) as Sql | undefined;
    if (waiting) {
      // On another assistant's list: theirs to word and to take back. It waits; that is all this caller needs to know.
      // One on the caller's own list that it now names another assistant for goes over to that one.
      if (!input.asked && String(waiting.list) !== input.list && String(waiting.list) !== input.movesFrom) return { suggestion: toRow(waiting), updated: true };
      // What the person asked to note is in their words: nothing a routine or an assistant read elsewhere goes into it.
      if (!input.asked && waiting.asked) return { suggestion: toRow(waiting), updated: true };
      // Kept where it is, with its own time left: said again is not a reason to wait on the person longer. What this
      // call leaves out stays as it was (unless the person now asks for it: then only what was said for them stands),
      // and its source never moves back in time.
      const kept = (said: string, before: unknown) => said || (input.asked && !waiting.asked ? "" : String(before ?? ""));
      this.#db
        .prepare(
          `UPDATE task_suggestions SET list = ?, title = ?, why = ?, noticed = ?, plan = ?, asked = MAX(asked, ?), project_id = COALESCE(?, project_id), source_link = COALESCE(?, source_link),
             source_updated_at = CASE WHEN ? IS NULL THEN source_updated_at ELSE MAX(COALESCE(source_updated_at, 0), ?) END, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.list,
          fields.title,
          kept(fields.why, waiting.why),
          kept(fields.noticed, waiting.noticed),
          kept(fields.plan, waiting.plan),
          input.asked ? 1 : 0,
          input.projectId ?? null,
          input.sourceLink ?? null,
          input.sourceUpdatedAt ?? null,
          input.sourceUpdatedAt ?? null,
          now,
          String(waiting.id),
        );
      this.onChange();
      return { suggestion: this.get(String(waiting.id))!, updated: true };
    }
    if (key && !input.asked) {
      // One pushed out by a full list was never left unanswered: it holds nothing against its source.
      const last = this.#db
        .prepare(
          `SELECT * FROM task_suggestions WHERE user_id = ? AND source_key = ? AND state IN ('dismissed', 'expired')
             AND COALESCE(dismiss_reason, '') != '${PUSHED_OUT}' ORDER BY decided_at DESC LIMIT 1`,
        )
        .get(input.userId, key) as Sql | undefined;
      const before = last ? toRow(last) : undefined;
      if (before?.state === "dismissed") {
        const until = (before.decidedAt ?? before.updatedAt) + (before.dismissReason === "later" ? LATER_QUIET_MS : DISMISSED_QUIET_MS);
        if (now < until) return refuse("dismissed", { until });
      }
      if (before?.state === "expired") {
        // Back only when its source moved after the one that went unanswered was written; with no word on that, after a while.
        const moved = input.sourceUpdatedAt !== undefined && input.sourceUpdatedAt > (before.sourceUpdatedAt ?? before.createdAt);
        const until = (before.decidedAt ?? before.updatedAt) + EXPIRED_QUIET_MS;
        if (!moved && (input.sourceUpdatedAt !== undefined || now < until)) return refuse("expired", input.sourceUpdatedAt === undefined ? { until } : {});
      }
    }
    const onList = this.#db
      .prepare("SELECT id FROM task_suggestions WHERE user_id = ? AND list = ? AND state = 'waiting' AND asked = 0 ORDER BY created_at DESC, id")
      .all(input.userId, input.list) as { id: string }[];
    const id = `sug_${randomBytes(6).toString("hex")}`;
    // Room made and the new one written together, or neither.
    this.#db.exec("BEGIN");
    try {
      // A full list makes room: the oldest goes, counted with the unanswered but marked as pushed out.
      for (const old of input.asked ? [] : onList.slice(SUGGESTIONS_PER_LIST - 1))
        this.#db
          .prepare(`UPDATE task_suggestions SET state = 'expired', dismiss_reason = '${PUSHED_OUT}', decided_at = ?, updated_at = ? WHERE id = ?`)
          .run(now, now, old.id);
      this.#insert(id, input, fields, now);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    this.onChange();
    return { suggestion: this.get(id)!, updated: false };
  }

  #insert(id: string, input: NewSuggestion, fields: { title: string; why: string; noticed: string; plan: string }, now: number): void {
    const key = input.sourceKey;
    this.#db
      .prepare(
        `INSERT INTO task_suggestions (id, user_id, list, title, why, noticed, plan, asked, project_id, source_kind, source_key, source_app, source_link,
           source_updated_at, routine_id, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.userId,
        input.list,
        fields.title,
        fields.why,
        fields.noticed,
        fields.plan,
        input.asked ? 1 : 0,
        input.projectId ?? null,
        input.sourceKind,
        key ?? null,
        input.sourceApp ?? null,
        input.sourceLink ?? null,
        input.sourceUpdatedAt ?? null,
        input.routineId ?? null,
        now,
        now,
        now + SUGGESTION_LIFE_MS,
      );
  }

  /**
   * Answers a suggestion that still waits, once: one that was answered meanwhile (another device, its routine) is left
   * as it was answered, and the caller gets undefined.
   */
  #decide(id: string, state: SuggestionState, extra: { reason?: DismissReason; taskId?: string } = {}): SuggestionRow | undefined {
    const now = this.#now();
    this.expire();
    const done = this.#db
      .prepare(
        `UPDATE task_suggestions SET state = ?, dismiss_reason = ?, task_id = COALESCE(?, task_id), decided_at = ?, updated_at = ?
         WHERE id = ? AND state = 'waiting'`,
      )
      .run(state, extra.reason ?? null, extra.taskId ?? null, now, now, id);
    if (Number(done.changes) === 0) return undefined;
    this.onChange();
    return this.get(id);
  }

  /** A session started on it: it is a task now. */
  added(id: string, taskId: string): SuggestionRow | undefined {
    return this.#decide(id, "added", { taskId });
  }

  /** The person said no, and why (no reason: they took off what they had asked to note). */
  dismiss(id: string, reason?: DismissReason): SuggestionRow | undefined {
    return this.#decide(id, "dismissed", reason ? { reason } : {});
  }

  /** The one that suggested it took it back (it no longer holds): not the person's no, so nothing is held against its source. */
  withdraw(id: string): SuggestionRow | undefined {
    return this.#decide(id, "withdrawn");
  }
}
