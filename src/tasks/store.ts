// A task is a session: the columns of its conversation's row that say whose list it is on, why its work stopped, whether
// it is set aside or finished. Where it stands is never stored (src/tasks/state.ts works it out).
import type { DatabaseSync } from "node:sqlite";
import { DONE_BY_SERVER } from "./state.ts";

export type TaskParker = "person" | "assistant" | "session";

export interface TaskResource {
  readonly kind: string;
  readonly name: string;
  readonly link?: string;
}

export interface TaskRow {
  /** Its conversation's id. */
  readonly id: string;
  readonly userId: string;
  /**
   * The conversation whose list it is on: a person's Gooko or one of their assistants. Not the one it reports to
   * (`ownerConversation`), which is whoever wrote to it last.
   */
  readonly list: string;
  readonly title: string;
  readonly summary: string;
  /** The project it is in; none for work that is not in a project. */
  readonly projectId: string | null;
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
  readonly doneAt: number | null;
  /** `person`, the conversation it was closed in, or `DONE_BY_SERVER` (src/tasks/state.ts). */
  readonly doneBy: string | null;
  readonly createdAt: number;
  /** When it last changed as a task (what is said in it is `lastActivityAt` of its conversation). */
  readonly updatedAt: number;
}

type Sql = Record<string, string | number | null>;

/** The columns, as src/store.ts creates them with the table (null in the rows of other kinds of conversations). */
export const TASK_COLUMNS = `
        list TEXT,
        summary TEXT NOT NULL DEFAULT '',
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
        done_at INTEGER,
        done_by TEXT,
        moved_at INTEGER`;

const COLUMNS: Readonly<Record<keyof Omit<TaskRow, "id" | "userId" | "projectId" | "createdAt" | "updatedAt">, string>> = {
  list: "list",
  title: "title",
  summary: "summary",
  sourceKey: "source_key",
  sourceLink: "source_link",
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
  doneAt: "done_at",
  doneBy: "done_by",
};

const SELECT = `SELECT id, user_id, project, created_at, COALESCE(moved_at, created_at) AS updated_at, ${Object.values(COLUMNS).join(", ")}
  FROM conversations WHERE kind = 'session'`;

function parseResources(raw: unknown): TaskResource[] {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TaskResource[]) : [];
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
  projectId: typeof r.project === "string" && r.project ? r.project : null,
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
  resources: parseResources(r.resources),
  doneAt: (r.done_at as number | null) ?? null,
  doneBy: (r.done_by as string | null) ?? null,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

export type TaskPatch = Partial<Pick<TaskRow, keyof typeof COLUMNS>>;

export class TaskStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#db.exec(`
      CREATE INDEX IF NOT EXISTS idx_conversations_tasks ON conversations (user_id, done_at) WHERE kind = 'session';
      CREATE INDEX IF NOT EXISTS idx_conversations_source ON conversations (user_id, source_key) WHERE source_key IS NOT NULL;
    `);
  }

  get(id: string): TaskRow | undefined {
    const row = this.#db.prepare(`${SELECT} AND id = ?`).get(id) as Sql | undefined;
    return row ? toRow(row) : undefined;
  }

  /** A person's open tasks, and the ones finished since `doneSince`. Newest first. */
  list(userId: string, options: { readonly list?: string; readonly doneSince?: number } = {}): TaskRow[] {
    const rows = this.#db
      .prepare(`${SELECT} AND user_id = ? AND (done_at IS NULL OR done_at >= ?)${options.list ? " AND list = ?" : ""} ORDER BY created_at DESC, id`)
      .all(...([userId, options.doneSince ?? Number.MAX_SAFE_INTEGER, ...(options.list ? [options.list] : [])] as (string | number)[])) as Sql[];
    return rows.map(toRow);
  }

  /** A person's finished tasks, the last finished first, after the one the page before ended on. */
  finished(userId: string, limit: number, after?: { readonly doneAt: number; readonly id: string }): TaskRow[] {
    const at = after?.doneAt ?? Number.MAX_SAFE_INTEGER;
    const rows = this.#db
      .prepare(`${SELECT} AND user_id = ? AND done_at IS NOT NULL AND (done_at < ? OR (done_at = ? AND id > ?)) ORDER BY done_at DESC, id LIMIT ?`)
      .all(userId, at, at, after?.id ?? "", limit) as Sql[];
    return rows.map(toRow);
  }

  /** Finished on its person's word (not tidied up by the server): only they, or someone they ask, take it up again. */
  finishedByPerson(id: string): boolean {
    const task = this.get(id);
    return Boolean(task?.doneAt && task.doneBy !== DONE_BY_SERVER);
  }

  /** The task that stands for a source: not finished, or finished since `doneSince`. */
  ofSource(userId: string, sourceKey: string, doneSince: number): string | undefined {
    const row = this.#db
      .prepare("SELECT id FROM conversations WHERE kind = 'session' AND user_id = ? AND source_key = ? AND (done_at IS NULL OR done_at >= ?) LIMIT 1")
      .get(userId, sourceKey, doneSince) as { id: string } | undefined;
    return row?.id;
  }

  /** Everyone who ever had one: a person whose last task was just finished is still looked at. */
  owners(): string[] {
    return (this.#db.prepare("SELECT DISTINCT user_id FROM conversations WHERE kind = 'session'").all() as { user_id: string }[]).map((r) => r.user_id);
  }

  /** The soonest time after `after` an open task's park comes to an end by itself, if any does. */
  soonestParkEnd(after: number): number | undefined {
    const row = this.#db
      .prepare("SELECT MIN(park_until) AS at FROM conversations WHERE kind = 'session' AND parked_at IS NOT NULL AND park_until > ? AND done_at IS NULL")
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
      values.push(key === "proposedDone" ? (value ? 1 : 0) : key === "resources" ? JSON.stringify(value) : (value as string | number | null));
    }
    if (sets.length === 0) return this.get(id);
    this.#db.prepare(`UPDATE conversations SET ${sets.join(", ")}, moved_at = ? WHERE kind = 'session' AND id = ?`).run(...values, now, id);
    return this.get(id);
  }
}
