// The people who use this server and their devices (docs/multi-user.md §4.1). One owner, made when the server first
// starts, and members the owner invites with a pairing link bound to them. Everyone has a random id; the owner is a
// role. A device token belongs to one person; disabling a person drops all their devices.

import { createHash, randomBytes, randomInt } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { clientError } from "./client-errors.ts";
import { SHORT_CODES_OPEN } from "./pairing-code.ts";
import type { DevicePlatform } from "./protocol.ts";
import { SHORT_CODE_DIGITS } from "./shared/pairing-text.ts";

export type Role = "owner" | "member";
export type UserStatus = "invited" | "active" | "disabled";

export interface UserRow {
  readonly id: string;
  readonly name: string;
  readonly role: Role;
  readonly status: UserStatus;
  readonly createdAt: number;
}

export interface DeviceRow {
  readonly id: string;
  readonly name: string;
  readonly userId: string;
  readonly createdAt: number;
  readonly lastSeenAt: number | null;
  readonly revokedAt: number | null;
  /** What it said it was and how it reached the server when it last connected: the list shows it while it is away. */
  readonly lastPlatform: DevicePlatform | null;
  readonly lastLocal: boolean | null;
}

// A wrong code finds no row, so guessing is limited by the server's per-address rate limit and the code's 10 minutes.
export type PairingResult = { ok: true; device: DeviceRow; token: string } | { ok: false; reason: "unknown" | "expired" | "used" };
/** Pairing codes: 8 characters without look-alikes (0/O, 1/I/L). */
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
/**
 * Short codes: 6 digits to type instead of the link (src/pairing-code.ts). Nobody gets more than SHORT_CODE_TRIES guesses
 * at one, from however many addresses. A try says nothing about which code it is for, so it counts for every open one.
 */
const SHORT_CODE_TRIES = 5;
const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");

type UserSql = { id: string; name: string; role: Role; status: UserStatus; created_at: number };
type DeviceSql = {
  id: string;
  name: string;
  user_id: string;
  created_at: number;
  last_seen_at: number | null;
  revoked_at: number | null;
  last_platform: DevicePlatform | null;
  last_local: number | null;
};
const toUser = (row: UserSql): UserRow => ({
  id: row.id,
  name: row.name,
  role: row.role,
  status: row.status,
  createdAt: row.created_at,
});
const USER_COLUMNS = "id, name, role, status, created_at";
const toDevice = (row: DeviceSql): DeviceRow => ({
  id: row.id,
  name: row.name,
  userId: row.user_id,
  createdAt: row.created_at,
  lastSeenAt: row.last_seen_at,
  revokedAt: row.revoked_at,
  lastPlatform: row.last_platform,
  lastLocal: row.last_local === null ? null : row.last_local === 1,
});
const DEVICE_COLUMNS = "d.id, d.name, d.user_id, d.created_at, d.last_seen_at, d.revoked_at, d.last_platform, d.last_local";
/** A device counts while it is not revoked and its person is not disabled. */
const ACTIVE_DEVICE = "d.revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = d.user_id AND u.status = 'disabled')";

