// Property-based tests for end-to-end encrypted iOS APNs push crypto and envelope bounds (src/push/crypto.ts).
import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import {
  type AlertLevel,
  buildEncryptedApnsEnvelope,
  buildEncryptedSilentSyncEnvelope,
  collapseIdFor,
  decodePushKey,
  decryptPushPayload,
  decryptPushSyncPayload,
  encryptPushPayload,
  MAX_APNS_PAYLOAD_BYTES,
  PUSH_KEY_BYTES,
  PUSH_NONCE_BYTES,
  type PushNotificationKind,
  type PushPlaintextPayload,
  truncateUtf8,
} from "../src/push/crypto.ts";

const keyGen = gen.bytes({ minLength: PUSH_KEY_BYTES, maxLength: PUSH_KEY_BYTES }).map((u8) => Buffer.from(u8));
const nonceGen = gen.bytes({ minLength: PUSH_NONCE_BYTES, maxLength: PUSH_NONCE_BYTES }).map((u8) => Buffer.from(u8));
const kindGen = gen.constantFrom<PushNotificationKind>("reply", "routine", "ask_user");
const levelGen = gen.constantFrom<AlertLevel>("passive", "active", "time-sensitive");
const idGen = gen.string({ minLength: 1, maxLength: 32, charset: "ascii" });
const kvGen = gen.int(1, 10);

propTest(
  "encryptPushPayload / decryptPushPayload round-trips arbitrary Unicode payloads and rejects tampered AAD or ciphertext",
  property(
    keyGen,
    nonceGen,
    idGen,
    kvGen,
    gen.record({
      title: gen.string({ minLength: 0, maxLength: 80, charset: "unicode" }),
      body: gen.string({ minLength: 0, maxLength: 160, charset: "unicode" }),
      conversationId: idGen,
      senderId: idGen,
      kind: kindGen,
    }),
    (key, nonce, deviceId, kv, body) => {
      const payload: PushPlaintextPayload = { v: 1, ...body };
      const enc = encryptPushPayload(key, deviceId, kv, payload, nonce);
      const decoded = decryptPushPayload(key, deviceId, kv, enc);
      assert.deepEqual(decoded, payload);

      // Wrong key version or deviceId (AAD mismatch) must always fail authentication.
      assert.throws(() => decryptPushPayload(key, deviceId, kv + 1, enc));
      assert.throws(() => decryptPushPayload(key, `${deviceId}-other`, kv, enc));

      // Flipping a single bit anywhere in nonce/ciphertext/tag must fail decryption.
      const raw = Buffer.from(enc, "base64");
      const flipped = Buffer.from(raw);
      flipped[flipped.length - 1] = (flipped[flipped.length - 1]! ^ 0x01) & 0xff;
      assert.throws(() => decryptPushPayload(key, deviceId, kv, flipped.toString("base64")));
    },
  ),
);

propTest(
  "buildEncryptedApnsEnvelope always fits within MAX_APNS_PAYLOAD_BYTES and isolates time-sensitive collapseIds",
  property(
    keyGen,
    nonceGen,
    idGen,
    kvGen,
    levelGen,
    gen.int(0, 999),
    gen.string({ minLength: 0, maxLength: 400, charset: "unicode" }),
    gen.string({ minLength: 0, maxLength: 1200, charset: "unicode" }),
    idGen,
    kindGen,
    (key, nonce, deviceId, kv, level, badge, title, body, conversationId, kind) => {
      const built = buildEncryptedApnsEnvelope({
        key,
        deviceId,
        kv,
        payload: { title, body, conversationId, senderId: "main", kind },
        badge,
        level,
        nonce,
      });
      assert.ok(Buffer.byteLength(built.json, "utf8") <= MAX_APNS_PAYLOAD_BYTES, `envelope exceeded ${MAX_APNS_PAYLOAD_BYTES} bytes`);
      const decrypted = decryptPushPayload(key, deviceId, kv, built.envelope.enc);
      assert.equal(decrypted.conversationId, conversationId);
      assert.equal(decrypted.kind, kind);

      const normalCollapse = collapseIdFor(key, conversationId);
      const urgentCollapse = collapseIdFor(key, `${conversationId}:time-sensitive`);
      assert.notEqual(normalCollapse, urgentCollapse);
      assert.equal(built.collapseId, level === "time-sensitive" ? urgentCollapse : normalCollapse);
    },
  ),
);

propTest(
  "buildEncryptedSilentSyncEnvelope stays within MAX_APNS_PAYLOAD_BYTES and deduplicates conversation IDs",
  property(
    keyGen,
    nonceGen,
    idGen,
    kvGen,
    gen.array(gen.string({ minLength: 0, maxLength: 80, charset: "ascii" }), { minLength: 0, maxLength: 40 }),
    gen.int(-5, 500),
    (key, nonce, deviceId, kv, clearConversationIds, badge) => {
      const built = buildEncryptedSilentSyncEnvelope({ key, deviceId, kv, clearConversationIds, badge, nonce });
      assert.ok(Buffer.byteLength(built.json, "utf8") <= MAX_APNS_PAYLOAD_BYTES);
      const decrypted = decryptPushSyncPayload(key, deviceId, kv, built.envelope.sync);
      assert.equal(decrypted.action, "sync");
      assert.equal(decrypted.badge, Math.max(0, Math.floor(badge)));
      assert.equal(new Set(decrypted.clearConversationIds).size, decrypted.clearConversationIds.length);
      assert.ok(decrypted.clearConversationIds.length <= 20);
    },
  ),
);

propTest(
  "truncateUtf8 respects byte ceiling and never produces lone surrogates",
  property(gen.wtf16String({ minLength: 0, maxLength: 120 }), gen.int(0, 120), (text, maxBytes) => {
    const out = truncateUtf8(text, maxBytes);
    assert.ok(Buffer.byteLength(out, "utf8") <= maxBytes, `UTF-8 byte length ${Buffer.byteLength(out, "utf8")} > ${maxBytes}`);
    assert.equal(out, out.toWellFormed(), "truncateUtf8 must emit well-formed UTF-16");
  }),
);

propTest(
  "decodePushKey accepts exact 32-byte base64 keys and rejects wrong lengths",
  property(gen.bytes({ minLength: 0, maxLength: 48 }), (raw) => {
    const b64 = Buffer.from(raw).toString("base64");
    if (raw.length === PUSH_KEY_BYTES) {
      assert.deepEqual(decodePushKey(b64), Buffer.from(raw));
    } else {
      assert.throws(() => decodePushKey(b64));
    }
  }),
);
