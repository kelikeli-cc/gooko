// A task and the session that works on it become one row (docs/architecture.md, decision 10): a task's marks move onto its
// session's conversation, whose id is the task's from now on; what was only written down (a task without a session) goes
// among the suggestions as something its person asked to note; and the `tasks` table goes.
import type { DatabaseSync } from "node:sqlite";
import type { Migration } from "../store-migrations.ts";

type Sql = Record<string, string | number | null>;

/** The columns a session's row gains, with their types: copied from the task's of the same name, but where noted. */
const COLUMNS: Readonly<Record<string, string>> = {
  list: "TEXT",
  summary: "TEXT NOT NULL DEFAULT ''",
  source_key: "TEXT",
  source_link: "TEXT",
  parked_by: "TEXT",
  parked_at: "INTEGER",
  park_until: "INTEGER",
  park_note: "TEXT",
  woke_at: "INTEGER",
  needs_kind: "TEXT",
  needs_text: "TEXT",
  proposed_done: "INTEGER NOT NULL DEFAULT 0",
  done_note: "TEXT",
  marked_by: "TEXT",
  auto_done_pr: "INTEGER",
  resources: "TEXT",
  done_at: "INTEGER",
  done_by: "TEXT",
  // The task's `updated_at`.
  moved_at: "INTEGER",
};
const COPIED = Object.keys(COLUMNS).filter((name) => name !== "moved_at");

const pastOf = (task: Sql): string[] => {
  try {
    const parsed: unknown = JSON.parse(String(task.past_sessions ?? "[]"));
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
};

function up(db: DatabaseSync): void {
  for (const [name, type] of Object.entries(COLUMNS)) db.exec(`ALTER TABLE conversations ADD COLUMN ${name} ${type}`);
  db.exec("ALTER TABLE task_suggestions ADD COLUMN asked INTEGER NOT NULL DEFAULT 0");
  db.exec("ALTER TABLE task_suggestions ADD COLUMN project_id TEXT");
  // Never set by anyone, and always the same now (one that is taken is started).
  for (const name of ["priority", "started"]) db.exec(`ALTER TABLE task_suggestions DROP COLUMN ${name}`);

  // Every session is a task: open while it is there, finished once it was put away.
  db.exec(`UPDATE conversations SET list = owner_conversation, moved_at = COALESCE(last_activity_at, created_at) WHERE kind = 'session'`);
  db.exec(`UPDATE conversations SET done_at = moved_at, done_by = 'auto' WHERE kind = 'session' AND status = 'archived'`);

  const session = db.prepare("SELECT id, status, title FROM conversations WHERE id = ? AND kind = 'session'");
  const write = db.prepare(`UPDATE conversations SET title = ?, ${COPIED.map((name) => `${name} = ?`).join(", ")}, moved_at = ? WHERE id = ?`);
  const finish = db.prepare("UPDATE conversations SET done_at = COALESCE(done_at, moved_at), done_by = COALESCE(done_by, 'auto'), list = ? WHERE id = ?");
  const relink = ["schedules", "task_suggestions"].map((table) => db.prepare(`UPDATE ${table} SET task_id = ? WHERE task_id = ?`));
  const note = db.prepare(
    `INSERT INTO task_suggestions (id, user_id, list, title, noticed, source_kind, source_key, source_link, project_id, asked, created_at, updated_at, expires_at)
     VALUES (?, ?, ?, ?, ?, 'conversation', ?, ?, ?, 1, ?, ?, 0)`,
  );
  const sessionsOf = (task: Sql) => [...pastOf(task), ...(task.session_id ? [String(task.session_id)] : [])].filter((id) => session.get(id));
  const taken = new Set<string>();
  // The ones that still stand first: where two name a session, it is theirs.
  const tasks = db.prepare("SELECT * FROM tasks ORDER BY archived_at IS NOT NULL, done_at IS NOT NULL, updated_at DESC").all() as Sql[];
  const currents = new Set(tasks.map((task) => sessionsOf(task).at(-1)));
  for (const task of tasks) {
    const ids = sessionsOf(task);
    const current = ids.at(-1);
    if (!current) {
      const open = task.done_at === null && task.archived_at === null;
      const words = [task.summary, task.needs_text, task.park_note, task.due_on && `Due ${task.due_on}`].filter(Boolean).join("\n");
      if (open)
        note.run(
          `sug_${String(task.id).replace(/^task_/, "")}`,
          ...([task.user_id, task.list, task.title, words, task.source_key, task.source_link, task.project_id, task.created_at, task.updated_at] as string[]),
        );
      for (const statement of relink) statement.run(null, task.id!);
      continue;
    }
    // Two sessions of one task are two from now on, the one before finished.
    for (const id of ids) {
      if (currents.has(id) || taken.has(id)) continue;
      taken.add(id);
      finish.run(task.list!, id);
    }
    for (const statement of relink) statement.run(current, task.id!);
    if (taken.has(current)) continue;
    taken.add(current);
    const row = session.get(current) as Sql;
    write.run(task.title!, ...COPIED.map((name) => task[name] ?? null), task.updated_at!, current);
    // Put away, or taken off the list with its session still there: finished either way.
    if (row.status === "archived" || task.archived_at !== null)
      db.prepare("UPDATE conversations SET done_at = COALESCE(done_at, ?), done_by = COALESCE(done_by, 'person') WHERE id = ?").run(
        task.archived_at ?? task.updated_at!,
        current,
      );
  }
  db.exec("DROP TABLE tasks");
}

export const migration: Migration = { version: 15, name: "tasks are sessions", up };
