// Quiet hours and the day that counts judged emergencies follow the person's own time zone, which their devices report
// in `hello`, not the host's: the host here runs in UTC while the person is in Tokyo or Los Angeles.
process.env.TZ = "UTC";

import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import WebSocket from "ws";
import { ConversationHost } from "../src/conversations.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import { PROTOCOL_VERSION, type ServerMessage } from "../src/protocol.ts";
import type { PushDispatchMessage } from "../src/push/apns.ts";
import type { EncryptedApnsPayload } from "../src/push/crypto.ts";
import { PushService } from "../src/push/service.ts";
import { JUDGED_DAILY_LIMIT, takeJudgedTimeSensitive } from "../src/push/time-sensitive.ts";
import { parseMessage, startServer } from "../src/server.ts";
import { isInQuietHours, savePersonSettings } from "../src/settings.ts";
import { Store } from "../src/store.ts";
import { calendarDay, notePersonTimeZone, personTimeZone, validTimeZone, wallClockMinutes } from "../src/time-zone.ts";
import { ensureTlsIdentity } from "../src/tls.ts";
import { VaultKey } from "../src/vault/envelope.ts";
import { memoryKeyStore } from "../src/vault/master-key.ts";
import { SecretVaults } from "../src/vault/vaults.ts";
import { scratch, TEST_USER, testHome, testStore } from "./helpers.ts";

const NIGHT = { enabled: true, start: "22:00", end: "07:00" };
const at = (iso: string) => new Date(iso).getTime();

test("the host this file runs on is in UTC", () => {
  assert.equal(new Date(at("2026-12-20T14:00:00Z")).getHours(), 14);
});

test("quiet hours follow the person's zone where it and the host's disagree", () => {
  // 14:00 UTC: the host's afternoon, 23:00 in Tokyo, 06:00 in Los Angeles.
  const afternoonUtc = at("2026-12-20T14:00:00Z");
  assert.equal(isInQuietHours(NIGHT, afternoonUtc), false);
  assert.equal(isInQuietHours(NIGHT, afternoonUtc, "Asia/Tokyo"), true);
  assert.equal(isInQuietHours(NIGHT, afternoonUtc, "America/Los_Angeles"), true);
  // 23:30 UTC: the host's night, 08:30 in Tokyo, 15:30 in Los Angeles.
  const nightUtc = at("2026-12-20T23:30:00Z");
  assert.equal(isInQuietHours(NIGHT, nightUtc), true);
  assert.equal(isInQuietHours(NIGHT, nightUtc, "Asia/Tokyo"), false);
  assert.equal(isInQuietHours(NIGHT, nightUtc, "America/Los_Angeles"), false);
});

test("an overnight range starts and ends on the person's clock: start inclusive, end exclusive", () => {
  // Tokyo is UTC+9 all year: 22:00 there is 13:00 UTC, 07:00 there is 22:00 UTC.
  assert.equal(isInQuietHours(NIGHT, at("2026-12-20T12:59:00Z"), "Asia/Tokyo"), false);
  assert.equal(isInQuietHours(NIGHT, at("2026-12-20T13:00:00Z"), "Asia/Tokyo"), true);
  assert.equal(isInQuietHours(NIGHT, at("2026-12-20T15:00:00Z"), "Asia/Tokyo"), true, "past midnight in Tokyo");
  assert.equal(isInQuietHours(NIGHT, at("2026-12-20T21:59:00Z"), "Asia/Tokyo"), true);
  assert.equal(isInQuietHours(NIGHT, at("2026-12-20T22:00:00Z"), "Asia/Tokyo"), false);
  // A daytime range too: 09:00–17:00 in Los Angeles (UTC-8 in December) is 17:00–01:00 UTC.
  const day = { enabled: true, start: "09:00", end: "17:00" };
  assert.equal(isInQuietHours(day, at("2026-12-20T18:00:00Z"), "America/Los_Angeles"), true);
  assert.equal(isInQuietHours(day, at("2026-12-20T12:00:00Z"), "America/Los_Angeles"), false);
  assert.equal(isInQuietHours(day, at("2026-12-20T12:00:00Z")), true, "the host's own noon");
});

test("a zone Intl does not know falls back to the host's", () => {
  for (const zone of ["Mars/Olympus_Mons", "", "not a zone", undefined]) {
    assert.equal(validTimeZone(zone), undefined);
    assert.equal(isInQuietHours(NIGHT, at("2026-12-20T14:00:00Z"), zone), false, `fallback for ${String(zone)}`);
    assert.equal(isInQuietHours(NIGHT, at("2026-12-20T23:30:00Z"), zone), true, `fallback for ${String(zone)}`);
    assert.equal(calendarDay(at("2026-12-20T23:30:00Z"), zone), "2026-12-20");
  }
  assert.equal(validTimeZone("asia/tokyo"), "Asia/Tokyo", "kept under its canonical name");
  assert.equal(wallClockMinutes(at("2026-12-20T14:05:00Z"), "Asia/Tokyo"), 23 * 60 + 5);
  assert.equal(wallClockMinutes(at("2026-12-20T15:05:00Z"), "Asia/Tokyo"), 5, "midnight is 0, not 24");
});

