// Time-sensitive notifications: an emergency is loud at any
// hour and does not wait for a desktop; it is agreed on a routine or an agent's capped judgment, apart from waking.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import type { DesktopNotification, ScheduleInfo } from "../src/protocol.ts";
import type { PushDispatchMessage } from "../src/push/apns.ts";
import { buildEncryptedApnsEnvelope, type EncryptedApnsPayload } from "../src/push/crypto.ts";
import { type ClientPresenceSnapshot, type PushNotifyEvent, PushService } from "../src/push/service.ts";
import { JUDGED_DAILY_LIMIT, TimeSensitiveReplies, takeJudgedTimeSensitive } from "../src/push/time-sensitive.ts";
import { notifyPushForSettled } from "../src/push/triggers.ts";
import { validateScheduleInput } from "../src/routines/scheduler.ts";
import { savePersonSettings } from "../src/settings.ts";
import { Store } from "../src/store.ts";
import { VaultKey } from "../src/vault/envelope.ts";
import { memoryKeyStore } from "../src/vault/master-key.ts";
import { SecretVaults } from "../src/vault/vaults.ts";
import { TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const DAY = 24 * 3600_000;

function tempStore() {
  const dir = mkdtempSync(join(tmpdir(), "gooko-time-sensitive-"));
  return { dir, home: testHome(dir), store: testStore(join(dir, "app.sqlite")), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("an emergency sounds in quiet hours, reaches the phone at once with a Mac in use, and waits only for whoever is looking", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-time-sensitive-push-"));
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = new Store(join(home.root, "server", "app.sqlite"));
  const vaults = new SecretVaults(home, store, new VaultKey(home.root, memoryKeyStore()));
  const owner = store.accounts.owner();
  const convId = `main_${owner.id}`;
  store.upsertConversation({ id: convId, userId: owner.id, kind: "main", title: "Gooko", cwd: dir, ownerConversation: convId });
  const { device } = store.registerDevice("My iPhone");
  const sent: PushDispatchMessage[] = [];
  const shown: DesktopNotification[] = [];
  const logged: string[] = [];
  let liveDevices: ClientPresenceSnapshot[] = [];
  let clock = new Date("2026-12-12T23:30:00").getTime();
  const service = new PushService({
    home,
    store,
    serverVault: vaults.server(),
    presence: { devicesForUser: () => liveDevices, notifyDesktop: (_id, notification) => shown.push(notification) },
    transport: {
      send: async (msg) => {
        sent.push(msg);
        return { ok: true, apnsId: "ok" };
      },
      close: () => undefined,
    },
    now: () => clock,
    disabled: false,
    ackWaitMs: 20,
    log: (line) => logged.push(line),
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
    savePersonSettings(home, owner.id, { quietHours: { enabled: true, start: "22:00", end: "09:00" } });
    const event: PushNotifyEvent = {
      userId: owner.id,
      conversationId: convId,
      conversationKind: "main",
      senderId: "main",
      title: "Gooko",
      body: "The deploy is down",
      kind: "reply",
      timeSensitive: "judged",
    };
    const aps = (msg: PushDispatchMessage) => (JSON.parse(msg.payloadJson) as EncryptedApnsPayload).aps;
    store.setUnread(convId, true);

    // At the Mac in quiet hours, Gooko in front on another conversation: shown there with a sound, and the phone at once.
    liveDevices = [{ deviceId: "mac", platform: "macos", state: "focused", conversationId: "elsewhere", canNotify: true }];
    assert.equal(await service.notify(event), 1);
    assert.deepEqual(shown.at(-1), { conversationId: convId, title: "Gooko", body: "The deploy is down", kind: "reply", timeSensitive: true });
    assert.equal(aps(sent[0]!)["interruption-level"], "time-sensitive");
    assert.equal(aps(sent[0]!).sound, "default");
    assert.equal(sent[0]!.priority, undefined, "APNs priority 10");
    assert.match(logged.at(-1)!, /push main_\S+ reply time-sensitive \(judged\): phone now: sent 1; devices: macos:focused; desktop notified: 1$/);

    // A normal reply at the same moment stays quiet and waits for the Mac.
    const { timeSensitive: _, ...normal } = event;
    liveDevices = [{ deviceId: "mac", platform: "macos", state: "present", conversationId: null, canNotify: true }];
    assert.equal(await service.notify(normal), 0);
    assert.equal(shown.at(-1)!.quiet, true);

    // Someone is looking at it: no banner anywhere, and the phone waits; still unread after the wait, it goes (never held
    // for a desktop in use).
    liveDevices = [{ deviceId: "mac", platform: "macos", state: "focused", conversationId: convId, canNotify: true }];
    const before = shown.length;
    const sentBefore = sent.length;
    assert.equal(await service.notify(event), 0);
    assert.equal(shown.length, before);
    // A later reply in the same conversation replaces its words, not how loud it is.
    assert.equal(await service.notify(normal), 0);
    clock += 25;
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(sent.length, sentBefore + 1);
    assert.equal(aps(sent.at(-1)!)["interruption-level"], "time-sensitive");
    // Its own collapse id: a quieter push of the conversation never replaces or coalesces it at APNs.
    const envelope = (level: "active" | "time-sensitive") =>
      buildEncryptedApnsEnvelope({ key: Buffer.alloc(32, 1), deviceId: "d", kv: 1, payload: { ...event, title: "t", body: "b" }, level }).collapseId;
    assert.notEqual(envelope("time-sensitive"), envelope("active"));

    // Waiting for whoever looked, then they leave and a normal reply comes: it goes at once, as loud. The Mac had the
    // emergency on screen when it came, so the reply shows there as an ordinary one, quiet in quiet hours.
    liveDevices = [{ deviceId: "mac", platform: "macos", state: "focused", conversationId: convId, canNotify: true }];
    assert.equal(await service.notify(event), 0);
    liveDevices = [{ deviceId: "mac", platform: "macos", state: "away", conversationId: null, canNotify: true }];
    assert.equal(await service.notify(normal), 1);
    assert.equal(aps(sent.at(-1)!)["interruption-level"], "time-sensitive");
    assert.equal(shown.at(-1)!.timeSensitive, undefined);
    assert.equal(shown.at(-1)!.quiet, true);
  } finally {
    service.close();
    vaults.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("routing: an emergency does not wait for a desktop in use, only for whoever is looking", async () => {
  const { plan, raise } = await import("../src/push/routing.ts");
  // Whether a new notice of the event has the phone wait (`plan`), as `evaluatePushRoute` decided before notices.
  const evaluatePushRoute = (
    devices: readonly ClientPresenceSnapshot[],
    event: { conversationId: string; timeSensitive?: "judged" },
    alwaysPushToPhone: boolean,
  ): "defer" | "send" => {
    const base = { userId: "u", conversationKind: "main", senderId: "main", title: "Gooko", body: "Done", kind: "reply" } as const;
    const notice = raise(undefined, { ...base, ...event }, 0)!;
    return plan(notice, devices, ["phone"], { alwaysPushToPhone }, 0).phone === "now" ? "send" : "defer";
  };
  const mac = (state: "focused" | "present", conversationId: string | null = null): ClientPresenceSnapshot => ({
    deviceId: "mac",
    platform: "macos",
    state,
    conversationId,
    canNotify: true,
  });
  const urgent = { conversationId: "c", timeSensitive: "judged" as const };
  assert.equal(evaluatePushRoute([mac("present")], { conversationId: "c" }, false), "defer");
  assert.equal(evaluatePushRoute([mac("present")], urgent, false), "send");
  assert.equal(evaluatePushRoute([mac("focused", "elsewhere")], urgent, false), "send");
  assert.equal(evaluatePushRoute([mac("focused", "c")], urgent, false), "defer");
  assert.equal(evaluatePushRoute([mac("focused", "c")], urgent, true), "defer", "looking at it beats always-to-phone");
  assert.equal(evaluatePushRoute([], urgent, false), "send");
});

test("an agent's own emergencies are capped per day and can be turned off", () => {
  const { home, store, cleanup } = tempStore();
  try {
    const now = new Date("2026-12-12T10:00:00").getTime();
    for (let i = 0; i < JUDGED_DAILY_LIMIT; i += 1)
      assert.deepEqual(takeJudgedTimeSensitive(home, store, TEST_USER, now), { granted: true, left: JUDGED_DAILY_LIMIT - i - 1 });
    assert.deepEqual(takeJudgedTimeSensitive(home, store, TEST_USER, now + 3600_000), { granted: false, why: "limit" });
    assert.equal(takeJudgedTimeSensitive(home, store, "someone-else", now).granted, true, "each person has their own");
    assert.equal(takeJudgedTimeSensitive(home, store, TEST_USER, now + DAY).granted, true, "a new day");
    savePersonSettings(home, TEST_USER, { aiTimeSensitive: false });
    assert.deepEqual(takeJudgedTimeSensitive(home, store, TEST_USER, now + 2 * DAY), { granted: false, why: "off" });
    // A mark left by a turn that never settled does not make a reply half an hour later loud.
    let clock = now;
    const marks = new TimeSensitiveReplies(() => clock);
    marks.mark("c");
    clock += 31 * 60_000;
    assert.equal(marks.take("c"), false);
    marks.mark("c");
    assert.equal(marks.take("c"), true);
    assert.equal(marks.take("c"), false);
  } finally {
    cleanup();
  }
});

test("notify_owner: waking is apart from loudness; agreed on the routine, or the run's judgment with a reason", async () => {
  const { dir, home, store, cleanup } = tempStore();
  try {
    const make = (id: string, timeSensitive: boolean): ScheduleInfo => ({
      ...validateScheduleInput({ userId: TEST_USER, id, name: id, kind: "manual", prompt: "p", timeSensitive }),
      lastRunAt: null,
      createdAt: 0,
      updatedAt: 0,
    });
    const agreed = make("deploy-watch", true);
    const plain = make("daily", false);
    store.upsertSchedule(agreed);
    store.upsertSchedule(plain);
    assert.equal(store.getSchedule("deploy-watch")?.timeSensitive, true);
    assert.equal(store.getSchedule("daily")?.timeSensitive, undefined);
    store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
    for (const id of ["run-a", "run-b"]) store.upsertConversation({ id, kind: "run", cwd: dir, title: id, userId: TEST_USER, ownerConversation: TEST_MAIN });
    const pushed: PushNotifyEvent[] = [];
    const wakes: boolean[] = [];
    const ctx = {
      home,
      store,
      host: { listChanged: () => undefined },
      activeRuns: new Map([
        ["run-a", { schedule: agreed, notified: false, deadline: Date.now() + 60_000 }],
        ["run-b", { schedule: plain, notified: false, deadline: Date.now() + 60_000 }],
      ]),
      routineTargetConversation: () => TEST_MAIN,
      noteTo: (_target: string, _subject: string, _text: string, options: { wake?: boolean }) => wakes.push(options.wake === true),
      push: {
        notify: async (event: PushNotifyEvent) => {
          pushed.push(event);
          return 1;
        },
        timeSensitiveReplies: new TimeSensitiveReplies(),
      },
    } as unknown as Parameters<typeof handleGookoDialog>[0];
    const notify = (run: string, extra: Record<string, unknown> = {}) =>
      handleGookoDialog(ctx, store.conversation(run)!, "notify_owner", { title: "Deploy", body: "It is down.", ...extra }) as Promise<Record<string, unknown>>;

    // Agreed: time-sensitive with no argument, and pushed at once even when it also wakes the conversation.
    assert.deepEqual(await notify("run-a", { wake: true }), { notified: true, timeSensitive: true });
    assert.equal(pushed.at(-1)?.timeSensitive, "agreed");
    assert.equal(wakes.at(-1), true);

    // The old name still wakes; a waking finding without an emergency is left to the woken reply.
    const count = pushed.length;
    await notify("run-b", { urgent: true });
    assert.equal(wakes.at(-1), true);
    assert.equal(pushed.length, count);

    // The run's own judgment needs a reason, then counts against the day's cap.
    await assert.rejects(notify("run-b", { time_sensitive: true }), /reason is required/);
    assert.deepEqual(await notify("run-b", { time_sensitive: true, reason: "The site is down for everyone." }), { notified: true, timeSensitive: true });
    assert.equal(pushed.at(-1)?.timeSensitive, "judged");
    assert.equal(wakes.at(-1), false);
    savePersonSettings(home, TEST_USER, { aiTimeSensitive: false });
    const off = await notify("run-b", { time_sensitive: true, reason: "Still down." });
    assert.equal(off.notified, true);
    assert.match(String(off.note), /turned off/);
    assert.equal(pushed.at(-1)?.timeSensitive, undefined, "sent as a normal notification");

    // With the switch off an assistant cannot make a routine time-sensitive either; it may turn one off.
    const scheduleCtx = {
      ...ctx,
      saveSchedule: (input: Parameters<typeof validateScheduleInput>[0]) => {
        const saved = { ...validateScheduleInput(input), lastRunAt: null, createdAt: 0, updatedAt: 0 };
        store.upsertSchedule(saved);
        return saved;
      },
      secrets: { knownPermanentNames: () => [] },
      host: { listChanged: () => undefined, broadcastDock: () => undefined },
    } as unknown as Parameters<typeof handleGookoDialog>[0];
    const save = (extra: Record<string, unknown>) =>
      handleGookoDialog(scheduleCtx, store.conversation(TEST_MAIN)!, "save_schedule", { id: "daily", ...extra }) as Promise<{
        schedule: ScheduleInfo;
        note: string;
      }>;
    const refused = await save({ time_sensitive: true });
    assert.equal(refused.schedule.timeSensitive, undefined);
    assert.match(refused.note, /turned off time-sensitive notifications/);
    assert.equal((await save({ id: "deploy-watch", time_sensitive: false })).schedule.timeSensitive, undefined);
    savePersonSettings(home, TEST_USER, { aiTimeSensitive: true });
    assert.equal((await save({ time_sensitive: true })).schedule.timeSensitive, true);
  } finally {
    cleanup();
  }
});

test("mark_time_sensitive: the reply of that turn is pushed as an emergency, once, even from a delegated assistant", async () => {
  const { dir, home, store, cleanup } = tempStore();
  try {
    const assistant = `assistant_${TEST_USER}_ops`;
    store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
    store.upsertConversation({ id: assistant, kind: "assistant", cwd: dir, title: "Ops", userId: TEST_USER, ownerConversation: TEST_MAIN });
    store.setFollowUp(assistant, true);
    const pushed: PushNotifyEvent[] = [];
    const push = {
      notify: async (event: PushNotifyEvent) => {
        pushed.push(event);
        return 1;
      },
      timeSensitiveReplies: new TimeSensitiveReplies(),
    } as unknown as PushService;
    const ctx = { home, store, push } as unknown as Parameters<typeof handleGookoDialog>[0];
    const reply = (text: string, how: { manualAbort?: boolean; continuing?: boolean } = {}) => {
      const fromSeq = store.entries(assistant, 1).at(-1)?.seq ?? 0;
      store.appendEntries(assistant, [
        { id: `e-${fromSeq + 1}`, type: "message", message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } } as { id: string },
      ]);
      notifyPushForSettled({
        home,
        store,
        host: { lastClient: () => undefined } as never,
        push,
        row: store.conversation(assistant)!,
        run: { fromSeq, actors: [] },
        manualAbort: how.manualAbort === true,
        continuing: how.continuing === true,
      });
    };

    await assert.rejects(handleGookoDialog(ctx, store.conversation(assistant)!, "mark_time_sensitive", {}), /reason is required/);
    const mark = () =>
      handleGookoDialog(ctx, store.conversation(assistant)!, "mark_time_sensitive", { reason: "Payments fail." }) as Promise<Record<string, unknown>>;
    assert.equal((await mark()).marked, true);
    // Twice in a turn takes one of the day's few.
    assert.equal((await mark()).note, "Already marked for this turn.");
    assert.deepEqual(takeJudgedTimeSensitive(home, store, TEST_USER), { granted: true, left: 1 });
    // The turn goes on (after an MCP change): the mark waits for its end.
    reply("Checking…", { continuing: true });
    await new Promise((r) => setImmediate(r));
    assert.equal(pushed.length, 0);
    reply("Payments are failing.");
    await new Promise((r) => setImmediate(r));
    assert.equal(pushed.length, 1, "a delegated reply is pushed when marked");
    assert.equal(pushed[0]!.timeSensitive, "judged");
    reply("All good again.");
    await new Promise((r) => setImmediate(r));
    assert.equal(pushed.length, 1, "the mark went with that reply; the next is the owner's to tell");
    // Stopped by its person: the mark goes, unsent, and does not reach the next turn.
    store.setFollowUp(assistant, false);
    push.timeSensitiveReplies.mark(assistant);
    reply("Stopped.", { manualAbort: true });
    assert.equal(push.timeSensitiveReplies.has(assistant), false);
    reply("Later.");
    await new Promise((r) => setImmediate(r));
    assert.equal(pushed.length, 2);
    assert.equal(pushed[1]!.timeSensitive, undefined);
  } finally {
    cleanup();
  }
});
