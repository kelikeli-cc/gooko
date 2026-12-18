// End-to-end encryption for iOS APNs payloads.
// Every notification's title, body, conversationId and senderId are sealed with a per-device AES-256-GCM key
// generated on iOS and sealed in Gooko's server vault; Apple APNs and any future relay see only ciphertext and a
// localized fallback key.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { clientError } from "../client-errors.ts";

export const PUSH_PROTOCOL_VERSION = 1;
export const PUSH_KEY_BYTES = 32;
export const PUSH_NONCE_BYTES = 12;
export const PUSH_TAG_BYTES = 16;
/** Conservative ceiling under APNs's 4096-byte payload limit. */
export const MAX_APNS_PAYLOAD_BYTES = 3800;

export type PushNotificationKind = "reply" | "routine" | "ask_user";

/**
 * How loud a notification is, on every device alike: `passive` (quiet hours: silent, into the list), `active` (the
 * default: a sound) or `time-sensitive` (an emergency an agent marked: a sound in quiet hours too, and through Focus on
 * an iPhone that allows it). Never where it goes (src/push/routing.ts).
 */
export type AlertLevel = "passive" | "active" | "time-sensitive";

export interface PushPlaintextPayload {
  readonly v: 1;
  readonly title: string;
  readonly body: string;
  readonly conversationId: string;
  readonly senderId: string;
  readonly kind: PushNotificationKind;
}

export interface EncryptedApnsPayload {
  readonly aps: {
    readonly alert: { readonly "loc-key": "push.fallback.body" };
    readonly "mutable-content": 1;
    readonly sound?: "default";
    readonly "interruption-level"?: "passive" | "time-sensitive";
    readonly badge?: number;
  };
  readonly v: 1;
  readonly kv: number;
  readonly enc: string;
}

/** Plaintext payload inside an encrypted silent background push (`apns-push-type: background`). */
export interface PushSyncPayload {
  readonly v: 1;
  readonly action: "sync";
  readonly clearConversationIds: readonly string[];
  readonly badge: number;
  readonly sentAt?: number;
}

export interface EncryptedSilentSyncPayload {
  readonly aps: { readonly "content-available": 1 };
  readonly v: 1;
  readonly kv: number;
  readonly sync: string;
}

/** Deterministic AAD shared byte-for-byte with GookoPushShared on iOS. */
export function pushAad(kv: number, deviceId: string): Buffer {
  return Buffer.from(`gooko-push:v1:${kv}:${deviceId}`, "utf8");
}

/** Keyed collapse id so APNs / relays cannot correlate or precompute low-entropy conversation ids. */
export function collapseIdFor(pushKey: Buffer, conversationId: string): string {
  return createHmac("sha256", pushKey).update(`gooko-collapse-v1:${conversationId}`).digest("hex").slice(0, 32);
}

/** Stable non-secret digest of an APNs or relay token for idempotent change detection. */
export function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 32);
}

/** Validates a 32-byte base64-encoded AES-256-GCM push key. */
export function decodePushKey(base64: string): Buffer {
  const trimmed = base64.trim();
  const buf = Buffer.from(trimmed, "base64");
  if (buf.length !== PUSH_KEY_BYTES || buf.toString("base64") !== trimmed) {
    throw clientError("pushKeyBase64 must be a 32-byte base64 key", "推送加密密钥格式无效（需要 32 字节 base64）");
  }
  return buf;
}

/** Encrypts arbitrary JSON payload into `base64(nonce12 || ciphertext || tag16)` bound to `(kv, deviceId)`. */
function encryptPushJson(key: Buffer, deviceId: string, kv: number, value: unknown, nonce: Buffer = randomBytes(PUSH_NONCE_BYTES)): string {
  if (key.length !== PUSH_KEY_BYTES) throw new Error("push key must be 32 bytes");
  if (nonce.length !== PUSH_NONCE_BYTES) throw new Error("push nonce must be 12 bytes");
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: PUSH_TAG_BYTES });
  cipher.setAAD(pushAad(kv, deviceId));
  const plain = Buffer.from(JSON.stringify(value), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  plain.fill(0);
  const tag = cipher.getAuthTag();
  return Buffer.concat([nonce, ciphertext, tag]).toString("base64");
}

function decryptPushJson<T>(key: Buffer, deviceId: string, kv: number, encBase64: string): T {
  const combined = Buffer.from(encBase64, "base64");
  if (combined.length < PUSH_NONCE_BYTES + PUSH_TAG_BYTES + 2) {
    throw new Error("encrypted push payload is too short");
  }
  const nonce = combined.subarray(0, PUSH_NONCE_BYTES);
  const tag = combined.subarray(combined.length - PUSH_TAG_BYTES);
  const ciphertext = combined.subarray(PUSH_NONCE_BYTES, combined.length - PUSH_TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: PUSH_TAG_BYTES });
  decipher.setAAD(pushAad(kv, deviceId));
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  return JSON.parse(plain) as T;
}

/** Encrypts `plaintext` into `base64(nonce12 || ciphertext || tag16)` bound to `(kv, deviceId)`. */
export function encryptPushPayload(
  key: Buffer,
  deviceId: string,
  kv: number,
  plaintext: PushPlaintextPayload,
  nonce: Buffer = randomBytes(PUSH_NONCE_BYTES),
): string {
  return encryptPushJson(key, deviceId, kv, plaintext, nonce);
}

/** Decrypts a `base64(nonce12 || ciphertext || tag16)` blob (used by unit tests and round-trip checks). */
export function decryptPushPayload(key: Buffer, deviceId: string, kv: number, encBase64: string): PushPlaintextPayload {
  return decryptPushJson<PushPlaintextPayload>(key, deviceId, kv, encBase64);
}

