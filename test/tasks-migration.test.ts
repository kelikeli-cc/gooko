// The change that made a task and its session one row (src/migrations/015-tasks-are-sessions.ts), on a database as the
// version before left it: nothing a person had is lost, and every session is on its list or among the finished ones.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Store } from "../src/store.ts";
import { scratch } from "./helpers.ts";

const TASKS_14 = `CREATE TABLE tasks (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, list TEXT NOT NULL, title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT 'assistant', session_id TEXT, past_sessions TEXT, parent_id TEXT,
  project_id TEXT, source_kind TEXT, source_key TEXT, source_link TEXT, parked_by TEXT, parked_at INTEGER, park_until INTEGER,
  park_note TEXT, woke_at INTEGER, needs_kind TEXT, needs_text TEXT, proposed_done INTEGER NOT NULL DEFAULT 0, done_note TEXT,
  marked_by TEXT, auto_done_pr INTEGER, resources TEXT, due_on TEXT, priority TEXT NOT NULL DEFAULT 'medium', done_at INTEGER,
  done_by TEXT, archived_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`;

/** A database at version 14: today's tables with what the change adds taken off, and the table it removes. */
function before(name: string) {
  const path = join(scratch(name), "app.sqlite");
  new Store(path).close();
  const db = new DatabaseSync(path);
  db.exec("DROP INDEX idx_conversations_tasks; DROP INDEX idx_conversations_source");
  const added = "list summary source_key source_link waiting_on parked_at park_until park_note woke_at needs_kind needs_text proposed_done done_note";
  for (const column of `${added} marked_by auto_done_pr resources done_at done_by moved_at`.split(" "))
    db.exec(`ALTER TABLE conversations DROP COLUMN ${column}`);
  for (const column of ["asked", "project_id"]) db.exec(`ALTER TABLE task_suggestions DROP COLUMN ${column}`);
  db.exec("ALTER TABLE task_suggestions ADD COLUMN priority TEXT NOT NULL DEFAULT 'medium'");
  db.exec("ALTER TABLE task_suggestions ADD COLUMN started INTEGER NOT NULL DEFAULT 0");
  db.exec("ALTER TABLE drafts DROP COLUMN quote");
  db.exec(TASKS_14);
  db.exec("PRAGMA user_version = 14");
  const put = (table: string, row: Record<string, string | number | null>) =>
    db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?")})`).run(...Object.values(row));
  return {
    session: (id: string, more: Record<string, string | number | null> = {}) =>
      put("conversations", {
        ...{ id, kind: "session", user_id: "u1", cwd: "/x", title: id, origin: "owner", owner_conversation: "main_u1", created_at: 1000 },
        ...more,
      }),
    task: (id: string, more: Record<string, string | number | null> = {}) =>
      put("tasks", { id, user_id: "u1", list: "main_u1", title: id, created_at: 1000, updated_at: 5000, ...more }),
    put,
    path,
    open: () => {
      db.close();
      return new Store(path);
    },
  };
}

test("a task's standing moves onto its session, whose id is the task's from then on", () => {
  const old = before("tasks-moved");
  old.session("s1", { title: "Old name", project: "app", owner_conversation: "assistant_u1_b", last_activity_at: 3000 });
  const marks = { needs_kind: "review", needs_text: "Look", marked_by: "session", resources: '[{"kind":"pr","name":"#7"}]', source_key: "github:acme/app#7" };
  old.task("task_1", { ...marks, title: "New name", summary: "Half way", session_id: "s1", list: "assistant_u1_a" });
  const when = { kind: "watch", prompt: "look", created_at: 1, updated_at: 1, user_id: "u1", name: "n" };
  old.put("schedules", { id: "sch", task_id: "task_1", ...when });
  const store = old.open();
  const task = store.tasks.get("s1")!;
  const { title, summary, needsKind, needsText, markedBy, sourceKey, projectId, updatedAt, doneAt } = task;
  assert.deepEqual(
    { title, summary, needsKind, needsText, markedBy, sourceKey, projectId, updatedAt, doneAt },
    {
      ...{ title: "New name", summary: "Half way", needsKind: "review", needsText: "Look", markedBy: "session" },
      ...{ sourceKey: "github:acme/app#7", projectId: "app", updatedAt: 5000, doneAt: null },
    },
  );
  assert.deepEqual(task.resources, [{ kind: "pr", name: "#7" }]);
  // Whose list it is on is the task's; the one it reports to stays.
  assert.equal(task.list, "assistant_u1_a");
  assert.equal(store.conversation("s1")!.ownerConversation, "assistant_u1_b");
  assert.equal(store.scheduleTask("sch"), "s1");
  store.close();
});