/** The people and their devices; the server's first start makes the owner. */
export function initAccounts(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER,
      revoked_at INTEGER,
      last_platform TEXT,
      last_local INTEGER
    );
    CREATE TABLE IF NOT EXISTS pairing_codes (
      code_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS short_codes (
      digits TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL,
      tries INTEGER NOT NULL DEFAULT 0
    );
  `);
  if (!db.prepare("SELECT 1 FROM users WHERE role = 'owner'").get()) {
    const id = newUserId();
    db.prepare("INSERT INTO users (id, name, role, status, created_at) VALUES (?, 'Owner', 'owner', 'active', ?)").run(id, Date.now());
  }
}

const newUserId = () => `u${randomBytes(4).toString("hex")}`;

export class Accounts {
  readonly #db: DatabaseSync;
  readonly #listeners = new Set<() => void>();

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Called after a person is added, renamed, paired for the first time, disabled or let back in. */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  listUsers(): UserRow[] {
    return (this.#db.prepare(`SELECT ${USER_COLUMNS} FROM users ORDER BY created_at`).all() as UserSql[]).map(toUser);
  }

  /** The one owner (made at the first start). */
  owner(): UserRow {
    return toUser(this.#db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE role = 'owner'`).get() as UserSql);
  }

  user(id: string): UserRow | undefined {
    const row = this.#db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(id) as UserSql | undefined;
    return row && toUser(row);
  }

  /** A member, invited until one of their devices pairs. */
  createMember(rawName: string): UserRow {
    const name = cleanName(rawName);
    const id = newUserId();
    this.#db.prepare("INSERT INTO users (id, name, role, status, created_at) VALUES (?, ?, 'member', 'invited', ?)").run(id, name, Date.now());
    this.#changed();
    return this.user(id) as UserRow;
  }

  renameUser(id: string, rawName: string): UserRow | undefined {
    this.#db.prepare("UPDATE users SET name = ? WHERE id = ?").run(cleanName(rawName), id);
    this.#changed();
    return this.user(id);
  }

  /** Disables a member (their devices stop working at once) or lets them back in. The owner is never disabled. */
  setUserStatus(id: string, status: "active" | "disabled"): UserRow | undefined {
    const user = this.user(id);
    if (!user || user.role === "owner") return undefined;
    // Back in: active once a device of theirs ever paired, otherwise still invited.
    const next = status === "disabled" ? "disabled" : this.#everPaired(id) ? "active" : "invited";
    this.#db.prepare("UPDATE users SET status = ? WHERE id = ?").run(next, id);
    if (status === "disabled") this.#endPairingCodes(id);
    this.#changed();
    return this.user(id);
  }

  #everPaired(userId: string): boolean {
    return Boolean(this.#db.prepare("SELECT 1 FROM devices WHERE user_id = ? LIMIT 1").get(userId));
  }

  #endPairingCodes(userId: string): void {
    this.#db.prepare("UPDATE pairing_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL").run(Date.now(), userId);
  }

  /** A one-time pairing code for `userId`, valid for `ttlMs`. Only its hash is stored. */
  createPairingCode(userId: string, ttlMs = 10 * 60_000): string {
    const user = this.user(userId);
    if (!user || user.status === "disabled") throw new Error("no such person, or disabled");
    const bytes = randomBytes(8);
    const code = [...bytes].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");
    this.#db.prepare("INSERT INTO pairing_codes (code_hash, expires_at, user_id) VALUES (?, ?, ?)").run(hash(code), Date.now() + ttlMs, userId);
    return code;
  }

  /**
   * An invite for `userId`: a pairing code (for the link) and a short code to type instead. Using either ends both, and
   * a new invite ends the one before it: whoever makes one again may have shown the last to the wrong person.
   */
  createInvite(userId: string, ttlMs: number): { code: string; shortCode: string } {
    this.#db.exec("BEGIN");
    try {
      this.#endPairingCodes(userId);
      const code = this.createPairingCode(userId, ttlMs);
      const shortCode = this.#createShortCode(userId, hash(code));
      this.#db.exec("COMMIT");
      return { code, shortCode };
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * A person has one short code at a time, and SHORT_CODES_OPEN are open in all: one more ends the digits of the oldest,
   * whose link still works. Kept in the clear, as the exchange needs it (src/cpace.ts), until it is used, replaced or
   * out of date: a hash of 6 digits would hide nothing.
   */
  #createShortCode(userId: string, codeHash: string): string {
    this.#db
      .prepare(`DELETE FROM short_codes WHERE code_hash NOT IN (SELECT code_hash FROM pairing_codes WHERE used_at IS NULL AND expires_at > ? AND user_id <> ?)`)
      .run(Date.now(), userId);
    this.#db.prepare("DELETE FROM short_codes WHERE rowid NOT IN (SELECT rowid FROM short_codes ORDER BY rowid DESC LIMIT ?)").run(SHORT_CODES_OPEN - 1);
    const taken = new Set((this.#db.prepare("SELECT digits FROM short_codes").all() as { digits: string }[]).map((row) => row.digits));
    let digits: string;
    do digits = String(randomInt(10 ** SHORT_CODE_DIGITS)).padStart(SHORT_CODE_DIGITS, "0");
    while (taken.has(digits));
    this.#db.prepare("INSERT INTO short_codes (digits, code_hash) VALUES (?, ?)").run(digits, codeHash);
    return digits;
  }

  /**
   * Counts one try at every short code that has some left and hands out what the exchange needs. `last`: it was the last
   * of one of them.
   */
  tryShortCodes(): { ok: true; codes: readonly { digits: string; codeHash: string }[]; last: boolean } | { ok: false; reason: "unknown" | "locked" } {
    const usable = "code_hash IN (SELECT code_hash FROM pairing_codes WHERE used_at IS NULL AND expires_at > ?)";
    // One statement: the tries of all of them are spent, or of none.
    const tried = this.#db
      .prepare(`UPDATE short_codes SET tries = tries + 1 WHERE tries < ? AND ${usable} RETURNING digits, code_hash, tries`)
      .all(SHORT_CODE_TRIES, Date.now()) as { digits: string; code_hash: string; tries: number }[];
    if (tried.length === 0) {
      const locked = this.#db.prepare(`SELECT 1 FROM short_codes WHERE ${usable}`).get(Date.now());
      return { ok: false, reason: locked ? "locked" : "unknown" };
    }
    return {
      ok: true,
      codes: tried.map((row) => ({ digits: row.digits, codeHash: row.code_hash })),
      last: tried.some((row) => row.tries >= SHORT_CODE_TRIES),
    };
  }

  /** Whether some short code can still be used. */
  shortCodesOpen(): boolean {
    return Boolean(
      this.#db
        .prepare(
          `SELECT 1 FROM short_codes s JOIN pairing_codes p ON p.code_hash = s.code_hash
            WHERE p.used_at IS NULL AND p.expires_at > ? AND s.tries < ? LIMIT 1`,
        )
        .get(Date.now(), SHORT_CODE_TRIES),
    );
  }

  /** Redeems a pairing code for a new device token of the code's person (returned once; only its hash is kept). */
  redeemPairingCode(attempted: string, deviceName: string): PairingResult {
    return this.redeemCodeHash(hash(attempted.trim().toUpperCase()), deviceName);
  }

  /** The same for the code a finished short code exchange stood for (`tryShortCodes`). */
  redeemCodeHash(codeHash: string, deviceName: string): PairingResult {
    const now = Date.now();
    const row = this.#db.prepare("SELECT code_hash, expires_at, used_at, user_id FROM pairing_codes WHERE code_hash = ?").get(codeHash) as
      | { code_hash: string; expires_at: number; used_at: number | null; user_id: string }
      | undefined;
    if (!row) return { ok: false, reason: "unknown" };
    if (row.used_at) return { ok: false, reason: "used" };
    if (row.expires_at <= now) return { ok: false, reason: "expired" };
    const user = this.user(row.user_id);
    if (!user || user.status === "disabled") return { ok: false, reason: "unknown" };
    this.#db.exec("BEGIN");
    try {
      this.#db.prepare("UPDATE pairing_codes SET used_at = ? WHERE code_hash = ?").run(now, row.code_hash);
      this.#db.prepare("DELETE FROM short_codes WHERE code_hash = ?").run(row.code_hash);
      const paired = this.#insertDevice(deviceName, user.id, now);
      if (user.status === "invited") this.#db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(user.id);
      this.#db.exec("COMMIT");
      if (user.status === "invited") this.#changed();
      return { ok: true, ...paired };
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** A new device of the owner directly (loopback `pair_local`: whoever can read the 0600 local secret owns this Mac). */
  registerDevice(deviceName: string): { device: DeviceRow; token: string } {
    return this.#insertDevice(deviceName, this.owner().id, Date.now());
  }

  #insertDevice(deviceName: string, userId: string, now: number): { device: DeviceRow; token: string } {
    const token = randomBytes(32).toString("base64url");
    const device: DeviceRow = {
      id: randomBytes(6).toString("hex"),
      name: deviceName.slice(0, 80) || "device",
      userId,
      createdAt: now,
      lastSeenAt: null,
      revokedAt: null,
      lastPlatform: null,
      lastLocal: null,
    };
    this.#db
      .prepare("INSERT INTO devices (id, name, token_hash, created_at, user_id) VALUES (?, ?, ?, ?, ?)")
      .run(device.id, device.name, hash(token), now, userId);
    return { device, token };
  }

  /** The device a token belongs to while it counts (not revoked, its person not disabled). Marks it seen (throttled). */
  deviceByToken(token: string): DeviceRow | undefined {
    const row = this.#db.prepare(`SELECT ${DEVICE_COLUMNS} FROM devices d WHERE d.token_hash = ? AND ${ACTIVE_DEVICE}`).get(hash(token)) as
      | DeviceSql
      | undefined;
    if (!row) return undefined;
    const now = Date.now();
    if (!row.last_seen_at || now - row.last_seen_at >= 60_000) this.#db.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").run(now, row.id);
    return toDevice(row);
  }

  /** A connection of the device just ended: it was active until now. */
  markSeen(id: string, at = Date.now()): void {
    this.#db.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").run(at, id);
  }

  /** Remembers how a device connected (its platform, and whether from the server's own Mac) for when it is offline. */
  noteConnection(id: string, platform: string, isLocal: boolean): void {
    this.#db.prepare("UPDATE devices SET last_platform = ?, last_local = ? WHERE id = ?").run(platform, isLocal ? 1 : 0, id);
  }

  /** Devices, all of them or one person's. */
  listDevices(userId?: string): DeviceRow[] {
    const rows = userId
      ? this.#db.prepare(`SELECT ${DEVICE_COLUMNS} FROM devices d WHERE d.user_id = ? ORDER BY d.created_at`).all(userId)
      : this.#db.prepare(`SELECT ${DEVICE_COLUMNS} FROM devices d ORDER BY d.created_at`).all();
    return (rows as DeviceSql[]).map(toDevice);
  }

  renameDevice(id: string, rawName: string): DeviceRow | undefined {
    const name = rawName.trim().slice(0, 80);
    if (!name) return undefined;
    if (Number(this.#db.prepare("UPDATE devices SET name = ? WHERE id = ? AND revoked_at IS NULL").run(name, id).changes) === 0) return undefined;
    const row = this.#db.prepare(`SELECT ${DEVICE_COLUMNS} FROM devices d WHERE d.id = ?`).get(id) as DeviceSql | undefined;
    return row && toDevice(row);
  }

  revokeDevice(id: string): boolean {
    return this.#db.prepare("UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(Date.now(), id).changes > 0;
  }

  isDeviceActive(id: string): boolean {
    return Boolean(this.#db.prepare(`SELECT 1 FROM devices d WHERE d.id = ? AND ${ACTIVE_DEVICE}`).get(id));
  }

  /** Ids among `ids` that no longer count: revoked, or their person disabled (the server polls this to drop sockets). */
  revokedAmong(ids: readonly string[]): string[] {
    if (ids.length === 0) return [];
    const rows = this.#db.prepare(`SELECT d.id FROM devices d WHERE d.id IN (${ids.map(() => "?").join(",")}) AND NOT (${ACTIVE_DEVICE})`).all(...ids) as {
      id: string;
    }[];
    return rows.map((row) => row.id);
  }
}

function cleanName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ").slice(0, 40);
  if (!name) throw clientError("The name cannot be empty", "名字不能为空");
  return name;
}
