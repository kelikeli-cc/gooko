// A conversation is kept in a store of its agent (src/agent/) from here on, not in Pi's session file: `session_file`
// comes to name a `.sqlite`. No table changes. The version does, so that a server from before, which cannot read such a
// store, does not open this database: a rollback puts the backup back (src/update/rollback-db.ts), whose rows still name
// the old files.
import type { Migration } from "../store-migrations.ts";

export const migration: Migration = { version: 18, name: "conversations move to their agents' stores", up: () => {} };
