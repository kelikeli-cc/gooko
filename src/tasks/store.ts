// The tasks table: one row for each thing handed to an assistant, or kept by the
// person as their own. A row outlives its session; where it stands is never stored (src/tasks/state.ts works it out).
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type TaskOwner = "assistant" | "person";
export type TaskPriority = "high" | "medium" | "low";
export type TaskParker = "person" | "assistant" | "session";

export interface TaskResource {
  readonly kind: string;
  readonly name: string;
  readonly link?: string;
}

export interface TaskRow {
  readonly id: string;
  readonly userId: string;
  /** The conversation whose list it is on: a person's Gooko or one of their assistants. */
  readonly list: string;
  readonly title: string;
  readonly summary: string;
  readonly owner: TaskOwner;
  /** The session at work on it now, if any. */
  readonly sessionId: string | null;
  /** Sessions that worked on it before, oldest first. */
  readonly pastSessions: readonly string[];
  readonly parentId: string | null;
  /** The project it belongs to (its session's, kept when the session is gone); none for work that is not in a project. */
  readonly projectId: string | null;
  readonly sourceKind: string | null;
  readonly sourceKey: string | null;
  readonly sourceLink: string | null;
  /**
   * Set aside: by its person, or by its assistant or its session (it
   * waits on someone, or is stuck: the conclusion of their last stop, so their session's next turn ends it).
   */
  readonly parkedBy: TaskParker | null;
  readonly parkedAt: number | null;
  /** When it comes back by itself; none: when something happens, or its person takes it back. */
  readonly parkUntil: number | null;
  readonly parkNote: string | null;
  /** Its park's time came with nothing else on it for its person: theirs to look at until they act on it. */
  readonly wokeAt: number | null;
  readonly needsKind: "input" | "review" | null;
  readonly needsText: string | null;
  readonly proposedDone: boolean;
  readonly doneNote: string | null;
  /**
   * Who wrote the mark that says why work stopped: the task's assistant, its session (`session_person`: in a turn its
   * person's own message started there), or the server (a merged pull request).
   */
  readonly markedBy: "assistant" | "session" | "session_person" | "server" | null;
  /** The merged pull request that already made it ready to close once (not again after its person asked for more). */
  readonly autoDonePr: number | null;
  readonly resources: readonly TaskResource[];
  readonly dueOn: string | null;
  readonly priority: TaskPriority;
  readonly doneAt: number | null;
  /** `person`, the conversation it was closed in, or `DONE_BY_SERVER` (src/tasks/state.ts). */
  readonly doneBy: string | null;
  readonly archivedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

type Sql = Record<string, string | number | null>;

const COLUMNS: Readonly<Record<keyof Omit<TaskRow, "id" | "userId" | "createdAt">, string>> = {
  list: "list",
  title: "title",
  summary: "summary",
  owner: "owner",
  sessionId: "session_id",
  pastSessions: "past_sessions",
  parentId: "parent_id",
  sourceKind: "source_kind",
  sourceKey: "source_key",
  sourceLink: "source_link",
  projectId: "project_id",
  parkedBy: "parked_by",
  parkedAt: "parked_at",
  parkUntil: "park_until",
  parkNote: "park_note",
  wokeAt: "woke_at",
  needsKind: "needs_kind",
  needsText: "needs_text",
  proposedDone: "proposed_done",
  doneNote: "done_note",
  markedBy: "marked_by",
  autoDonePr: "auto_done_pr",
  resources: "resources",
  dueOn: "due_on",
  priority: "priority",
  doneAt: "done_at",
  doneBy: "done_by",
  archivedAt: "archived_at",
  updatedAt: "updated_at",
};

function parseList<T>(raw: unknown): T[] {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

const toRow = (r: Sql): TaskRow => ({
  id: String(r.id),
  userId: String(r.user_id),
  list: String(r.list),
  title: String(r.title),
  summary: String(r.summary ?? ""),
  owner: r.owner === "person" ? "person" : "assistant",
  projectId: typeof r.project_id === "string" && r.project_id ? r.project_id : null,
  sessionId: (r.session_id as string | null) ?? null,
  pastSessions: parseList<string>(r.past_sessions),
  parentId: (r.parent_id as string | null) ?? null,
  sourceKind: (r.source_kind as string | null) ?? null,
  sourceKey: (r.source_key as string | null) ?? null,
  sourceLink: (r.source_link as string | null) ?? null,
  parkedBy: r.parked_by === "person" || r.parked_by === "assistant" || r.parked_by === "session" ? r.parked_by : null,
  parkedAt: (r.parked_at as number | null) ?? null,
  parkUntil: (r.park_until as number | null) ?? null,
  parkNote: (r.park_note as string | null) ?? null,
  wokeAt: (r.woke_at as number | null) ?? null,
  needsKind: r.needs_kind === "input" || r.needs_kind === "review" ? r.needs_kind : null,
  needsText: (r.needs_text as string | null) ?? null,
  proposedDone: r.proposed_done === 1,
  doneNote: (r.done_note as string | null) ?? null,
  markedBy: r.marked_by === "assistant" || r.marked_by === "session" || r.marked_by === "session_person" || r.marked_by === "server" ? r.marked_by : null,
  autoDonePr: (r.auto_done_pr as number | null) ?? null,
  resources: parseList<TaskResource>(r.resources),
  dueOn: (r.due_on as string | null) ?? null,
  priority: r.priority === "high" || r.priority === "low" ? r.priority : "medium",
  doneAt: (r.done_at as number | null) ?? null,
  doneBy: (r.done_by as string | null) ?? null,
  archivedAt: (r.archived_at as number | null) ?? null,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

export type TaskPatch = Partial<Omit<TaskRow, "id" | "userId" | "createdAt" | "updatedAt">>;

export interface NewTask {
  readonly userId: string;
  readonly list: string;
  readonly title: string;
  readonly summary?: string;
  readonly owner?: TaskOwner;
  readonly sessionId?: string;
  readonly parentId?: string;
  readonly projectId?: string;
  readonly sourceKind?: string;
  readonly sourceKey?: string;
  readonly sourceLink?: string;
  readonly dueOn?: string;
  readonly priority?: TaskPriority;
}

export class TaskStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        list TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        owner TEXT NOT NULL DEFAULT 'assistant',
        session_id TEXT,
        past_sessions TEXT,
        parent_id TEXT,
        project_id TEXT,
        source_kind TEXT,
        source_key TEXT,
        source_link TEXT,
        parked_by TEXT,
        parked_at INTEGER,
        park_until INTEGER,
        park_note TEXT,
        woke_at INTEGER,
        needs_kind TEXT,
        needs_text TEXT,
        proposed_done INTEGER NOT NULL DEFAULT 0,
        done_note TEXT,
        marked_by TEXT,
        auto_done_pr INTEGER,
        resources TEXT,
        due_on TEXT,
        priority TEXT NOT NULL DEFAULT 'medium',
        done_at INTEGER,
        done_by TEXT,
        archived_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_user_open ON tasks (user_id, list) WHERE archived_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_tasks_session ON tasks (session_id) WHERE session_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_tasks_source ON tasks (user_id, source_key) WHERE source_key IS NOT NULL;
    `);
  }

  /** `touched`: when it last changed, for a task that stands for something older than itself (a session from before tasks). */
  create(input: NewTask, now = Date.now(), touched = now): TaskRow {
    const id = `task_${randomBytes(6).toString("hex")}`;
    this.#db
      .prepare(
        `INSERT INTO tasks (id, user_id, list, title, summary, owner, session_id, parent_id, project_id, source_kind, source_key, source_link, due_on, priority, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.userId,
        input.list,
        input.title,
        input.summary ?? "",
        input.owner ?? "assistant",
        input.sessionId ?? null,
        input.parentId ?? null,
        input.projectId ?? null,
        input.sourceKind ?? null,
        input.sourceKey ?? null,
        input.sourceLink ?? null,
        input.dueOn ?? null,
        input.priority ?? "medium",
        now,
        touched,
      );
    return this.get(id)!;
  }

  get(id: string): TaskRow | undefined {
    const row = this.#db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Sql | undefined;
    return row ? toRow(row) : undefined;
  }

  /** The task a session is at work on. */
  ofSession(sessionId: string): TaskRow | undefined {
    const row = this.#db.prepare("SELECT * FROM tasks WHERE session_id = ? AND archived_at IS NULL").get(sessionId) as Sql | undefined;
    return row ? toRow(row) : undefined;
  }

  /** The task a session worked on last, open or finished, that let go of it and has no other session now. */
  leftBy(sessionId: string): TaskRow | undefined {
    const rows = this.#db
      .prepare("SELECT * FROM tasks WHERE session_id IS NULL AND owner = 'assistant' AND past_sessions LIKE ? ESCAPE '\\' ORDER BY updated_at DESC")
      .all(`%"${sessionId.replace(/[\\%_]/g, "\\$&")}"%`) as Sql[];
    return rows.map(toRow).find((task) => task.pastSessions.at(-1) === sessionId);
  }

  /** The open task a session worked on before and no longer does (its `pastSessions` name it). */
  heldBefore(sessionId: string): TaskRow | undefined {
    const rows = this.#db
      .prepare("SELECT * FROM tasks WHERE archived_at IS NULL AND done_at IS NULL AND past_sessions LIKE ? ESCAPE '\\'")
      .all(`%"${sessionId.replace(/[\\%_]/g, "\\$&")}"%`) as Sql[];
    return rows.map(toRow).find((task) => task.pastSessions.includes(sessionId));
  }

  /** A person's tasks that are not archived: the open ones, and the ones finished since `doneSince`. Newest first. */
  list(userId: string, options: { readonly list?: string; readonly doneSince?: number } = {}): TaskRow[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM tasks WHERE user_id = ? AND archived_at IS NULL AND (done_at IS NULL OR done_at >= ?)${options.list ? " AND list = ?" : ""}
         ORDER BY created_at DESC, id`,
      )
      .all(...([userId, options.doneSince ?? Number.MAX_SAFE_INTEGER, ...(options.list ? [options.list] : [])] as (string | number)[])) as Sql[];
    return rows.map(toRow);
  }

  /** The task that stands for a source: on the list and not finished, or finished since `doneSince`. */
  ofSource(userId: string, sourceKey: string, doneSince: number): string | undefined {
    const row = this.#db
      .prepare("SELECT id FROM tasks WHERE user_id = ? AND source_key = ? AND archived_at IS NULL AND (done_at IS NULL OR done_at >= ?) LIMIT 1")
      .get(userId, sourceKey, doneSince) as { id: string } | undefined;
    return row?.id;
  }

  /** Every person with a task that is not archived (to look for changes after something happened to a session). */
  owners(): string[] {
    // Everyone who ever had one: a person whose last task was just taken off the list is still looked at (their apps get the empty list).
    return (this.#db.prepare("SELECT DISTINCT user_id FROM tasks").all() as { user_id: string }[]).map((r) => r.user_id);
  }

  /** The soonest time after `after` an open task's park comes to an end by itself, if any does. */
  soonestParkEnd(after: number): number | undefined {
    const row = this.#db
      .prepare("SELECT MIN(park_until) AS at FROM tasks WHERE parked_at IS NOT NULL AND park_until > ? AND archived_at IS NULL AND done_at IS NULL")
      .get(after) as { at: number | null } | undefined;
    return row?.at ?? undefined;
  }

  update(id: string, patch: TaskPatch, now = Date.now()): TaskRow | undefined {
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    for (const [key, value] of Object.entries(patch) as [keyof typeof COLUMNS, unknown][]) {
      const column = COLUMNS[key];
      if (!column || value === undefined) continue;
      sets.push(`${column} = ?`);
      values.push(
        key === "proposedDone" ? (value ? 1 : 0) : key === "resources" || key === "pastSessions" ? JSON.stringify(value) : (value as string | number | null),
      );
    }
    if (sets.length === 0) return this.get(id);
    this.#db.prepare(`UPDATE tasks SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...values, now, id);
    return this.get(id);
  }
}
