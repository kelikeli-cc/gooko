// The app database's schema versions (src/store-migrations.ts): a new database starts at the newest one, an existing
// one is brought there by the entries after its version, and nothing else changes a table.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Store } from "../src/store.ts";
import { applyMigrations, MIGRATIONS, type Migration, SCHEMA_VERSION } from "../src/store-migrations.ts";
import { scratch } from "./helpers.ts";

/** The oldest version this server opens: the one its first migration starts from. */
const OLDEST = (MIGRATIONS[0]?.version ?? SCHEMA_VERSION + 1) - 1;

const version = (db: DatabaseSync) => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
const columns = (db: DatabaseSync, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

test("a new database is created at the newest schema version", () => {
  const path = join(scratch("migrate-fresh"), "app.sqlite");
  new Store(path).close();
  const db = new DatabaseSync(path);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.deepEqual(columns(db, "open_loops"), []);
  assert.ok(columns(db, "schedules").includes("until_at"));
  assert.equal(columns(db, "schedules").includes("interval_minutes"), false);
  assert.equal(columns(db, "schedules").includes("precheck_mcp"), false);
  assert.ok(columns(db, "drafts").includes("attachments"));
  assert.ok(columns(db, "push_notices").includes("notice_json"));
  assert.deepEqual(columns(db, "deferred_pushes"), []);
  db.close();
});

test("a database with the old queue of waiting pushes loses it and gains the notices, at the same version", () => {
  const path = join(scratch("drop-deferred"), "app.sqlite");
  new Store(path).close();
  const db = new DatabaseSync(path);
  db.exec("DROP TABLE push_notices");
  db.exec("CREATE TABLE deferred_pushes (user_id TEXT NOT NULL, conversation_id TEXT NOT NULL, event_json TEXT NOT NULL, due_at INTEGER NOT NULL)");
  db.close();
  new Store(path).close();
  const reopened = new DatabaseSync(path);
  // No new version: the release before runs on this database, so an update that rolls back still starts.
  assert.equal(version(reopened), SCHEMA_VERSION);
  assert.deepEqual(columns(reopened, "deferred_pushes"), []);
  assert.ok(columns(reopened, "push_notices").includes("notice_json"));
  reopened.close();
});

test("a failed change leaves the database at the last version that finished; a newer database is refused", () => {
  const db = new DatabaseSync(join(scratch("migrate-fail"), "app.sqlite"));
  db.exec("CREATE TABLE t (a TEXT)");
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  const steps: Migration[] = [
    { version: SCHEMA_VERSION + 1, name: "b", up: (d) => d.exec("ALTER TABLE t ADD COLUMN b TEXT") },
    {
      version: SCHEMA_VERSION + 2,
      name: "c, then a mistake",
      up: (d) => {
        d.exec("ALTER TABLE t ADD COLUMN c TEXT");
        d.exec("ALTER TABLE missing ADD COLUMN x TEXT");
      },
    },
  ];
  assert.throws(() => applyMigrations(db, { fresh: false }, steps), new RegExp(`Schema migration ${SCHEMA_VERSION + 2} \\(c, then a mistake\\) failed`));
  assert.equal(version(db), SCHEMA_VERSION + 1);
  assert.deepEqual(columns(db, "t"), ["a", "b"]);
  assert.equal(applyMigrations(db, { fresh: false }, steps.slice(0, 1)), SCHEMA_VERSION + 1);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 9}`);
  assert.throws(() => applyMigrations(db, { fresh: false }, steps), new RegExp(`schema version ${SCHEMA_VERSION + 9}`));
  db.close();
});

test("a database from before the oldest version this server opens is refused, and left as it was", () => {
  const path = join(scratch("migrate-too-old"), "app.sqlite");
  new Store(path).close();
  const db = new DatabaseSync(path);
  const step: Migration = { version: SCHEMA_VERSION + 1, name: "b", up: (d) => d.exec("ALTER TABLE kv ADD COLUMN b TEXT") };
  for (const old of [OLDEST - 1, 0]) {
    db.exec(`PRAGMA user_version = ${old}`);
    assert.throws(() => applyMigrations(db, { fresh: false }, [step]), new RegExp(`schema version ${old}; this server opens version ${OLDEST}`));
    assert.throws(() => new Store(path), new RegExp(`schema version ${old};`));
    assert.equal(version(db), old);
    assert.equal(columns(db, "kv").includes("b"), false);
  }
  db.close();
});

test("an old database whose tables lack today's columns is refused by its version, before any table is added", () => {
  const path = join(scratch("migrate-old-shape"), "app.sqlite");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE conversations (id TEXT PRIMARY KEY); CREATE TABLE entries (conversation_id TEXT, seq INTEGER)");
  const tables = () => (db.prepare("SELECT name FROM sqlite_master ORDER BY name").all() as { name: string }[]).map((t) => t.name);
  const before = tables();
  for (const old of [0, OLDEST - 1]) {
    db.exec(`PRAGMA user_version = ${old}`);
    assert.throws(() => new Store(path), new RegExp(`schema version ${old}; this server opens version ${OLDEST}`));
    assert.deepEqual(tables(), before);
    assert.equal(version(db), old);
  }
  db.close();
});
