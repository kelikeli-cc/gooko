// One process at a time has a conversation's store open. After a crash of the server its agents end by themselves, and
// the next server may start one for the same conversation before they have.
import { DatabaseSync } from "node:sqlite";

const WAIT_MS = 15_000;
/** Kept here for the life of the process: the system lets go of the lock when that ends, however it does. */
let held: DatabaseSync | undefined;

/** Waits for the process that has it to end. SQLite's own lock on a file with nothing in it: Node has no other. */
export function holdAlone(path: string): void {
  held = new DatabaseSync(path, { timeout: WAIT_MS });
  try {
    held.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    throw new Error("Another process still has this conversation open", { cause: error });
  }
}