/** Decrypts a silent background sync payload (`sync` field). */
export function decryptPushSyncPayload(key: Buffer, deviceId: string, kv: number, syncBase64: string): PushSyncPayload {
  return decryptPushJson<PushSyncPayload>(key, deviceId, kv, syncBase64);
}

/** Builds an encrypted APNs silent background push to clear read notifications and sync the iOS badge. */
export function buildEncryptedSilentSyncEnvelope(options: {
  readonly key: Buffer;
  readonly deviceId: string;
  readonly kv: number;
  readonly clearConversationIds: readonly string[];
  readonly badge: number;
  readonly sentAt?: number;
  readonly nonce?: Buffer;
}): { readonly envelope: EncryptedSilentSyncPayload; readonly json: string; readonly collapseId: string } {
  let ids = [...new Set(options.clearConversationIds.filter((id) => id.trim().length > 0))].slice(0, 20);
  const badge = Math.max(0, Math.floor(options.badge));
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const plain: PushSyncPayload = {
      v: PUSH_PROTOCOL_VERSION,
      action: "sync",
      clearConversationIds: ids,
      badge,
      ...(options.sentAt !== undefined ? { sentAt: Math.floor(options.sentAt) } : {}),
    };
    const sync = encryptPushJson(options.key, options.deviceId, options.kv, plain, options.nonce);
    const envelope: EncryptedSilentSyncPayload = {
      aps: { "content-available": 1 },
      v: PUSH_PROTOCOL_VERSION,
      kv: options.kv,
      sync,
    };
    const json = JSON.stringify(envelope);
    if (Buffer.byteLength(json, "utf8") <= MAX_APNS_PAYLOAD_BYTES || ids.length === 0) {
      return { envelope, json, collapseId: collapseIdFor(options.key, "__sync__") };
    }
    ids = ids.slice(0, Math.floor(ids.length / 2));
  }
  throw new Error("encrypted silent sync payload exceeds 3800 bytes");
}

/** Truncates `text` to fit within `maxBytes` UTF-8 bytes without splitting surrogate pairs or leaving lone surrogates. */
export function truncateUtf8(text: string, maxBytes: number): string {
  const safe = text.toWellFormed();
  if (Buffer.byteLength(safe, "utf8") <= maxBytes) return safe;
  if (maxBytes <= 3) return "";
  const ellipsis = "…";
  const limit = maxBytes - Buffer.byteLength(ellipsis, "utf8");
  let bytes = 0;
  let out = "";
  for (const ch of safe) {
    const len = Buffer.byteLength(ch, "utf8");
    if (bytes + len > limit) break;
    out += ch;
    bytes += len;
  }
  return `${out.trimEnd()}${ellipsis}`;
}

const NOTIFICATION_TITLE_BYTES = 120;
const NOTIFICATION_BODY_BYTES = 600;

/** A notification's title and body as shown, on a phone and on a desktop alike: one line each, cut to a preview's length. */
export function notificationWords(title: string, body: string): { readonly title: string; readonly body: string } {
  return {
    title: truncateUtf8(title.replace(/\s+/g, " ").trim() || "Gooko", NOTIFICATION_TITLE_BYTES),
    body: truncateUtf8(body.replace(/\s+/g, " ").trim(), NOTIFICATION_BODY_BYTES),
  };
}

/**
 * Builds an encrypted APNs JSON envelope guaranteed to stay within `MAX_APNS_PAYLOAD_BYTES`.
 * Trims `body` (and if needed `title`) on UTF-8 boundaries before encrypting.
 */
export function buildEncryptedApnsEnvelope(options: {
  readonly key: Buffer;
  readonly deviceId: string;
  readonly kv: number;
  readonly payload: Omit<PushPlaintextPayload, "v">;
  readonly badge?: number;
  readonly level?: AlertLevel;
  readonly nonce?: Buffer;
}): { readonly envelope: EncryptedApnsPayload; readonly json: string; readonly collapseId: string } {
  const { title: cleanTitle, body: cleanBody } = notificationWords(options.payload.title, options.payload.body);
  let bodyLimit = NOTIFICATION_BODY_BYTES;
  let body = cleanBody;

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const plain: PushPlaintextPayload = {
      v: PUSH_PROTOCOL_VERSION,
      title: cleanTitle,
      body,
      conversationId: options.payload.conversationId,
      senderId: options.payload.senderId,
      kind: options.payload.kind,
    };
    const enc = encryptPushPayload(options.key, options.deviceId, options.kv, plain, options.nonce);
    const envelope: EncryptedApnsPayload = {
      aps: {
        alert: { "loc-key": "push.fallback.body" },
        "mutable-content": 1,
        ...(options.level === "passive" ? { "interruption-level": "passive" as const } : { sound: "default" as const }),
        ...(options.level === "time-sensitive" ? { "interruption-level": "time-sensitive" as const } : {}),
        ...(options.badge !== undefined ? { badge: Math.max(0, Math.floor(options.badge)) } : {}),
      },
      v: PUSH_PROTOCOL_VERSION,
      kv: options.kv,
      enc,
    };
    const json = JSON.stringify(envelope);
    if (Buffer.byteLength(json, "utf8") <= MAX_APNS_PAYLOAD_BYTES) {
      // An emergency has its own: a quieter push of the same conversation after it never replaces or coalesces it.
      const collapseKey = options.level === "time-sensitive" ? `${options.payload.conversationId}:time-sensitive` : options.payload.conversationId;
      return { envelope, json, collapseId: collapseIdFor(options.key, collapseKey) };
    }
    bodyLimit = Math.max(0, Math.floor(bodyLimit / 2) - 20);
    body = truncateUtf8(body, bodyLimit);
  }
  throw new Error("encrypted APNs payload exceeds 3800 bytes even after truncation");
}
