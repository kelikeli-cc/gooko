// SQLite metadata store for registered iOS push devices (no plaintext keys or push tokens live here; those are
// sealed in `server/secrets.vault.json`), and for the notices waiting to be told (src/push/ledger.ts). Every active
// dispatch query joins `devices` and `users` so revoked devices and disabled members never receive notifications even
// when revoked out-of-process via CLI.
import type { DatabaseSync } from "node:sqlite";

export type PushMode = "direct" | "relay";
export type ApnsEnvironment = "production" | "sandbox";

export interface PushRegistrationRow {
  readonly deviceId: string;
  readonly userId: string;
  readonly mode: PushMode;
  readonly environment: ApnsEnvironment;
  readonly topic: string;
  readonly relayUrl: string | null;
  readonly keyVersion: number;
  readonly tokenHash: string;
  readonly expiresAt: number | null;
  readonly consecutiveFailures: number;
  readonly backoffUntil: number | null;
  readonly lastError: string | null;
  readonly disabledAt: number | null;
  readonly updatedAt: number;
}

type SqlRow = {
  device_id: string;
  user_id: string;
  mode: PushMode;
  environment: ApnsEnvironment;
  topic: string;
  relay_url: string | null;
  key_version: number;
  token_hash: string;
  expires_at: number | null;
  consecutive_failures: number;
  backoff_until: number | null;
  last_error: string | null;
  disabled_at: number | null;
  updated_at: number;
};

const toRow = (row: SqlRow): PushRegistrationRow => ({
  deviceId: row.device_id,
  userId: row.user_id,
  mode: row.mode,
  environment: row.environment,
  topic: row.topic,
  relayUrl: row.relay_url,
  keyVersion: row.key_version,
  tokenHash: row.token_hash,
  expiresAt: row.expires_at,
  consecutiveFailures: row.consecutive_failures,
  backoffUntil: row.backoff_until,
  lastError: row.last_error,
  disabledAt: row.disabled_at,
  updatedAt: row.updated_at,
});

export interface UpsertPushRegistration {
  readonly deviceId: string;
  readonly userId: string;
  readonly mode: PushMode;
  readonly environment: ApnsEnvironment;
  readonly topic: string;
  readonly relayUrl?: string | null;
  readonly keyVersion: number;
  readonly tokenHash: string;
  readonly expiresAt?: number | null;
  readonly now?: number;
}

/** A notice as stored: its key, and the rest as JSON (src/push/ledger.ts reads and writes it). */
export interface PushNoticeRow {
  readonly userId: string;
  readonly conversationId: string;
  readonly json: string;
}

