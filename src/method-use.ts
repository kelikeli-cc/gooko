// How often each client request and each bridge call is made, by day and person: what is used, and what never is
// (scripts/usage-report.mjs). Counts only: no arguments, no conversation, nothing of what was said.
import type { DatabaseSync, StatementSync } from "node:sqlite";

/** `rpc`: a request from the desktop or iOS app (src/shared/methods.ts). `tool`: a bridge call an agent made. */
export type MethodUseKind = "rpc" | "tool";

const localDay = (at: number): string => new Date(at).toLocaleDateString("en-CA");

export class MethodUse {
  readonly #db: DatabaseSync;
  readonly #count: StatementSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS method_use (
        day TEXT NOT NULL,
        user_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        count INTEGER NOT NULL,
        PRIMARY KEY (day, user_id, kind, name)
      );
    `);
    this.#count = db.prepare(
      "INSERT INTO method_use (day, user_id, kind, name, count) VALUES (?, ?, ?, ?, 1) ON CONFLICT(day, user_id, kind, name) DO UPDATE SET count = count + 1",
    );
  }

  /** One more use. Never fails a request: a count that cannot be written is dropped. */
  count(kind: MethodUseKind, name: string, userId: string, now = Date.now()): void {
    try {
      this.#count.run(localDay(now), userId, kind, name.slice(0, 80));
    } catch {}
  }

  /** Totals per name since `sinceDay` (`YYYY-MM-DD`, local), most used first; one person's or everyone's. */
  totals(kind: MethodUseKind, sinceDay: string, userId?: string): { readonly name: string; readonly count: number; readonly lastDay: string }[] {
    const rows = this.#db
      .prepare(
        `SELECT name, SUM(count) AS count, MAX(day) AS lastDay FROM method_use
         WHERE kind = ? AND day >= ? AND (? IS NULL OR user_id = ?)
         GROUP BY name ORDER BY count DESC, name`,
      )
      .all(kind, sinceDay, userId ?? null, userId ?? null) as { name: string; count: number; lastDay: string }[];
    return rows.map((row) => ({ name: row.name, count: Number(row.count), lastDay: row.lastDay }));
  }
}
