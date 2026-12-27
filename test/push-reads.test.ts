// A read needs a person (docs/plans/2026-12-20-push-notices.md, D9; src/push/reads.ts): `conversations.markRead` from a device
// nobody is at marks nothing and leaves the phone's notification, until that device is in use again.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import WebSocket from "ws";
import { ConversationHost } from "../src/conversations.ts";
import { Gooko } from "../src/gooko.ts";
import { PROTOCOL_VERSION, type ServerMessage } from "../src/protocol.ts";
import { createReadGate, KEPT_READ_WINDOW_MS, ReadGate } from "../src/push/reads.ts";
import type { ClientPresenceSnapshot } from "../src/push/routing.ts";
import { startServer } from "../src/server.ts";
import { ensureTlsIdentity } from "../src/tls.ts";
import { scratch, TEST_USER, testHome, testStore } from "./helpers.ts";

const mac = (state: ClientPresenceSnapshot["state"]): ClientPresenceSnapshot => ({
  deviceId: "d-mac",
  platform: "macos",
  state,
  conversationId: null,
  canNotify: true,
});
const phone = (state: ClientPresenceSnapshot["state"]): ClientPresenceSnapshot => ({
  deviceId: "d-phone",
  platform: "ios",
  state,
  conversationId: null,
  canNotify: false,
});

test("a read from an away device is kept until that device is focused; a gone device loses it; a read elsewhere settles it", () => {
  let devices: ClientPresenceSnapshot[] = [mac("away"), phone("away")];
  const applied: string[] = [];
  const gate = new ReadGate({
    devicesForUser: () => devices,
    apply: (userId, conversationId, reader) => applied.push(`${userId}:${conversationId}:${reader}`),
  });

  assert.equal(gate.markRead("u", "d-mac", "c1"), "kept");
  assert.deepEqual(applied, []);
  // Present (another app in front) is not yet a person looking at Gooko.
  devices = [mac("present"), phone("away")];
  gate.presenceChanged("u");
  assert.deepEqual(applied, []);
  devices = [mac("focused"), phone("away")];
  gate.presenceChanged("u");
  assert.deepEqual(applied, ["u:c1:d-mac"]);
  assert.deepEqual(gate.pendingFor("d-mac"), []);
  gate.presenceChanged("u");
  assert.equal(applied.length, 1, "applied once");

  // A device someone is at (present counts: they are at the Mac) reads at once.
  devices = [mac("present"), phone("away")];
  assert.equal(gate.markRead("u", "d-mac", "c2"), "read");
  assert.deepEqual(applied.at(-1), "u:c2:d-mac");

  // A device not connected at all (no snapshot) is kept too, and dropped when presence finds it still gone.
  devices = [mac("away")];
  assert.equal(gate.markRead("u", "d-phone", "c3"), "kept");
  gate.presenceChanged();
  assert.deepEqual(gate.pendingFor("d-phone"), []);
  devices = [mac("away"), phone("focused")];
  gate.presenceChanged("u");
  assert.equal(applied.length, 2, "a disconnect dropped the kept read");

  // A read another device makes settles what an away device kept for the same conversation.
  devices = [mac("away"), phone("focused")];
  assert.equal(gate.markRead("u", "d-mac", "c4"), "kept");
  assert.equal(gate.markRead("u", "d-phone", "c4"), "read");
  devices = [mac("focused"), phone("focused")];
  gate.presenceChanged("u");
  assert.deepEqual(applied.slice(2), ["u:c4:d-phone"]);
});

test("a kept read lapses: only the race with the device's own state frame is waited for, not its person's return an hour later", () => {
  let now = 1_000_000;
  let devices: ClientPresenceSnapshot[] = [phone("away")];
  const applied: string[] = [];
  const gate = new ReadGate({
    devicesForUser: () => devices,
    apply: (_user, conversationId) => applied.push(conversationId),
    now: () => now,
  });

  // The phone's read overtook its state frame, and the app went to the background before the frame landed.
  assert.equal(gate.markRead("u", "d-phone", "c1"), "kept");
  now += KEPT_READ_WINDOW_MS + 1;
  // Much later the person opens the app on its list: the reply that came meanwhile stays unread.
  devices = [phone("focused")];
  gate.presenceChanged("u");
  assert.deepEqual(applied, []);
  assert.deepEqual(gate.pendingFor("d-phone"), []);

  // Within the window it is the race the keeping is for: applied.
  devices = [phone("away")];
  assert.equal(gate.markRead("u", "d-phone", "c2"), "kept");
  now += KEPT_READ_WINDOW_MS - 1;
  devices = [phone("focused")];
  gate.presenceChanged("u");
  assert.deepEqual(applied, ["c2"]);

  // A lapsed read is dropped at the next presence change even while the device stays away.
  devices = [phone("away")];
  assert.equal(gate.markRead("u", "d-phone", "c3"), "kept");
  now += KEPT_READ_WINDOW_MS + 1;
  gate.presenceChanged("u");
  assert.deepEqual(gate.pendingFor("d-phone"), []);
});

test("the host's own activity is a presence change: kept reads go before the push routing looks again", () => {
  let changed: () => void = () => undefined;
  let devices: ClientPresenceSnapshot[] = [{ ...mac("away"), isLocal: true }];
  const log: string[] = [];
  const gate = createReadGate({
    hostActivity: { onChange: (listener) => (changed = listener) },
    presence: () => ({ devicesForUser: () => devices }),
    host: () => ({ markRead: (id) => log.push(`marked:${id}`) }),
    push: () => ({
      onConversationRead: (_user, id, reader) => log.push(`withdrawn:${id}:${reader}`),
      onPresenceChanged: () => log.push("routing"),
    }),
  });
  // Computer control was at the host: its app counted away, so the click's read waited.
  assert.equal(gate.markRead("u", "d-mac", "c1"), "kept");
  devices = [{ ...mac("focused"), isLocal: true }];
  changed();
  assert.deepEqual(log, ["marked:c1", "withdrawn:c1:d-mac", "routing"]);
});

