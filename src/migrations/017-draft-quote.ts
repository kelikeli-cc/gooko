// A draft keeps what it replies to (`DraftRecord.quote`), as JSON.
import type { DatabaseSync } from "node:sqlite";
import type { Migration } from "../store-migrations.ts";

export const migration: Migration = {
  version: 17,
  name: "a draft keeps its quote",
  up: (db: DatabaseSync) => db.exec("ALTER TABLE drafts ADD COLUMN quote TEXT"),
};
