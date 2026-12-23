// "Later" becomes the person's alone, always until a time. What an assistant or a session had set aside with no time
// goes back among the open tasks, what it waits on written on it (`waiting_on`); one with a time stays until then.
import type { DatabaseSync } from "node:sqlite";
import type { Migration } from "../store-migrations.ts";

const WEEK_MS = 7 * 86_400_000;

function up(db: DatabaseSync): void {
  db.exec("ALTER TABLE conversations ADD COLUMN waiting_on TEXT");
  db.exec("UPDATE conversations SET parked_at = NULL, park_until = NULL, park_note = NULL WHERE done_at IS NOT NULL");
  db.exec(`UPDATE conversations SET waiting_on = park_note, parked_at = NULL, park_note = NULL
    WHERE parked_at IS NOT NULL AND park_until IS NULL AND parked_by <> 'person'`);
  db.exec(`UPDATE conversations SET park_until = parked_at + ${WEEK_MS} WHERE parked_at IS NOT NULL AND park_until IS NULL`);
  db.exec("ALTER TABLE conversations DROP COLUMN parked_by");
}

export const migration: Migration = { version: 16, name: "later is the person's", up };
