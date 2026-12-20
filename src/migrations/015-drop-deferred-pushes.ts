// Phone pushes waiting for a desktop are a notice per conversation now (`push_notices`, src/push/ledger.ts). What was
// still waiting in the old queue is dropped with it: few installs exist, and the next event of each conversation
// raises its notice afresh.
import type { Migration } from "../store-migrations.ts";

export const migration: Migration = {
  version: 15,
  name: "drop deferred_pushes",
  up: (db) => db.exec("DROP TABLE IF EXISTS deferred_pushes"),
};