test("every session is a task: open while its folder is there, finished once it was put away", () => {
  const old = before("tasks-all");
  old.session("live", { last_activity_at: 3000 });
  old.session("away", { status: "archived", last_activity_at: 4000 });
  old.put("conversations", { id: "main_u1", kind: "main", user_id: "u1", cwd: "/x", title: "", origin: "owner", owner_conversation: "main_u1", created_at: 1 });
  // Its card outlived its session: open, though there was nothing to open. And one that was dropped.
  old.session("put-away", { status: "archived" });
  old.task("task_open", { past_sessions: '["put-away"]' });
  old.session("dropped");
  old.task("task_dropped", { session_id: "dropped", archived_at: 4500 });
  const store = old.open();
  assert.deepEqual(
    store.tasks.list("u1").map((t) => t.id),
    ["live"],
  );
  assert.deepEqual(
    store.tasks.finished("u1", 10).map((t) => [t.id, t.doneAt]),
    [
      ["put-away", 5000],
      ["dropped", 4500],
      ["away", 4000],
    ],
  );
  assert.equal(store.tasks.get("main_u1"), undefined);
  store.close();
});

test("two sessions of one task are two tasks, the earlier one finished", () => {
  const old = before("tasks-two");
  old.session("first", { last_activity_at: 2000 });
  old.session("second", { last_activity_at: 3000 });
  old.task("task_1", { title: "The work", past_sessions: '["first"]', session_id: "second", list: "assistant_u1_a" });
  const store = old.open();
  assert.deepEqual(
    [store.tasks.get("first")!, store.tasks.get("second")!].map((t) => [t.title, t.list, t.doneAt]),
    [
      ["first", "assistant_u1_a", 2000],
      ["The work", "assistant_u1_a", null],
    ],
  );
  store.close();
});

test("an open task keeps its session and its marks, though a newer one names that session among its earlier ones", () => {
  const old = before("tasks-shared");
  old.session("shared", { last_activity_at: 2000 });
  old.session("later", { last_activity_at: 3000 });
  old.task("task_new", { title: "Newer", past_sessions: '["shared"]', session_id: "later", updated_at: 9000 });
  old.task("task_old", { title: "Older", session_id: "shared", needs_kind: "review", needs_text: "Look at it", updated_at: 5000 });
  const store = old.open();
  const shared = store.tasks.get("shared")!;
  assert.deepEqual([shared.title, shared.doneAt, shared.needsText], ["Older", null, "Look at it"]);
  store.close();
});

test("what was only written down waits to be started; a finished one of those is not brought back", () => {
  const old = before("tasks-noted");
  old.task("task_note", { title: "Renew the domain", summary: "Before March", owner: "person", project_id: "app" });
  old.task("task_done", { done_at: 4000 });
  old.put("task_suggestions", {
    ...{ id: "sug_1", user_id: "u1", list: "main_u1", title: "Reply to Dana", source_kind: "routine", task_id: "task_done", state: "added" },
    ...{ created_at: 1, updated_at: 1, expires_at: 2 },
  });
  const store = old.open();
  const waiting = store.suggestions.waiting("u1");
  assert.deepEqual(
    waiting.map((s) => [s.title, s.noticed, s.asked, s.projectId]),
    [["Renew the domain", "Before March", true, "app"]],
  );
  assert.equal(store.suggestions.get("sug_1")!.taskId, null);
  store.close();
});

test("only what its person set aside stays set aside, and always until a time (src/migrations/016-later-is-the-persons.ts)", () => {
  const old = before("tasks-later");
  const parked = (id: string, more: Record<string, string | number | null>) => {
    old.session(id);
    old.task(`task_${id}`, { session_id: id, parked_at: 2000, park_note: "等 Dana", ...more });
  };
  parked("theirs", { parked_by: "person", park_until: 9000 });
  parked("open-ended", { parked_by: "person" });
  parked("waits", { parked_by: "session" });
  parked("dated", { parked_by: "assistant", park_until: 9000 });
  parked("done", { parked_by: "assistant", done_at: 4000 });
  old.session("merged");
  old.task("task_merged", { session_id: "merged", proposed_done: 1, marked_by: "server", auto_done_pr: 12 });
  const store = old.open();
  const of = (id: string) => {
    const { parkedAt, parkUntil, parkNote, waitingOn } = store.tasks.get(id)!;
    return [parkedAt, parkUntil, parkNote, waitingOn];
  };
  assert.deepEqual(of("theirs"), [2000, 9000, "等 Dana", null]);
  assert.deepEqual(of("open-ended"), [2000, 2000 + 7 * 86_400_000, "等 Dana", null]);
  assert.deepEqual(of("waits"), [null, null, null, "等 Dana"]);
  assert.deepEqual(of("dated"), [2000, 9000, "等 Dana", null]);
  assert.deepEqual(of("done"), [null, null, null, null]);
  assert.equal(store.tasks.get("merged")?.autoDonePr, null, "made ready by a merge: finished at the next look, not in a week");
  store.close();
});

test("a database that went through the change has the columns of a new one", () => {
  const old = before("tasks-schema");
  old.open().close();
  const path = join(scratch("tasks-schema-new"), "app.sqlite");
  new Store(path).close();
  const columns = (file: string) => {
    const db = new DatabaseSync(file, { readOnly: true });
    const of = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name).sort();
    const all = { conversations: of("conversations"), suggestions: of("task_suggestions"), tasks: of("tasks") };
    db.close();
    return all;
  };
  assert.deepEqual(columns(old.path), columns(path));
});