export class PushStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS push_registrations (
        device_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        environment TEXT NOT NULL,
        topic TEXT NOT NULL,
        relay_url TEXT,
        key_version INTEGER NOT NULL DEFAULT 1,
        token_hash TEXT NOT NULL,
        expires_at INTEGER,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        backoff_until INTEGER,
        last_error TEXT,
        disabled_at INTEGER,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_push_registrations_user ON push_registrations(user_id);
      -- The queue of pushes waiting for a desktop, before the notices: what was still in it is dropped with it (the
      -- next event of each conversation raises its notice). No migration: the release before this one recreates the
      -- table and runs on this database, so an update that rolls back still starts (src/update/engine.ts).
      DROP TABLE IF EXISTS deferred_pushes;
      CREATE TABLE IF NOT EXISTS push_notices (
        user_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        notice_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, conversation_id)
      );
    `);
  }

  upsert(input: UpsertPushRegistration): PushRegistrationRow {
    const now = input.now ?? Date.now();
    this.#db
      .prepare(`
        INSERT INTO push_registrations (
          device_id, user_id, mode, environment, topic, relay_url, key_version,
          token_hash, expires_at, consecutive_failures, backoff_until, last_error, disabled_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?)
        ON CONFLICT(device_id) DO UPDATE SET
          user_id = excluded.user_id,
          mode = excluded.mode,
          environment = excluded.environment,
          topic = excluded.topic,
          relay_url = excluded.relay_url,
          key_version = excluded.key_version,
          token_hash = excluded.token_hash,
          expires_at = excluded.expires_at,
          consecutive_failures = 0,
          backoff_until = NULL,
          last_error = NULL,
          disabled_at = NULL,
          updated_at = excluded.updated_at
      `)
      .run(
        input.deviceId,
        input.userId,
        input.mode,
        input.environment,
        input.topic,
        input.relayUrl ?? null,
        input.keyVersion,
        input.tokenHash,
        input.expiresAt ?? null,
        now,
      );
    return this.get(input.deviceId)!;
  }

  get(deviceId: string): PushRegistrationRow | undefined {
    const row = this.#db.prepare("SELECT * FROM push_registrations WHERE device_id = ?").get(deviceId) as SqlRow | undefined;
    return row ? toRow(row) : undefined;
  }

  /** Active registrations for one person: excludes revoked devices, disabled users and disabled registrations. */
  activeForUser(userId: string): PushRegistrationRow[] {
    const rows = this.#db
      .prepare(`
        SELECT p.*
        FROM push_registrations p
        JOIN devices d ON d.id = p.device_id
        JOIN users u ON u.id = p.user_id
        WHERE p.user_id = ?
          AND d.user_id = p.user_id
          AND d.revoked_at IS NULL
          AND u.status = 'active'
          AND p.disabled_at IS NULL
        ORDER BY p.updated_at DESC
      `)
      .all(userId) as SqlRow[];
    return rows.map(toRow);
  }

  delete(deviceId: string): boolean {
    return this.#db.prepare("DELETE FROM push_registrations WHERE device_id = ?").run(deviceId).changes > 0;
  }

  deleteForUser(userId: string): string[] {
    const rows = this.#db.prepare("SELECT device_id FROM push_registrations WHERE user_id = ?").all(userId) as { device_id: string }[];
    this.#db.prepare("DELETE FROM push_registrations WHERE user_id = ?").run(userId);
    return rows.map((r) => r.device_id);
  }

  /** Removes rows whose device was revoked or whose user was disabled; returns the removed device ids. */
  pruneInactive(): string[] {
    const rows = this.#db
      .prepare(`
        SELECT p.device_id
        FROM push_registrations p
        LEFT JOIN devices d ON d.id = p.device_id
        LEFT JOIN users u ON u.id = p.user_id
        WHERE d.id IS NULL OR d.revoked_at IS NOT NULL OR u.id IS NULL OR u.status != 'active'
      `)
      .all() as { device_id: string }[];
    if (!rows.length) return [];
    const del = this.#db.prepare("DELETE FROM push_registrations WHERE device_id = ?");
    for (const row of rows) del.run(row.device_id);
    return rows.map((r) => r.device_id);
  }

  allDeviceIds(): Set<string> {
    const rows = this.#db.prepare("SELECT device_id FROM push_registrations").all() as { device_id: string }[];
    return new Set(rows.map((r) => r.device_id));
  }

  recordSuccess(deviceId: string, now = Date.now()): void {
    this.#db
      .prepare("UPDATE push_registrations SET consecutive_failures = 0, backoff_until = NULL, last_error = NULL, updated_at = ? WHERE device_id = ?")
      .run(now, deviceId);
  }

  recordFailure(deviceId: string, error: string, backoffUntil: number | null, now = Date.now()): void {
    this.#db
      .prepare(
        "UPDATE push_registrations SET consecutive_failures = consecutive_failures + 1, backoff_until = ?, last_error = ?, updated_at = ? WHERE device_id = ?",
      )
      .run(backoffUntil, error.slice(0, 300), now, deviceId);
  }

  disable(deviceId: string, error: string, now = Date.now()): void {
    this.#db
      .prepare("UPDATE push_registrations SET disabled_at = ?, last_error = ?, backoff_until = NULL, updated_at = ? WHERE device_id = ?")
      .run(now, error.slice(0, 300), now, deviceId);
  }

  upsertNotice(row: PushNoticeRow, now = Date.now()): void {
    this.#db
      .prepare(`
        INSERT INTO push_notices (user_id, conversation_id, notice_json, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id, conversation_id) DO UPDATE SET
          notice_json = excluded.notice_json,
          updated_at = excluded.updated_at
      `)
      .run(row.userId, row.conversationId, row.json, now);
  }

  getNotice(userId: string, conversationId: string): PushNoticeRow | undefined {
    const row = this.#db.prepare("SELECT notice_json FROM push_notices WHERE user_id = ? AND conversation_id = ?").get(userId, conversationId) as
      | { notice_json: string }
      | undefined;
    return row ? { userId, conversationId, json: row.notice_json } : undefined;
  }

  /** One person's notices, or everyone's. */
  listNotices(userId?: string): PushNoticeRow[] {
    const rows = (
      userId === undefined
        ? this.#db.prepare("SELECT user_id, conversation_id, notice_json FROM push_notices ORDER BY updated_at ASC").all()
        : this.#db.prepare("SELECT user_id, conversation_id, notice_json FROM push_notices WHERE user_id = ? ORDER BY updated_at ASC").all(userId)
    ) as { user_id: string; conversation_id: string; notice_json: string }[];
    return rows.map((row) => ({ userId: row.user_id, conversationId: row.conversation_id, json: row.notice_json }));
  }

  deleteNotice(userId: string, conversationId: string): void {
    this.#db.prepare("DELETE FROM push_notices WHERE user_id = ? AND conversation_id = ?").run(userId, conversationId);
  }

  deleteNoticesForUser(userId: string): void {
    this.#db.prepare("DELETE FROM push_notices WHERE user_id = ?").run(userId);
  }
}
