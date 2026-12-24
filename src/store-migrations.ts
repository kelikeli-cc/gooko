// How the app database's schema changes. Each store creates its tables as they are today (CREATE TABLE IF NOT EXISTS),
// so a new database starts at the newest version. A change to a table that already exists is one file,
// src/migrations/<NNN>-<what>.ts exporting `migration` (version NNN), appended to MIGRATIONS here, and the same change
// in that table's CREATE statement; `PRAGMA user_version` says how far a database has come. Nothing else probes for
// columns. Once a release has a migration it is never changed (scripts/guard-migrations.mjs): a fix is a new one.
import type { DatabaseSync } from "node:sqlite";
import { migration as tasksAreSessions } from "./migrations/015-tasks-are-sessions.ts";
import { migration as laterIsThePersons } from "./migrations/016-later-is-the-persons.ts";
import { migration as draftQuote } from "./migrations/017-draft-quote.ts";
import { migration as conversationStores } from "./migrations/018-conversation-stores.ts";

export interface Migration {
  /** One more than the entry before it; never reused or reordered. */
  readonly version: number;
  readonly name: string;
  readonly up: (db: DatabaseSync) => void;
}

/**
 * The version of the schema the stores' CREATE statements had when MIGRATIONS was last emptied. Keep the line as it is,
 * `const BASELINE = <n>;`: scripts/guard-migrations.mjs reads it from every release tag.
 */
const BASELINE = 14;

export const MIGRATIONS: readonly Migration[] = [tasksAreSessions, laterIsThePersons, draftQuote, conversationStores];

export const SCHEMA_VERSION = MIGRATIONS.at(-1)?.version ?? BASELINE;

function userVersion(db: DatabaseSync): number {
  return Number((db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined)?.user_version ?? 0);
}

/**
 * The version of an existing database, refused (thrown) when it is from before BASELINE or after the newest version.
 * Asked before the stores' CREATE statements run: they are today's, and on an older database they could fail half way
 * (an index on a column it lacks) or add tables to a database the server then refuses.
 */
export function openableVersion(db: DatabaseSync, migrations: readonly Migration[] = MIGRATIONS): number {
  const latest = migrations.at(-1)?.version ?? BASELINE;
  const current = userVersion(db);
  if (current < BASELINE) throw new Error(`The database is at schema version ${current}; this server opens version ${BASELINE} and later`);
  if (current > latest) throw new Error(`The database is at schema version ${current}; this server knows up to ${latest}`);
  return current;
}

/**
 * Brings a database to SCHEMA_VERSION. `fresh`: its tables were just created, as they are today, so there is nothing
 * to change. Otherwise the entries after its version run in order, each in its own transaction with the version it
 * reaches; a failure leaves the database at the last one that finished, and the server does not start. Nor does it on
 * a database from before BASELINE (the changes that led there are no longer here) or from after the newest version.
 */
export function applyMigrations(db: DatabaseSync, options: { readonly fresh: boolean }, migrations: readonly Migration[] = MIGRATIONS): number {
  const latest = migrations.at(-1)?.version ?? BASELINE;
  if (options.fresh) {
    db.exec(`PRAGMA user_version = ${latest}`);
    return latest;
  }
  let current = openableVersion(db, migrations);
  for (const migration of migrations) {
    if (migration.version <= current) continue;
    db.exec("BEGIN");
    try {
      migration.up(db);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw new Error(`Schema migration ${migration.version} (${migration.name}) failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    current = migration.version;
  }
  return current;
}
