// The database of a rollback. The release that failed may have changed the schema, and the one before it does not open
// such a database (src/store-migrations.ts). The previous server, started by the rollback, puts the update's own backup
// back before it opens anything: it alone runs then (server.lock), so no service has to be stopped for it.
import { copyFileSync, existsSync, renameSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA_VERSION } from "../store-migrations.ts";
import { activeRun, newerDatabase, type UpdatePaths } from "./report.ts";
import type { UpdateStepName } from "./types.ts";

const ROLLING_BACK: ReadonlySet<UpdateStepName | undefined> = new Set(["rollback", "rollback_health"]);

/**
 * Puts the backup of the run that is rolling back in the place of a database newer than this server knows, and returns
 * where the newer one is kept; undefined when there is nothing to do. Any other newer database is left for a person: only
 * here is it certain that the backup is from moments ago and that nobody but the failed release wrote since.
 */
export function putBackupBack(paths: UpdatePaths, database: string, knows = SCHEMA_VERSION): string | undefined {
  const run = activeRun(paths);
  if (!run?.dbBackup || !ROLLING_BACK.has(run.step) || !existsSync(run.dbBackup) || !existsSync(database)) return undefined;
  const kept = newerDatabase(paths, run.id);
  const next = `${database}.restoring`;
  const db = new DatabaseSync(database);
  try {
    if (Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version) <= knows) return undefined;
    db.exec("PRAGMA busy_timeout = 5000");
    rmSync(kept, { force: true });
    db.prepare("VACUUM INTO ?").run(kept);
    copyFileSync(run.dbBackup, next);
    // Folds the write-ahead log into the file and removes it: beside the backup it would be read as part of it.
    db.exec("PRAGMA journal_mode = DELETE");
  } finally {
    db.close();
  }
  renameSync(next, database);
  return kept;
}