test("the judged emergencies' day rolls over at the person's midnight, not the host's", () => {
  const dir = scratch("time-zone-judged");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  savePersonSettings(home, TEST_USER, { aiTimeSensitive: true });

  // Tokyo: 23:30 on the 20th there (14:30 UTC), then 00:30 on the 21st there, still the 20th on the host.
  notePersonTimeZone(store, TEST_USER, "Asia/Tokyo");
  for (let i = 0; i < JUDGED_DAILY_LIMIT; i += 1) assert.equal(takeJudgedTimeSensitive(home, store, TEST_USER, at("2026-12-20T14:30:00Z")).granted, true);
  assert.deepEqual(takeJudgedTimeSensitive(home, store, TEST_USER, at("2026-12-20T14:45:00Z")), { granted: false, why: "limit" });
  assert.equal(takeJudgedTimeSensitive(home, store, TEST_USER, at("2026-12-20T15:30:00Z")).granted, true, "a new day in Tokyo");

  // Los Angeles: 15:00 on the 20th there (23:00 UTC), then 17:00 there, already the 21st on the host: the same day.
  const other = "u-west";
  savePersonSettings(home, other, { aiTimeSensitive: true });
  notePersonTimeZone(store, other, "America/Los_Angeles");
  for (let i = 0; i < JUDGED_DAILY_LIMIT; i += 1) assert.equal(takeJudgedTimeSensitive(home, store, other, at("2026-12-20T23:00:00Z")).granted, true);
  assert.deepEqual(takeJudgedTimeSensitive(home, store, other, at("2026-12-21T01:00:00Z")), { granted: false, why: "limit" }, "still the 20th there");
  assert.equal(takeJudgedTimeSensitive(home, store, other, at("2026-12-21T08:00:00Z")).granted, true, "midnight in Los Angeles");
});

test("a push at the host's afternoon is silent in the person's night", async () => {
  const dir = scratch("time-zone-push");
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = new Store(join(home.root, "server", "app.sqlite"));
  const vaults = new SecretVaults(home, store, new VaultKey(home.root, memoryKeyStore()));
  const owner = store.accounts.owner();
  const convId = `main_${owner.id}`;
  store.upsertConversation({ id: convId, userId: owner.id, kind: "main", title: "Gooko", cwd: dir, ownerConversation: convId });
  store.setUnread(convId, true);
  const { device } = store.registerDevice("My iPhone");
  const sent: PushDispatchMessage[] = [];
  const service = new PushService({
    home,
    store,
    serverVault: vaults.server(),
    presence: { devicesForUser: () => [] },
    transport: {
      send: async (msg) => {
        sent.push(msg);
        return { ok: true, apnsId: "ok" };
      },
      close: () => undefined,
    },
    now: () => at("2026-12-20T14:00:00Z"),
    disabled: false,
    log: () => undefined,
  });
  try {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    service.configureDirectApns({
      keyId: "ABCDE12345",
      teamId: "TEAM123456",
      defaultTopic: "com.example.gooko",
      privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    });
    service.register(device.id, owner.id, {
      mode: "direct",
      environment: "production",
      token: "d".repeat(64),
      topic: "com.example.gooko",
      pushKeyBase64: randomBytes(32).toString("base64"),
      keyVersion: 1,
    });
    savePersonSettings(home, owner.id, { quietHours: NIGHT });
    notePersonTimeZone(store, owner.id, "Asia/Tokyo");
    const event = {
      userId: owner.id,
      conversationId: convId,
      conversationKind: "main",
      senderId: "main",
      title: "Gooko",
      body: "Done",
      kind: "reply",
    } as const;
    assert.equal(await service.notify(event), 1);
    assert.equal((JSON.parse(sent.at(-1)!.payloadJson) as EncryptedApnsPayload).aps["interruption-level"], "passive");
  } finally {
    service.close();
    store.close();
  }
});

test("hello keeps a zone Intl knows as the person's, the latest device's; an invalid or missing one changes nothing", async () => {
  assert.deepEqual(parseMessage(JSON.stringify({ t: "hello", token: "x", timeZone: "Asia/Tokyo" })), { t: "hello", token: "x", timeZone: "Asia/Tokyo" });
  assert.deepEqual(parseMessage(JSON.stringify({ t: "hello", token: "x", timeZone: 7 })), { t: "hello", token: "x" }, "a hello is not refused for it");

  const dir = scratch("time-zone-hello");
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  const host = new ConversationHost(home, store, { model: "anthropic/claude-sonnet-4-6" });
  const tls = ensureTlsIdentity(join(dir, "tls"));
  const mac = store.registerDevice("Mac");
  const phone = store.registerDevice("iPhone");
  const userId = mac.device.userId;
  const port = 18000 + Math.floor(Math.random() * 20000);
  const server = await startServer({ host, store, tls, port, bind: "127.0.0.1" });
  const hello = (token: string, extra: Record<string, unknown>) =>
    new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${port}`, { rejectUnauthorized: false });
      const timer = setTimeout(() => reject(new Error("no welcome")), 5000);
      ws.on("error", reject);
      ws.on("open", () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL_VERSION, token, platform: "macos", ...extra })));
      ws.on("message", (raw) => {
        if ((JSON.parse(String(raw)) as ServerMessage).t !== "welcome") return;
        clearTimeout(timer);
        ws.close();
        resolve();
      });
    });
  try {
    assert.equal(personTimeZone(store, userId), undefined);
    await hello(mac.token, {});
    assert.equal(personTimeZone(store, userId), undefined, "no zone: nothing is kept");
    await hello(mac.token, { timeZone: "Asia/Tokyo" });
    assert.equal(personTimeZone(store, userId), "Asia/Tokyo");
    await hello(phone.token, { timeZone: "Mars/Olympus_Mons" });
    assert.equal(personTimeZone(store, userId), "Asia/Tokyo", "an invalid zone keeps the last good one");
    await hello(phone.token, {});
    assert.equal(personTimeZone(store, userId), "Asia/Tokyo", "a hello without one keeps it too");
    await hello(phone.token, { timeZone: "America/Los_Angeles" });
    assert.equal(personTimeZone(store, userId), "America/Los_Angeles", "the latest device wins");
  } finally {
    await server.close();
  }
});
