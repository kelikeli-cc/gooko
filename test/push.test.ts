import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gookoHome, prepareHome } from "../src/home.ts";
import { HostActivity } from "../src/host-activity.ts";
import { classifyApnsResponse, type PushDispatchMessage, type PushSendResult, type PushTransport, signApnsJwt } from "../src/push/apns.ts";
import {
  buildEncryptedApnsEnvelope,
  buildEncryptedSilentSyncEnvelope,
  collapseIdFor,
  decryptPushPayload,
  decryptPushSyncPayload,
  encryptPushPayload,
  MAX_APNS_PAYLOAD_BYTES,
  pushAad,
  tokenHash,
} from "../src/push/crypto.ts";
import { APNS_P8_SECRET, type ClientPresenceSnapshot, PushService, pushKeySecret, pushTokenSecret } from "../src/push/service.ts";
import { applyClientStateParams, resolveInitialPresence, snapshotPresenceForUser } from "../src/push/triggers.ts";
import { savePersonSettings } from "../src/settings.ts";
import { Store } from "../src/store.ts";
import { rotateVaultKey } from "../src/vault/cli.ts";
import { EnvelopeVault, VaultKey } from "../src/vault/envelope.ts";
import { memoryKeyStore } from "../src/vault/master-key.ts";
import { vaultStatus } from "../src/vault/status.ts";
import { SecretVaults } from "../src/vault/vaults.ts";