test("conversations.markRead from a Mac nobody is at leaves the conversation unread and the phone's notification; the person's return reads it", async () => {
  const dir = scratch("push-reads");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  const host = new ConversationHost(home, store, { model: "test/mock" });
  const gooko = new Gooko(home, store, host, { scheduler: false, autoGreet: false });
  const conv = "s-read-1";
  store.upsertConversation({ id: conv, kind: "session", cwd: dir, title: "Fix it", userId: TEST_USER, ownerConversation: `main_${TEST_USER}` });
  const reads: string[] = [];
  const realRead = gooko.push.onConversationRead.bind(gooko.push);
  gooko.push.onConversationRead = (userId, conversationId, reader) => {
    reads.push(`${conversationId}:${reader}`);
    realRead(userId, conversationId, reader);
  };
  const macDevice = store.registerDevice("Mac");
  const phoneDevice = store.registerDevice("iPhone");
  const port = 18000 + Math.floor(Math.random() * 20000);
  const server = await startServer({ host, store, tls: ensureTlsIdentity(join(dir, "tls")), port, bind: "127.0.0.1", gooko });
  gooko.setOnlineDevicesProvider(() => server.onlineDevices(), undefined, undefined, { devicesForUser: (userId) => server.devicesForUser(userId) });

  /** A connected device: `ask` sends a request and resolves with its result. */
  const open = (token: string, platform: "macos" | "ios", state: "focused" | "present" | "away") =>
    new Promise<{ ws: WebSocket; ask: (method: string, params: Record<string, unknown>) => Promise<unknown> }>((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${port}`, { rejectUnauthorized: false });
      const waiting = new Map<string, (result: unknown) => void>();
      let n = 0;
      const ask = (method: string, params: Record<string, unknown>) =>
        new Promise<unknown>((res, rej) => {
          const key = `k${++n}`;
          const timer = setTimeout(() => rej(new Error(`no answer to ${method}`)), 5000);
          waiting.set(key, (result) => {
            clearTimeout(timer);
            res(result);
          });
          ws.send(JSON.stringify({ t: "request", key, method, params }));
        });
      ws.on("message", (raw) => {
        const message = JSON.parse(String(raw)) as ServerMessage;
        if (message.t === "welcome") resolve({ ws, ask });
        if (message.t === "response") {
          if (message.error) throw new Error(message.error.message);
          waiting.get(message.key)?.(message.result);
        }
      });
      ws.on("error", reject);
      ws.on("open", () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL_VERSION, token, platform, state })));
    });
  const unread = () => store.conversation(conv)?.unread;

  try {
    store.setUnread(conv, true);
    const desk = await open(macDevice.token, "macos", "away");
    // The Mac idled into `away` with Gooko still in front: its read waits.
    assert.deepEqual(await desk.ask("conversations.markRead", { id: conv }), { pending: true });
    assert.equal(unread(), true, "nobody at the Mac: still unread");
    assert.deepEqual(reads, [], "the phone keeps its notification");

    // Still nobody there (another app in front is `present`, not looking at Gooko): nothing yet.
    await desk.ask("client.setState", { state: "present", canNotify: true });
    assert.equal(unread(), true);
    // The person is back at Gooko: the kept read is applied, with the Mac as reader.
    await desk.ask("client.setState", { state: "focused", conversationId: conv, canNotify: true });
    assert.equal(unread(), false);
    assert.deepEqual(reads, [`${conv}:${macDevice.device.id}`]);

    // A device someone is at reads at once.
    store.setUnread(conv, true);
    assert.deepEqual(await desk.ask("conversations.markRead", { id: conv }), {});
    assert.equal(unread(), false);
    assert.equal(reads.length, 2);

    // A phone whose `conversations.markRead` overtakes its own state frame: kept, then read once it says it is in front.
    store.setUnread(conv, true);
    const pocket = await open(phoneDevice.token, "ios", "away");
    assert.deepEqual(await pocket.ask("conversations.markRead", { id: conv }), { pending: true });
    assert.equal(unread(), true);
    await pocket.ask("client.setState", { state: "focused", conversationId: conv });
    assert.equal(unread(), false);
    assert.deepEqual(reads.at(-1), `${conv}:${phoneDevice.device.id}`);

    // A device that disconnects loses its kept read: coming back later does not read what arrived meanwhile.
    store.setUnread(conv, true);
    await desk.ask("client.setState", { state: "away", canNotify: true });
    assert.deepEqual(await desk.ask("conversations.markRead", { id: conv }), { pending: true });
    const closed = new Promise((resolve) => desk.ws.once("close", resolve));
    desk.ws.close();
    await closed;
    await new Promise((resolve) => setTimeout(resolve, 50));
    const back = await open(macDevice.token, "macos", "away");
    await back.ask("client.setState", { state: "focused", conversationId: conv, canNotify: true });
    assert.equal(unread(), true, "the dropped read was not applied");
    assert.equal(reads.length, 3);
    back.ws.close();
    pocket.ws.close();
  } finally {
    await server.close();
    await gooko.dispose();
    // The server's side of each socket closes a moment later, and says so to presence, which reads the store.
    await new Promise((resolve) => setTimeout(resolve, 100));
    store.close();
  }
});
