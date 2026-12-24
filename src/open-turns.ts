// The turns that are running, on disk: what a server finds of the ones that the server before it, or both it and the
// agent, died in (src/conversation-resume.ts). A turn has a row from its start until it is over, however it ends.
import type { DatabaseSync } from "node:sqlite";

export interface OpenTurn {
  readonly conversationId: string;
  readonly runId: string;
  readonly fromSeq: number;
  readonly startedAt: number;
  /** How often a new agent took it up. */
  readonly resumes: number;
}

export class OpenTurns {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS open_turns (
        conversation_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        from_seq INTEGER NOT NULL,
        started_at INTEGER NOT NULL,
        resumes INTEGER NOT NULL
      );
    `);
  }

  save({ conversationId, runId, fromSeq, startedAt, resumes }: OpenTurn): void {
    this.#db
      .prepare("INSERT OR REPLACE INTO open_turns (conversation_id, run_id, from_seq, started_at, resumes) VALUES (?, ?, ?, ?, ?)")
      .run(conversationId, runId, fromSeq, startedAt, resumes);
  }

  /** That turn is over; a newer one of the conversation keeps its row. */
  close(conversationId: string, runId: string): void {
    this.#db.prepare("DELETE FROM open_turns WHERE conversation_id = ? AND run_id = ?").run(conversationId, runId);
  }

  /** A server that is about to end takes no turn's tries with it: they are for agents that died. */
  forgetTries(): void {
    this.#db.exec("UPDATE open_turns SET resumes = 0");
  }

  /** When something of the conversation was stored last. */
  lastActive({ conversationId, startedAt }: OpenTurn): number {
    const row = this.#db.prepare("SELECT MAX(timestamp_ms) AS at FROM entries WHERE conversation_id = ?").get(conversationId);
    return Math.max(startedAt, Number(row?.at ?? 0));
  }

  /** The conversation has had a turn since. A server from before this table (a rollback) runs turns and leaves the row. */
  isOvertaken({ conversationId, runId, startedAt }: OpenTurn): boolean {
    const newer = "SELECT 1 FROM commands WHERE conversation_id = ? AND run_id IS NOT NULL AND run_id != ? AND created_at > ? LIMIT 1";
    return this.#db.prepare(newer).get(conversationId, runId, startedAt) !== undefined;
  }

  all(): OpenTurn[] {
    const rows = this.#db.prepare("SELECT * FROM open_turns ORDER BY started_at").all();
    return rows.map((row) => ({
      conversationId: String(row.conversation_id),
      runId: String(row.run_id),
      fromSeq: Number(row.from_seq),
      startedAt: Number(row.started_at),
      resumes: Number(row.resumes),
    }));
  }
}