function makeTempEnv() {
  const dir = mkdtempSync(join(tmpdir(), "gooko-push-test-"));
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = new Store(join(home.root, "server", "app.sqlite"));
  const keyStore = memoryKeyStore();
  const vaultKey = new VaultKey(home.root, keyStore);
  const vaults = new SecretVaults(home, store, vaultKey);
  return {
    dir,
    home,
    store,
    keyStore,
    vaultKey,
    vaults,
    cleanup: () => {
      vaults.dispose();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function makeEcP256Pem(): { privateKeyPem: string; publicKeyPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    publicKeyPem: publicKey.export({ format: "pem", type: "spki" }).toString(),
  };
}

test("server-scoped vault is isolated from user vaults and participates in key rotation", () => {
  const env = makeTempEnv();
  try {
    const owner = env.store.accounts.owner();
    const userVault = new EnvelopeVault({ root: env.home.root, userId: owner.id, key: env.vaultKey });
    const serverVault = env.vaults.server();

    userVault.set("USER_TOKEN", "user-secret");
    serverVault.set(APNS_P8_SECRET, "server-apns-secret");

    assert.equal(userVault.get(APNS_P8_SECRET), undefined);
    assert.equal(serverVault.get("USER_TOKEN"), undefined);
    assert.equal(serverVault.get(APNS_P8_SECRET), "server-apns-secret");

    const beforeStatus = vaultStatus(env.home.root, env.keyStore);
    assert.equal(beforeStatus.server?.sealed, 1);
    assert.equal(beforeStatus.server?.keyVersion, 1);

    const rot = rotateVaultKey(env.home.root, env.keyStore);
    assert.equal(rot.from, 1);
    assert.equal(rot.to, 2);
    assert.equal(rot.files, 2);

    const freshKey = new VaultKey(env.home.root, env.keyStore);
    try {
      const reopenedServer = new EnvelopeVault({ root: env.home.root, userId: "server", scope: "server", key: freshKey });
      const reopenedUser = new EnvelopeVault({ root: env.home.root, userId: owner.id, key: freshKey });
      assert.equal(reopenedServer.get(APNS_P8_SECRET), "server-apns-secret");
      assert.equal(reopenedUser.get("USER_TOKEN"), "user-secret");
    } finally {
      freshKey.dispose();
    }
  } finally {
    env.cleanup();
  }
});

test("push AES-256-GCM round-trip, AAD binding, UTF-8 byte budget and deterministic vector", () => {
  // Deterministic vector verified identically on iOS in GookoTests.
  const key = Buffer.from("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex");
  const nonce = Buffer.from("a0a1a2a3a4a5a6a7a8a9aaab", "hex");
  const deviceId = "dev_test_1";
  const kv = 1;
  const plain = {
    v: 1 as const,
    title: "Gooko",
    body: "Hello 你好 🚀",
    conversationId: "main_u1",
    senderId: "main",
    kind: "reply" as const,
  };

  assert.equal(pushAad(kv, deviceId).toString("utf8"), "gooko-push:v1:1:dev_test_1");
  const enc = encryptPushPayload(key, deviceId, kv, plain, nonce);
  assert.equal(
    enc,
    "oKGio6SlpqeoqaqrnToKD3/6Lp0WDPO/Ylj6/DfDNnv9lW5O/mFC/12RV0m3GiuQj8bunbo5uej55Rl5ZTdkKw2+bBszLWoqzR/r+dCev01dxI2Oq5fOOqPsv9+jb87WjKW7QMwYX/PfuGG25O1FzyGUren7q2opp/WG8juu1Z0/IYpBZeBbDKc6",
  );
  assert.deepEqual(decryptPushPayload(key, deviceId, kv, enc), plain);

  // Tampered AAD (different deviceId or kv) must fail authentication.
  assert.throws(() => decryptPushPayload(key, "dev_other", kv, enc));
  assert.throws(() => decryptPushPayload(key, deviceId, 2, enc));

  // Long CJK + emoji body is cleanly truncated under MAX_APNS_PAYLOAD_BYTES.
  const huge = "这是一条非常长的中文回复🚀".repeat(500);
  const built = buildEncryptedApnsEnvelope({
    key,
    deviceId,
    kv,
    payload: { title: "Gooko", body: huge, conversationId: "main_u1", senderId: "main", kind: "reply" },
    badge: 3,
  });
  assert.ok(Buffer.byteLength(built.json, "utf8") <= MAX_APNS_PAYLOAD_BYTES);
  assert.equal(built.envelope.aps.alert["loc-key"], "push.fallback.body");
  assert.equal(built.envelope.aps["mutable-content"], 1);
  assert.equal(built.envelope.aps.badge, 3);
  assert.equal(built.collapseId, collapseIdFor(key, "main_u1"));
  assert.notEqual(built.collapseId, collapseIdFor(randomBytes(32), "main_u1"));
  assert.equal(tokenHash("a".repeat(64)), "ffe054fe7ae0cb6dc65c3af9b61d5209");

  // Unpaired UTF-16 surrogates from upstream .slice() are sanitized so Swift JSONDecoder never fails.
  const loneSurrogateBody = `hello ${"🚀".slice(0, 1)} world`;
  const safeBuilt = buildEncryptedApnsEnvelope({
    key,
    deviceId,
    kv,
    payload: { title: "Gooko", body: loneSurrogateBody, conversationId: "main_u1", senderId: "main", kind: "reply" },
  });
  const decryptedSafe = decryptPushPayload(key, deviceId, kv, safeBuilt.envelope.enc);
  assert.equal(decryptedSafe.body.isWellFormed(), true);
  assert.equal(decryptedSafe.body, "hello \uFFFD world");
});

test("APNs ES256 JWT uses IEEE P1363 64-byte signature and classifies APNs responses", () => {
  const { privateKeyPem, publicKeyPem } = makeEcP256Pem();
  const jwt = signApnsJwt(privateKeyPem, "ABC123DEFG", "TEAM123456", 1_700_000_000);
  const [headerB64, claimsB64, sigB64] = jwt.split(".");
  assert.ok(headerB64 && claimsB64 && sigB64);
  const sig = Buffer.from(sigB64, "base64url");
  assert.equal(sig.length, 64);
  assert.equal(verify("sha256", Buffer.from(`${headerB64}.${claimsB64}`, "utf8"), { key: publicKeyPem, dsaEncoding: "ieee-p1363" }, sig), true);

  assert.deepEqual(classifyApnsResponse(200, "", { "apns-id": "abc" }), { ok: true, apnsId: "abc" });
  assert.deepEqual(classifyApnsResponse(410, JSON.stringify({ reason: "Unregistered" })), {
    ok: false,
    permanent: "unregistered",
    status: 410,
    reason: "Unregistered",
  });
  assert.deepEqual(classifyApnsResponse(400, JSON.stringify({ reason: "BadDeviceToken" })), {
    ok: false,
    permanent: "bad_token",
    status: 400,
    reason: "BadDeviceToken",
  });
  assert.deepEqual(classifyApnsResponse(400, JSON.stringify({ reason: "TopicDisallowed" })), {
    ok: false,
    permanent: "config",
    status: 400,
    reason: "TopicDisallowed",
  });
  assert.deepEqual(classifyApnsResponse(400, JSON.stringify({ reason: "BadTopic" })), {
    ok: false,
    permanent: "config",
    status: 400,
    reason: "BadTopic",
  });
  assert.deepEqual(classifyApnsResponse(400, JSON.stringify({ reason: "PayloadTooLarge" })), {
    ok: false,
    permanent: "drop",
    status: 400,
    reason: "PayloadTooLarge",
  });
  assert.deepEqual(classifyApnsResponse(400, JSON.stringify({ reason: "BadExpirationDate" })), {
    ok: false,
    permanent: "drop",
    status: 400,
    reason: "BadExpirationDate",
  });
  assert.deepEqual(classifyApnsResponse(429, JSON.stringify({ reason: "TooManyRequests" }), { "retry-after": "15" }), {
    ok: false,
    permanent: false,
    status: 429,
    reason: "TooManyRequests",
    retryAfterMs: 15_000,
  });
});

test("PushService 4-level routing, deferred unread escalation, lock-screen flush, silent sync, 410 cleanup and orphan sweep", async () => {
  const env = makeTempEnv();
  try {
    const owner = env.store.accounts.owner();
    const mainConvId = `main_${owner.id}`;
    env.store.upsertConversation({ id: mainConvId, userId: owner.id, kind: "main", title: "Gooko", cwd: env.dir, ownerConversation: mainConvId });
    env.store.setUnread(mainConvId, true);
    const { device } = env.store.registerDevice("My iPhone");
    const sent: PushDispatchMessage[] = [];
    let nextResult: PushSendResult = { ok: true, apnsId: "ok-1" };
    const transport: PushTransport = {
      send: async (msg) => {
        sent.push(msg);
        return nextResult;
      },
      close: () => undefined,
    };

    let liveDevices: ClientPresenceSnapshot[] = [];
    let now = new Date("2026-12-11T14:00:00").getTime();

    const service = new PushService({
      home: env.home,
      store: env.store,
      serverVault: env.vaults.server(),
      presence: { devicesForUser: () => liveDevices },
      transport,
      now: () => now,
      disabled: false,
      ackWaitMs: 40,
      log: () => undefined,
      silentSyncDebounceMs: 20,
      silentSyncMinIntervalMs: 0,
    });

    try {
      // Before APNs setup: host advertises no push modes.
      assert.deepEqual(service.hostPushInfo(), { modes: [] });
      assert.deepEqual(service.clientPushStatus(device.id), { status: "missing" });

      // Configure direct APNs.
      const { privateKeyPem } = makeEcP256Pem();
      const cfg = service.configureDirectApns({
        keyId: "ABCDE12345",
        teamId: "TEAM123456",
        defaultTopic: "com.example.gooko",
        privateKeyPem,
      });
      assert.equal(cfg.available, true);
      assert.deepEqual(service.hostPushInfo(), { modes: ["direct"], directTopics: ["com.example.gooko"] });

      // Relay mode & invalid keyVersion are cleanly rejected.
      const pushKey = randomBytes(32);
      const apnsToken = "a".repeat(64);
      assert.throws(() => service.register(device.id, owner.id, { mode: "relay", pushKeyBase64: pushKey.toString("base64"), keyVersion: 1 }));
      assert.throws(() =>
        service.register(device.id, owner.id, {
          mode: "direct",
          environment: "production",
          token: apnsToken,
          topic: "com.example.gooko",
          pushKeyBase64: pushKey.toString("base64"),
          keyVersion: 0,
        }),
      );

      // Direct registration succeeds and seals secrets in server vault.
      const regStatus = service.register(device.id, owner.id, {
        mode: "direct",
        environment: "production",
        token: apnsToken,
        topic: "com.example.gooko",
        pushKeyBase64: pushKey.toString("base64"),
        keyVersion: 1,
      });
      assert.equal(regStatus.status, "active");
      assert.equal(env.vaults.server().has(pushKeySecret(device.id)), true);
      assert.equal(env.vaults.server().has(pushTokenSecret(device.id)), true);

      // Quiet hours delivers silently with `interruption-level: "passive"` and no sound (priority 5).
      savePersonSettings(env.home, owner.id, { quietHours: { enabled: true, start: "22:00", end: "09:00" } });
      now = new Date("2026-12-11T23:30:00").getTime();
      assert.equal(
        await service.notify({
          userId: owner.id,
          conversationId: mainConvId,
          conversationKind: "main",
          senderId: "main",
          title: "Gooko",
          body: "Late message",
          kind: "reply",
        }),
        1,
      );
      assert.equal(sent.length, 1);
      assert.equal(sent[0]!.priority, "5");
      const quietEnv = JSON.parse(sent[0]!.payloadJson) as { aps: { sound?: string; "interruption-level"?: string; badge?: number } };
      assert.equal(quietEnv.aps["interruption-level"], "passive");
      assert.equal(quietEnv.aps.sound, undefined);
      assert.equal(quietEnv.aps.badge, 1);
      sent.length = 0;

      // Level 0: iOS focused on this conversation defers; cancelled if iOS marks read, escalates if crashed/still unread!
      now = new Date("2026-12-11T14:00:00").getTime();
      liveDevices = [{ deviceId: device.id, platform: "ios", state: "focused", conversationId: mainConvId, canNotify: true }];
      assert.equal(
        await service.notify({
          userId: owner.id,
          conversationId: mainConvId,
          conversationKind: "main",
          senderId: "main",
          title: "Gooko",
          body: "Hello while reading",
          kind: "reply",
        }),
        0,
      );
      env.store.setUnread(mainConvId, false);
      service.onConversationRead(owner.id, mainConvId, device.id);
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(sent.length, 0);

      // Same focused iOS state, but iOS crashed before marking read -> escalates after defer delay!
      env.store.setUnread(mainConvId, true);
      assert.equal(
        await service.notify({
          userId: owner.id,
          conversationId: mainConvId,
          conversationKind: "main",
          senderId: "main",
          title: "Gooko",
          body: "Fallback after crash",
          kind: "reply",
        }),
        0,
      );
      now += 41;
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(sent.length, 1);
      sent.length = 0;

      // Deterministic 400 drop (`PayloadTooLarge`) drops the single message without retrying, disabling, or backing off the device.
      liveDevices = [];
      nextResult = { ok: false, permanent: "drop", status: 400, reason: "PayloadTooLarge" };
      assert.equal(
        await service.notify({
          userId: owner.id,
          conversationId: mainConvId,
          conversationKind: "main",
          senderId: "main",
          title: "Gooko",
          body: "Oversized",
          kind: "reply",
        }),
        0,
      );
      assert.equal(sent.length, 1); // Never retried!
      assert.equal(service.clientPushStatus(device.id).status, "active");
      assert.equal(env.store.push.activeForUser(owner.id)[0]?.backoffUntil, null);
      nextResult = { ok: true, apnsId: "ok-1" };
      sent.length = 0;

      // Unattended Mac mini (away) NEVER suppresses iOS push (immediate 0s).
      liveDevices = [{ deviceId: "dev_mini", platform: "macos", state: "away", conversationId: null, canNotify: true }];
      assert.equal(
        await service.notify({
          userId: owner.id,
          conversationId: mainConvId,
          conversationKind: "main",
          senderId: "main",
          title: "Gooko",
          body: "Immediate while away",
          kind: "reply",
        }),
        1,
      );
      assert.equal(sent.length, 1);

      // Phase B: Reading on Desktop after iOS received an alert schedules an encrypted silent push to clear it.
      env.store.setUnread(mainConvId, false);
      service.onConversationRead(owner.id, mainConvId, "dev_m2p");
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(sent.length, 2);
      assert.equal(sent[1]!.pushType, "background");
      assert.equal(sent[1]!.priority, "5");
      const syncEnvelope = JSON.parse(sent[1]!.payloadJson) as { aps: { "content-available": number }; kv: number; sync: string };
      assert.equal(syncEnvelope.aps["content-available"], 1);
      const syncPlain = decryptPushSyncPayload(pushKey, device.id, syncEnvelope.kv, syncEnvelope.sync);
      assert.deepEqual(syncPlain, { v: 1, action: "sync", clearConversationIds: [mainConvId], badge: 0, sentAt: now });

      // Level 2: Desktop present with notifications on -> reply defers, cancelled if read before timer fires!
      env.store.setUnread(mainConvId, true);
      liveDevices = [{ deviceId: "dev_m2p", platform: "macos", state: "present", conversationId: null, canNotify: true }];
      assert.equal(
        await service.notify({
          userId: owner.id,
          conversationId: mainConvId,
          conversationKind: "main",
          senderId: "main",
          title: "Gooko",
          body: "Read on desktop in time",
          kind: "reply",
          initiatorDeviceId: "dev_m2p",
          initiatorPlatform: "macos",
        }),
        0,
      );
      env.store.setUnread(mainConvId, false);
      service.onConversationRead(owner.id, mainConvId, "dev_m2p");
      await new Promise((r) => setTimeout(r, 70));
      assert.equal(sent.length, 2); // Cancelled! Zero duplicate push!

      // Level 2: Desktop present -> NOT read -> still held after the delay while the desktop is in use; goes to iOS once
      // the desktop is left (screen locked).
      env.store.setUnread(mainConvId, true);
      assert.equal(
        await service.notify({
          userId: owner.id,
          conversationId: mainConvId,
          conversationKind: "main",
          senderId: "main",
          title: "Gooko",
          body: "Missed on desktop",
          kind: "reply",
          initiatorDeviceId: "dev_m2p",
          initiatorPlatform: "macos",
        }),
        0,
      );
      await new Promise((r) => setTimeout(r, 70));
      assert.equal(sent.length, 2);
      // A state frame that leaves the desktop in use changes nothing.
      service.onPresenceChanged(owner.id);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(sent.length, 2);
      liveDevices = [{ deviceId: "dev_m2p", platform: "macos", state: "away", conversationId: null, canNotify: true }];
      service.onPresenceChanged(owner.id);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(sent.length, 3);
      const escalated = JSON.parse(sent[2]!.payloadJson) as { kv: number; enc: string };
      assert.equal(decryptPushPayload(pushKey, device.id, escalated.kv, escalated.enc).body, "Missed on desktop");

      // Level 2 + Slack lock-screen flush: Desktop present -> locks screen (away) -> flushes immediately!
      liveDevices = [{ deviceId: "dev_m2p", platform: "macos", state: "present", conversationId: null, canNotify: true }];
      assert.equal(
        await service.notify({
          userId: owner.id,
          conversationId: mainConvId,
          conversationKind: "main",
          senderId: "main",
          title: "Gooko",
          body: "Locked screen flush",
          kind: "reply",
        }),
        0,
      );
      liveDevices = [{ deviceId: "dev_m2p", platform: "macos", state: "away", conversationId: null, canNotify: true }];
      service.onPresenceChanged(owner.id);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(sent.length, 4);

      // Desktop present: a session's question waits like a reply (the desktop shows it first); a turn started from the
      // iPhone goes to the phone at once.
      liveDevices = [{ deviceId: "dev_m2p", platform: "macos", state: "present", conversationId: null, canNotify: true }];
      env.store.upsertConversation({ id: "sess-1", userId: owner.id, kind: "session", title: "Fix bug", cwd: env.dir, ownerConversation: mainConvId });
      env.store.setUnread("sess-1", true);
      assert.equal(
        await service.notify({
          userId: owner.id,
          conversationId: "sess-1",
          conversationKind: "session",
          senderId: "session",
          title: "Fix bug",
          body: "Should I merge?",
          kind: "ask_user",
          initiatorDeviceId: "dev_m2p",
          initiatorPlatform: "macos",
        }),
        0,
      );
      assert.equal(sent.length, 4);
      // Still unread after the delay, but the desktop is in use: the phone still waits.
      await new Promise((r) => setTimeout(r, 70));
      assert.equal(sent.length, 4);
      assert.equal(
        await service.notify({
          userId: owner.id,
          conversationId: mainConvId,
          conversationKind: "main",
          senderId: "main",
          title: "Gooko",
          body: "Asked from phone",
          kind: "reply",
          initiatorDeviceId: device.id,
          initiatorPlatform: "ios",
        }),
        1,
      );
      assert.equal(sent.length, 5);

      // 410 Unregistered removes both SQLite row and sealed vault secrets.
      nextResult = { ok: false, permanent: "unregistered", status: 410, reason: "Unregistered" };
      savePersonSettings(env.home, owner.id, { push: { enabled: true, alwaysPushToPhone: true, sessionAskUser: true } });
      assert.equal(
        await service.notify({
          userId: owner.id,
          conversationId: mainConvId,
          conversationKind: "main",
          senderId: "main",
          title: "Gooko",
          body: "Should remove",
          kind: "reply",
        }),
        0,
      );
      assert.equal(env.store.push.get(device.id), undefined);
      assert.equal(env.vaults.server().has(pushKeySecret(device.id)), false);
      assert.equal(env.vaults.server().has(pushTokenSecret(device.id)), false);

      // Out-of-process revoke (SQLite only) + sweepOrphans removes orphaned vault secrets.
      service.register(device.id, owner.id, {
        mode: "direct",
        environment: "production",
        token: apnsToken,
        topic: "com.example.gooko",
        pushKeyBase64: pushKey.toString("base64"),
        keyVersion: 1,
      });
      env.store.revokeDevice(device.id);
      assert.equal(service.sweepOrphans(), 2);
      assert.equal(env.vaults.server().has(pushKeySecret(device.id)), false);
    } finally {
      service.close();
    }
  } finally {
    env.cleanup();
  }
});

test("Electron desktop presence resolver, and the silent sync envelope", () => {
  const req = createRequire(import.meta.url);
  const { resolveDesktopPresence } = req("../apps/desktop/electron/presence.ts") as {
    resolveDesktopPresence: (input: { windowFocused: boolean; screenLocked: boolean; suspended: boolean; idleSeconds: number }) => string;
  };

  assert.equal(resolveDesktopPresence({ windowFocused: true, screenLocked: false, suspended: false, idleSeconds: 10 }), "focused");
  assert.equal(resolveDesktopPresence({ windowFocused: false, screenLocked: false, suspended: false, idleSeconds: 30 }), "present");
  assert.equal(resolveDesktopPresence({ windowFocused: true, screenLocked: true, suspended: false, idleSeconds: 0 }), "away");
  assert.equal(resolveDesktopPresence({ windowFocused: true, screenLocked: false, suspended: true, idleSeconds: 0 }), "away");
  assert.equal(resolveDesktopPresence({ windowFocused: false, screenLocked: false, suspended: false, idleSeconds: 120 }), "away");

  // Silent sync envelope deterministic vector verified identically on iOS in PushCryptoTests.
  const key = Buffer.from("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex");
  const nonce = Buffer.from("b0b1b2b3b4b5b6b7b8b9babb", "hex");
  const built = buildEncryptedSilentSyncEnvelope({ key, deviceId: "dev_test_1", kv: 1, clearConversationIds: ["main_u1", "sess-2"], badge: 1, nonce });
  assert.equal(
    built.envelope.sync,
    "sLGys7S1tre4ubq74ncsidb8l30mm+PLojOq+KZPMLx2DKMXPaLnkC7BnXhzLlFJAqrP18sSxDkeg9mXQAx+qUROc9JhqB9Vd+gNzZC1EpZo3QK9fP6Yb+O+KpXTKwhb2fWdtZCbDx1g",
  );
});

test("Presence edge cases: null vs legacy undefined conversationId, multi-socket dedup, and silent sync races", async () => {
  const env = makeTempEnv();
  try {
    const owner = env.store.accounts.owner();
    const mainConvId = `main_${owner.id}`;
    const otherConvId = `assistant_${owner.id}_helper`;
    env.store.upsertConversation({ id: mainConvId, userId: owner.id, kind: "main", title: "Gooko", cwd: env.dir, ownerConversation: mainConvId });
    env.store.upsertConversation({ id: otherConvId, userId: owner.id, kind: "assistant", title: "Helper", cwd: env.dir, ownerConversation: mainConvId });
    const { device } = env.store.registerDevice("My iPhone");
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    // 1. applyClientStateParams: the conversation counts only while focused; a state is required.
    const target: { state: "focused" | "present" | "away"; activeConversationId: string | null; canNotify: boolean } = {
      state: "focused",
      activeConversationId: null,
      canNotify: true,
    };
    assert.deepEqual(applyClientStateParams(target, { state: "focused", conversationId: mainConvId }), { stateChanged: false, state: "focused" });
    assert.equal(target.activeConversationId, mainConvId);
    assert.deepEqual(applyClientStateParams(target, { state: "focused", conversationId: null }), { stateChanged: false, state: "focused" });
    assert.equal(target.activeConversationId, null);
    assert.deepEqual(applyClientStateParams(target, { state: "away", conversationId: mainConvId }), { stateChanged: true, state: "away" });
    assert.equal(target.activeConversationId, null);
    assert.throws(() => applyClientStateParams(target, { active: true }), /state must be/);

    // 2. snapshotPresenceForUser deduplicates multi-socket same deviceId by freshest lastActiveAt.
    const deduped = snapshotPresenceForUser(
      [
        { userId: owner.id, deviceId: "dev_mac", platform: "macos", state: "focused", activeConversationId: mainConvId, canNotify: true, lastActiveAt: 100 },
        { userId: owner.id, deviceId: "dev_mac", platform: "macos", state: "away", activeConversationId: null, canNotify: true, lastActiveAt: 200 },
      ],
      owner.id,
    );
    assert.equal(deduped.length, 1);
    assert.equal(deduped[0]!.state, "away");
    assert.equal(deduped[0]!.conversationId, null);

    // 3. Routing with conversationId: null (Desktop on Settings / iOS on Home) vs legacy undefined.
    const sent: PushDispatchMessage[] = [];
    let onSendHook: (() => void) | undefined;
    const transport: PushTransport = {
      async send(msg) {
        sent.push(msg);
        onSendHook?.();
        return { ok: true, apnsId: "ok-edge" };
      },
      close() {},
    };
    let now = new Date("2026-12-11T14:00:00").getTime();
    let liveDevices: ClientPresenceSnapshot[] = [];
    const service = new PushService({
      home: env.home,
      store: env.store,
      serverVault: env.vaults.server(),
      presence: { devicesForUser: () => liveDevices },
      transport,
      now: () => now,
      disabled: false,
      ackWaitMs: 30,
      log: () => undefined,
      silentSyncDebounceMs: 20,
      silentSyncMinIntervalMs: 80,
    });
    try {
      service.configureDirectApns({ keyId: "ABCD123456", teamId: "TEAM123456", defaultTopic: "com.example.gooko", privateKeyPem: pem });
      const pushKey = randomBytes(32);
      service.register(device.id, owner.id, {
        mode: "direct",
        environment: "production",
        token: "c".repeat(64),
        topic: "com.example.gooko",
        pushKeyBase64: pushKey.toString("base64"),
        keyVersion: 1,
      });

      // iOS focused on Home/Settings (conversationId: null) does NOT drop pushes as Level 0.
      env.store.setUnread(mainConvId, true);
      liveDevices = [{ deviceId: device.id, platform: "ios", state: "focused", conversationId: null, canNotify: true }];
      assert.equal(
        await service.notify({
          userId: owner.id,
          conversationId: mainConvId,
          conversationKind: "main",
          senderId: "main",
          title: "Gooko",
          body: "On iOS home",
          kind: "reply",
        }),
        1,
      );
      assert.equal(sent.length, 1);

      // Desktop focused on Settings (conversationId: null) defers (Level 3), holds while in use, and goes to the phone
      // once the desktop is left if still unread — does NOT drop!
      liveDevices = [{ deviceId: "dev_mac", platform: "macos", state: "focused", conversationId: null, canNotify: true }];
      assert.equal(
        await service.notify({
          userId: owner.id,
          conversationId: mainConvId,
          conversationKind: "main",
          senderId: "main",
          title: "Gooko",
          body: "On Desktop settings",
          kind: "reply",
        }),
        0,
      );
      await new Promise((r) => setTimeout(r, 55));
      assert.equal(sent.length, 1);
      liveDevices = [{ deviceId: "dev_mac", platform: "macos", state: "away", conversationId: null, canNotify: true }];
      service.onPresenceChanged(owner.id);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(sent.length, 2);

      // A `hello` that reports no presence is `away`: it takes no part in routing.
      assert.deepEqual(resolveInitialPresence({}), { state: "away", activeConversationId: null });
      assert.deepEqual(resolveInitialPresence({ state: "focused", conversationId: mainConvId }), { state: "focused", activeConversationId: mainConvId });
      assert.deepEqual(resolveInitialPresence({ state: "focused" }), { state: "focused", activeConversationId: null });

      // Focused Desktop client also defers (never silently drops) and goes to the phone once left, if still unread.
      liveDevices = [{ deviceId: "dev_old_mac", platform: "macos", state: "focused", conversationId: mainConvId, canNotify: true }];
      assert.equal(
        await service.notify({
          userId: owner.id,
          conversationId: mainConvId,
          conversationKind: "main",
          senderId: "main",
          title: "Gooko",
          body: "Focused desktop unread fallback",
          kind: "reply",
        }),
        0,
      );
      await new Promise((r) => setTimeout(r, 55));
      assert.equal(sent.length, 2);
      liveDevices = [];
      service.onPresenceChanged(owner.id);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(sent.length, 3);
      sent.pop(); // Keep downstream index assertions aligned with existing silent-sync race checks.

      // Silent sync race 1: new alert arriving during debounce cancels pending clear for that conversation.
      liveDevices = [];
      env.store.setUnread(mainConvId, false);
      service.onConversationRead(owner.id, mainConvId, "dev_mac");
      env.store.setUnread(mainConvId, true);
      await service.notify({
        userId: owner.id,
        conversationId: mainConvId,
        conversationKind: "main",
        senderId: "main",
        title: "Gooko",
        body: "New unread before debounce fires",
        kind: "reply",
      });
      await new Promise((r) => setTimeout(r, 45));
      assert.equal(sent.length, 3); // Only the alert, NO stale silent clear!

      // Silent sync race 2: cooldown reschedules instead of dropping, and rolling set preserves earlier still-read IDs.
      env.store.setUnread(otherConvId, true);
      await service.notify({
        userId: owner.id,
        conversationId: otherConvId,
        conversationKind: "assistant",
        senderId: "helper",
        title: "Helper",
        body: "Second alert",
        kind: "reply",
      });
      assert.equal(sent.length, 4);

      env.store.setUnread(mainConvId, false);
      service.onConversationRead(owner.id, mainConvId, "dev_mac");
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(sent.length, 5);
      assert.equal(sent[4]!.pushType, "background");

      // Read second conversation within cooldown (80ms) -> rescheduled, and includes BOTH still-read IDs!
      now += 20;
      env.store.setUnread(otherConvId, false);
      service.onConversationRead(owner.id, otherConvId, "dev_mac");
      await new Promise((r) => setTimeout(r, 35));
      assert.equal(sent.length, 5); // Waiting for cooldown
      now += 90;
      await new Promise((r) => setTimeout(r, 85));
      assert.equal(sent.length, 6);
      assert.equal(sent[5]!.pushType, "background");
      const env6 = JSON.parse(sent[5]!.payloadJson) as { kv: number; sync: string };
      const plain6 = decryptPushSyncPayload(pushKey, device.id, env6.kv, env6.sync);
      assert.deepEqual([...plain6.clearConversationIds].sort(), [mainConvId, otherConvId].sort());
      assert.equal(plain6.sentAt, now);

      // Silent sync race 3: conversation read while APNs alert HTTP/2 send is in flight immediately queues silent clear.
      now += 150;
      env.store.setUnread(mainConvId, true);
      onSendHook = () => {
        onSendHook = undefined;
        env.store.setUnread(mainConvId, false);
        service.onConversationRead(owner.id, mainConvId, "dev_mac");
      };
      await service.notify({
        userId: owner.id,
        conversationId: mainConvId,
        conversationKind: "main",
        senderId: "main",
        title: "Gooko",
        body: "Read mid-flight",
        kind: "reply",
      });
      assert.equal(sent.length, 7);
      await new Promise((r) => setTimeout(r, 45));
      assert.equal(sent.length, 8);
      assert.equal(sent[7]!.pushType, "background");
      const env8 = JSON.parse(sent[7]!.payloadJson) as { kv: number; sync: string };
      const plain8 = decryptPushSyncPayload(pushKey, device.id, env8.kv, env8.sync);
      assert.equal(plain8.clearConversationIds.includes(mainConvId), true);
    } finally {
      service.close();
    }
  } finally {
    env.cleanup();
  }
});

test("an unread event waits while a person is at a desktop, goes once presence says none is, not when the iPhone was looking at it; each decision is logged", async () => {
  const env = makeTempEnv();
  try {
    const owner = env.store.accounts.owner();
    const convId = `main_${owner.id}`;
    env.store.upsertConversation({ id: convId, userId: owner.id, kind: "main", title: "Gooko", cwd: env.dir, ownerConversation: convId });
    const { device } = env.store.registerDevice("My iPhone");
    const sent: PushDispatchMessage[] = [];
    const logged: string[] = [];
    let now = new Date("2026-12-11T14:00:00").getTime();
    let liveDevices: ClientPresenceSnapshot[] = [];
    const service = new PushService({
      home: env.home,
      store: env.store,
      serverVault: env.vaults.server(),
      presence: { devicesForUser: () => liveDevices },
      transport: {
        send: async (msg) => {
          sent.push(msg);
          return { ok: true, apnsId: "ok" };
        },
        close: () => undefined,
      },
      now: () => now,
      disabled: false,
      ackWaitMs: 20,
      log: (line) => logged.push(line),
    });
    try {
      service.configureDirectApns({
        keyId: "ABCDE12345",
        teamId: "TEAM123456",
        defaultTopic: "com.example.gooko",
        privateKeyPem: makeEcP256Pem().privateKeyPem,
      });
      service.register(device.id, owner.id, {
        mode: "direct",
        environment: "production",
        token: "d".repeat(64),
        topic: "com.example.gooko",
        pushKeyBase64: randomBytes(32).toString("base64"),
        keyVersion: 1,
      });
      const reply = {
        userId: owner.id,
        conversationId: convId,
        conversationKind: "main",
        senderId: "main",
        title: "Gooko",
        body: "Done",
        kind: "reply",
      } as const;
      // The service's clock moves past the ack wait (20 ms) while the test waits.
      const wait = () => {
        now += 25;
        return new Promise((r) => setTimeout(r, 40));
      };
      const host: ClientPresenceSnapshot = { deviceId: "mini", platform: "macos", state: "present", conversationId: null, canNotify: true, isLocal: true };

      // The host Mac's own app in use (someone at it): the event waits past the delay, and a state frame that leaves it in
      // use changes nothing.
      env.store.setUnread(convId, true);
      liveDevices = [host];
      assert.equal(await service.notify(reply), 0);
      assert.match(logged.at(-1)!, /push main_\S+ reply: phone holds: a desktop is in use; devices: macos:present\/host; desktop notified: 1$/);
      await wait();
      assert.equal(sent.length, 0);
      assert.match(logged.at(-1)!, /reply: phone holds: a desktop is in use; devices: macos:present\/host; desktop notified: 1$/);
      service.onPresenceChanged(owner.id);
      await wait();
      assert.equal(sent.length, 0);

      // Only computer control has been at the host since (presence now counts its app away, src/push/triggers.ts): the
      // host-wide change lets go of what everyone had held.
      liveDevices = [{ ...host, state: "away" }];
      service.onPresenceChanged();
      await wait();
      assert.equal(sent.length, 1);
      assert.match(logged.at(-1)!, /reply: phone no desktop in use: sent 1$/);
      // And a new one goes at once.
      assert.equal(await service.notify(reply), 1);
      assert.match(logged.at(-1)!, /reply: phone now: sent 1; devices: macos:away\/host; desktop notified: 1$/);

      // Another Mac in use holds it as before; read there, it is dropped.
      liveDevices = [{ deviceId: "m2", platform: "macos", state: "focused", conversationId: null, canNotify: true }];
      assert.equal(await service.notify(reply), 0);
      await wait();
      assert.equal(sent.length, 2);
      env.store.setUnread(convId, false);
      service.onConversationRead(owner.id, convId, "m2");
      liveDevices = [];
      service.onPresenceChanged(owner.id);
      await wait();
      assert.equal(sent.length, 2);

      // Waited for the iPhone looking at it (no desktop was told): gone without marking it read, the phone has it after
      // the wait even with a desktop in use.
      env.store.setUnread(convId, true);
      liveDevices = [
        { deviceId: device.id, platform: "ios", state: "focused", conversationId: convId, canNotify: true },
        { deviceId: "m2", platform: "macos", state: "present", conversationId: null, canNotify: true },
      ];
      assert.equal(await service.notify(reply), 0);
      liveDevices = [{ deviceId: "m2", platform: "macos", state: "present", conversationId: null, canNotify: true }];
      await wait();
      assert.equal(sent.length, 3);

      // The iPhone looking at it waits for its read; once nobody looks at it and no desktop is in use, the phone has it
      // at once, before the wait is out.
      liveDevices = [{ deviceId: device.id, platform: "ios", state: "focused", conversationId: convId, canNotify: true }];
      assert.equal(await service.notify(reply), 0);
      liveDevices = [];
      service.onPresenceChanged(owner.id);
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(sent.length, 4);
      await wait();
      assert.equal(sent.length, 4);

      // The iPhone on another conversation: no desktop is told, so a desktop in use does not hold it either.
      liveDevices = [
        { deviceId: device.id, platform: "ios", state: "focused", conversationId: "elsewhere", canNotify: true },
        { deviceId: "m2", platform: "macos", state: "present", conversationId: null, canNotify: true },
      ];
      assert.equal(await service.notify(reply), 0);
      await wait();
      assert.equal(sent.length, 5);

      // Quiet hours change how loud, not where: at the Mac, it is shown there (quietly) and the phone waits; once the Mac
      // is left, the phone has it silently.
      savePersonSettings(env.home, owner.id, { quietHours: { enabled: true, start: "13:00", end: "15:00" } });
      liveDevices = [{ deviceId: "m2", platform: "macos", state: "present", conversationId: null, canNotify: true }];
      assert.equal(await service.notify(reply), 0);
      assert.match(logged.at(-1)!, /phone holds: a desktop is in use; devices: macos:present; desktop notified: 1 \(quiet hours\)$/);
      await wait();
      assert.equal(sent.length, 5);
      liveDevices = [{ deviceId: "m2", platform: "macos", state: "away", conversationId: null, canNotify: true }];
      service.onPresenceChanged(owner.id);
      await wait();
      assert.equal(sent.length, 6);
      assert.equal(sent[5]!.priority, "5");
    } finally {
      service.close();
    }
  } finally {
    env.cleanup();
  }
});

test("the host Mac's activity: a person's input is told from computer control's, and the host app counts away while only the agent was there", async () => {
  let now = 1_000_000;
  let idleMs: number | undefined = 500_000;
  let changes = 0;
  const host = new HostActivity({ now: () => now, readIdleMs: async () => idleMs, sampleMs: 60_000 });
  host.onChange(() => changes++);
  try {
    // Nobody and nothing lately: the app's own report stands; no person typing.
    assert.equal(host.agentAlone(), false);
    assert.equal(await host.personActive(3_000), false);

    // Computer control types: the idle time it resets is its own, and its app at the host is nobody's.
    const done = await host.agentInput();
    assert.equal(host.agentAlone(), true);
    assert.equal(changes, 1);
    now += 2_000;
    idleMs = 100;
    assert.equal(await host.personActive(3_000), false); // A call under way: the input is the agent's.
    done();
    now += 5_000;
    idleMs = 5_000;
    assert.equal(await host.personActive(3_000), false);

    // Someone moves the mouse after the agent: a person, and the host app counts as theirs again.
    now += 5_000;
    idleMs = 1_000;
    assert.equal(await host.personActive(3_000), true);
    assert.equal(host.agentAlone(), false);
    assert.equal(changes, 2);

    // The agent types again, and keeps going past the idle-away time with nobody touching it: the agent's alone again.
    (await host.agentInput())();
    now += 121_000;
    idleMs = 121_000;
    (await host.agentInput())();
    assert.equal(host.agentAlone(), true);
    assert.equal(changes, 3);

    // The agent stopped long enough ago that the app has gone idle-away by itself (its 15 s look included): nothing to
    // correct any more.
    now += 130_000;
    idleMs = 130_000;
    assert.equal(host.agentAlone(), true);
    now += 6_000;
    idleMs = 136_000;
    assert.equal(await host.personActive(3_000), false);
    assert.equal(host.agentAlone(), false);
  } finally {
    host.stop();
  }

  // Someone was typing half a minute ago, before any of the agent's input: read before the agent's first input, it is
  // theirs, and the host app stays theirs.
  const fresh = new HostActivity({ now: () => now, readIdleMs: async () => 30_000, sampleMs: 60_000 });
  try {
    (await fresh.agentInput())();
    assert.equal(fresh.agentAlone(), false);
  } finally {
    fresh.stop();
  }

  // Push routing sees the host's own desktop app away while only the agent was there; other devices as they are.
  const live = [
    { userId: "u", deviceId: "mini", platform: "macos" as const, state: "focused" as const, activeConversationId: "c", canNotify: true, isLocal: true },
    { userId: "u", deviceId: "laptop", platform: "macos" as const, state: "present" as const, activeConversationId: null, canNotify: true },
  ];
  assert.deepEqual(
    snapshotPresenceForUser(live, "u", true).map((d) => [d.deviceId, d.state, d.conversationId]),
    [
      ["mini", "away", null],
      ["laptop", "present", null],
    ],
  );
  assert.deepEqual(
    snapshotPresenceForUser(live, "u").map((d) => [d.deviceId, d.state, d.conversationId]),
    [
      ["mini", "focused", "c"],
      ["laptop", "present", null],
    ],
  );
});

test("desktop notifications are the server's decision: which desktops show an event", async () => {
  const { plan, raise } = await import("../src/push/routing.ts");
  // The desktops a new notice of the event shows on (`plan`), as `desktopNotifyTargets` decided before notices.
  const desktopNotifyTargets = (
    devices: readonly ClientPresenceSnapshot[],
    event: { conversationId: string; initiatorDeviceId?: string; timeSensitive?: "judged" },
  ): string[] => {
    const base = { userId: "u", conversationKind: "main", senderId: "main", title: "Gooko", body: "Done", kind: "reply" } as const;
    const origin = event.initiatorDeviceId ? { initiatorPlatform: "macos" as const } : {};
    const notice = raise(undefined, { ...base, ...event, ...origin }, 0)!;
    return plan(notice, devices, [], { alwaysPushToPhone: false }, 0)
      .desktops.filter((d) => d.notify)
      .map((d) => d.deviceId);
  };
  const mac = (deviceId: string, state: "focused" | "present" | "away", canNotify = true) => ({
    deviceId,
    platform: "macos" as const,
    state,
    conversationId: null,
    canNotify,
  });
  const phone = (state: "focused" | "away") => ({ deviceId: "phone", platform: "ios" as const, state, conversationId: null, canNotify: true });
  const ev = (extra: { initiatorDeviceId?: string; timeSensitive?: "judged" } = {}) => ({ conversationId: "c", ...extra });
  // A Mac, in use or not, shows it; one with notifications off never.
  assert.deepEqual(desktopNotifyTargets([mac("b", "present"), mac("c", "away"), mac("d", "present", false)], ev()), ["b", "c"]);
  // Gooko in front on any device, a Mac or the iPhone: the person sees it there, and no other desktop chimes along.
  assert.deepEqual(desktopNotifyTargets([mac("a", "focused"), mac("b", "present"), mac("c", "away"), mac("d", "present", false)], ev()), []);
  assert.deepEqual(desktopNotifyTargets([{ ...mac("a", "focused"), conversationId: "c" }, mac("host", "away")], ev()), []);
  assert.deepEqual(desktopNotifyTargets([mac("b", "present"), phone("focused")], ev()), []);
  assert.deepEqual(desktopNotifyTargets([mac("b", "present"), phone("away")], ev()), ["b"]);
  // The turn was started on a device still in use: that one has it, an unattended Mac does not chime along.
  assert.deepEqual(desktopNotifyTargets([mac("b", "present"), mac("host", "away")], ev({ initiatorDeviceId: "b" })), ["b"]);
  assert.deepEqual(desktopNotifyTargets([mac("b", "away"), mac("host", "present")], ev({ initiatorDeviceId: "b" })), ["b", "host"]);
  assert.deepEqual(desktopNotifyTargets([mac("host", "present")], ev({ initiatorDeviceId: "gone" })), ["host"]);
  // An emergency: every desktop with notifications on, Gooko in front and the iPhone in use included; none while
  // someone is looking at that conversation.
  const urgent = ev({ timeSensitive: "judged", initiatorDeviceId: "b" });
  assert.deepEqual(desktopNotifyTargets([mac("a", "focused"), mac("b", "present"), mac("c", "away"), mac("d", "present", false), phone("focused")], urgent), [
    "a",
    "b",
    "c",
  ]);
  assert.deepEqual(desktopNotifyTargets([mac("a", "present"), { ...mac("b", "focused"), conversationId: "c" }], urgent), []);
});

test("notify reaches the desktop apps with the event's own words, without APNs; quietly in quiet hours; not a session question that is turned off", async () => {
  const env = makeTempEnv();
  try {
    const owner = env.store.accounts.owner();
    const shown: { deviceId: string; title: string; body: string; kind: string; quiet?: boolean }[] = [];
    let now = new Date("2026-12-11T14:00:00").getTime();
    const service = new PushService({
      home: env.home,
      store: env.store,
      serverVault: env.vaults.server(),
      presence: {
        // Which desktops show it is the routing test's (desktop notifications are the server's decision); here a muted
        // one stands beside the Mac that does.
        devicesForUser: () => [
          { deviceId: "mac", platform: "macos", state: "present", conversationId: null, canNotify: true },
          { deviceId: "muted", platform: "macos", state: "present", conversationId: null, canNotify: false },
        ],
        notifyDesktop: (deviceId, n) => shown.push({ deviceId, title: n.title, body: n.body, kind: n.kind, ...(n.quiet ? { quiet: n.quiet } : {}) }),
      },
      now: () => now,
      disabled: false,
      log: () => undefined,
    });
    try {
      const reply = {
        userId: owner.id,
        conversationId: "main_x",
        conversationKind: "main",
        senderId: "main",
        title: "Gooko",
        body: "Done",
        kind: "reply",
      } as const;
      // No APNs is set up: no push goes out, the desktop still hears.
      assert.equal(await service.notify(reply), 0);
      assert.deepEqual(shown, [{ deviceId: "mac", title: "Gooko", body: "Done", kind: "reply" }]);
      // A long reply arrives as the preview a phone shows, on one line: never the whole text.
      await service.notify({ ...reply, body: `first line\n${"长".repeat(2000)}` });
      const preview = shown.pop()!;
      assert.ok(preview.body.startsWith("first line 长"));
      assert.ok(Buffer.byteLength(preview.body, "utf8") <= 600 && preview.body.endsWith("…"));

      const question = { ...reply, conversationId: "s1", conversationKind: "session", senderId: "session", kind: "ask_user" } as const;
      await service.notify(question);
      assert.equal(shown.length, 2);
      savePersonSettings(env.home, owner.id, { push: { enabled: true, alwaysPushToPhone: false, sessionAskUser: false } });
      await service.notify(question);
      assert.equal(shown.length, 2);

      // Quiet hours are off unless the person turns them on: at night the desktop still shows it with a sound.
      now = new Date("2026-12-11T23:30:00").getTime();
      await service.notify(reply);
      assert.deepEqual(shown.at(-1), { deviceId: "mac", title: "Gooko", body: "Done", kind: "reply" });
      // Quiet hours: the same desktop shows it, without a sound.
      savePersonSettings(env.home, owner.id, { quietHours: { enabled: true, start: "22:00", end: "09:00" } });
      await service.notify(reply);
      assert.deepEqual(shown.at(-1), { deviceId: "mac", title: "Gooko", body: "Done", kind: "reply", quiet: true });
    } finally {
      service.close();
    }
  } finally {
    env.cleanup();
  }
});

test("deferred pushes persist in SQLite across server restarts and honor the reconnect grace window", async () => {
  const env = makeTempEnv();
  try {
    const owner = env.store.accounts.owner();
    env.store.upsertConversation({
      id: "main_restart",
      kind: "main",
      cwd: env.dir,
      title: "Gooko",
      userId: owner.id,
      ownerConversation: "main_restart",
    });
    env.store.setUnread("main_restart", true);
    const { device } = env.store.registerDevice("iPhone");
    const { privateKeyPem } = makeEcP256Pem();
    const keyB64 = randomBytes(32).toString("base64");
    const sent: PushDispatchMessage[] = [];
    const transport: PushTransport = {
      send: async (msg) => {
        sent.push(msg);
        return { ok: true, status: 200 };
      },
      close: () => undefined,
    };

    let devices: ClientPresenceSnapshot[] = [{ deviceId: "mac-1", platform: "macos", state: "focused", conversationId: null, canNotify: true }];
    // Frozen across the restart so the grace window ends by its timer, not by how fast this machine runs.
    let frozenNow: number | undefined;
    const makeService = (restartGraceMs: number) =>
      new PushService({
        now: () => frozenNow ?? Date.now(),
        home: env.home,
        store: env.store,
        serverVault: env.vaults.server(),
        presence: { devicesForUser: () => devices },
        transport,
        disabled: false,
        ackWaitMs: 50,
        restartGraceMs,
        log: () => undefined,
      });

    const first = makeService(60);
    first.configureDirectApns({ keyId: "ABCDE12345", teamId: "TEAM123456", defaultTopic: "com.example.gooko", privateKeyPem });
    first.register(device.id, owner.id, { mode: "direct", environment: "sandbox", token: "b".repeat(64), pushKeyBase64: keyB64, keyVersion: 1 });

    // Notify while Mac is focused: deferred and persisted.
    assert.equal(
      await first.notify({
        userId: owner.id,
        conversationId: "main_restart",
        conversationKind: "main",
        senderId: "main",
        title: "Gooko",
        body: "Reminder held during restart",
        kind: "routine",
      }),
      0,
    );
    assert.equal(env.store.push.listNotices().length, 1);
    assert.equal(sent.length, 0);

    // Simulate server restart while desktop has not yet reconnected (devices temporarily empty).
    first.close();
    devices = [];
    frozenNow = Date.now();
    const second = makeService(80);
    try {
      // Immediately after boot (inside grace window), no push storm fires yet, even when the phone reconnects first.
      await new Promise((resolve) => setTimeout(resolve, 20));
      devices = [{ deviceId: "phone-1", platform: "ios", state: "away", conversationId: null, canNotify: true }];
      second.onPresenceChanged(owner.id);
      await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal(sent.length, 0);

      // Once grace window elapses with no desktop reconnected and conversation still unread, phone receives the push.
      frozenNow += 100;
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(sent.length, 1);
      const [notice] = env.store.push.listNotices();
      assert.equal((JSON.parse(notice!.json) as { told: Record<string, number> }).told[device.id], 1, "the phone has it; the notice stays until read");
    } finally {
      second.close();
    }
  } finally {
    env.cleanup();
  }
});

test("a reply's notification says its opening, not the whole reply flattened into one line", async () => {
  const { replyPreview } = await import("../src/push/triggers.ts");
  // The first paragraph; the rest is a tap away.
  assert.equal(
    replyPreview("The deploy finished and every check is green, so the release is live now.\n\nDetails:\n- api: ok\n- web: ok"),
    "The deploy finished and every check is green, so the release is live now.",
  );
  // A first paragraph that only leads in brings the next one along, list numbers and all.
  assert.equal(
    replyPreview("## Three things changed\n\n1. **Search** is faster.\n2. Links work.\n\nMore below."),
    "Three things changed 1. Search is faster. 2. Links work.",
  );
  // Markers, code and a follow-up tag never show; nothing left means nothing to say.
  assert.equal(
    replyPreview("[主动跟进 12/15]\n\n```sh\nrm -rf x\n```\n\nDone: [the PR](https://example.com/pr/1) is merged.<!--gooko:todo look-->"),
    "[code] Done: the PR is merged.",
  );
  assert.equal(replyPreview("<!--gooko:todo only-->"), "");
  assert.equal(replyPreview(undefined), "");
});

test("the app icon's count is the unread chats with the person's Gooko and assistants plus their tasks stopped on them; a change in those tasks is synced silently", async () => {
  const env = makeTempEnv();
  try {
    const owner = env.store.accounts.owner();
    const mainConvId = `main_${owner.id}`;
    const assistantId = `assistant_${owner.id}_biscuit`;
    env.store.upsertConversation({ id: mainConvId, userId: owner.id, kind: "main", title: "Gooko", cwd: env.dir, ownerConversation: mainConvId });
    env.store.upsertConversation({ id: assistantId, userId: owner.id, kind: "assistant", title: "Biscuit", cwd: env.dir, ownerConversation: mainConvId });
    env.store.upsertConversation({ id: "sess-1", userId: owner.id, kind: "session", title: "Fix", cwd: env.dir, ownerConversation: mainConvId });
    const { device } = env.store.registerDevice("My iPhone");
    const sent: PushDispatchMessage[] = [];
    const transport: PushTransport = {
      send: async (msg) => {
        sent.push(msg);
        return { ok: true, apnsId: "ok" };
      },
      close: () => undefined,
    };
    let blocked = 0;
    const service = new PushService({
      home: env.home,
      store: env.store,
      serverVault: env.vaults.server(),
      presence: { devicesForUser: () => [] },
      transport,
      disabled: false,
      log: () => undefined,
      silentSyncDebounceMs: 10,
      silentSyncMinIntervalMs: 0,
    });
    service.countBlockedTasks(() => blocked);
    const { privateKeyPem } = makeEcP256Pem();
    service.configureDirectApns({ keyId: "ABCDE12345", teamId: "TEAM123456", defaultTopic: "com.example.gooko", privateKeyPem });
    const pushKey = randomBytes(32);
    service.register(device.id, owner.id, {
      mode: "direct",
      environment: "production",
      token: "b".repeat(64),
      topic: "com.example.gooko",
      pushKeyBase64: pushKey.toString("base64"),
      keyVersion: 1,
    });
    const syncedBadge = () => {
      const envelope = JSON.parse(sent.at(-1)!.payloadJson) as { kv: number; sync: string };
      return decryptPushSyncPayload(pushKey, device.id, envelope.kv, envelope.sync);
    };

    // Unread: the person's Gooko and an assistant count, a session does not (its news is its task's); two tasks stop on them.
    env.store.setUnread(mainConvId, true);
    env.store.setUnread(assistantId, true);
    env.store.setUnread("sess-1", true);
    blocked = 2;
    // An app is told it without the conversation it has on screen (src/server-badges.ts).
    assert.deepEqual([service.badgeOf(owner.id), service.badgeOf(owner.id, assistantId), service.badgeOf(owner.id, "sess-1")], [4, 3, 4]);
    service.syncBadge(owner.id);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.pushType, "background");
    assert.deepEqual(syncedBadge(), { v: 1, action: "sync", clearConversationIds: [], badge: 4, sentAt: syncedBadge().sentAt });
    // An alert carries the same count.
    assert.equal(
      await service.notify({
        userId: owner.id,
        conversationId: mainConvId,
        conversationKind: "main",
        senderId: "main",
        title: "Gooko",
        body: "Hi",
        kind: "reply",
      }),
      1,
    );
    assert.equal((JSON.parse(sent.at(-1)!.payloadJson) as { aps: { badge?: number } }).aps.badge, 4);
    // One task is answered: the new count goes out with nothing to clear.
    blocked = 1;
    service.syncBadge(owner.id);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(sent.length, 3);
    assert.equal(syncedBadge().badge, 3);
  } finally {
    env.cleanup();
  }
});
