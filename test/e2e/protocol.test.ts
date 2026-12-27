// End-to-end client protocol test over real WSS + real agents with a scripted zero-quota provider.
// Graduates `spikes/protocol.ts` into CI with full temp GOOKO_HOME isolation, ephemeral port, and zero model API calls.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { ConversationHost } from "../../src/conversations.ts";
import { ensurePersonPiDir } from "../../src/gooko/person.ts";
import { gookoHome, prepareHome } from "../../src/home.ts";
import { type ClientMessage, PROTOCOL_VERSION, type ProjectedEntry, type ServerMessage } from "../../src/protocol.ts";
import { startServer } from "../../src/server.ts";
import { Store } from "../../src/store.ts";
import { ensureTlsIdentity } from "../../src/tls.ts";

const SCRIPTED_EXT = fileURLToPath(new URL("../fixtures/scripted-provider-ext.ts", import.meta.url));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const addr = probe.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

class E2EClient {
  readonly name: string;
  readonly #port: number;
  readonly #token: string;
  readonly #conv: string;
  socket!: WebSocket;
  entries = new Map<number, ProjectedEntry>();
  epoch = 0;
  seq = 0;
  gaps = 0;
  snapshots = 0;
  live: unknown[] = [];
  acks: Extract<ServerMessage, { t: "ack" }>[] = [];
  #waiters: { test: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];

  constructor(name: string, port: number, token: string, conv: string) {
    this.name = name;
    this.#port = port;
    this.#token = token;
    this.#conv = conv;
  }

  async connect(): Promise<void> {
    this.socket = new WebSocket(`wss://127.0.0.1:${this.#port}`, { rejectUnauthorized: false });
    await new Promise<void>((resolve, reject) => {
      this.socket.onopen = () => resolve();
      this.socket.onerror = () => reject(new Error(`${this.name}: connect failed`));
    });
    const welcomed = this.next((m) => m.t === "welcome");
    this.socket.onmessage = (event) => this.#on(JSON.parse(String(event.data)) as ServerMessage);
    this.send({ t: "hello", protocol: PROTOCOL_VERSION, token: this.#token });
    await welcomed;
    const snap = this.next((m) => m.t === "snapshot");
    this.send({ t: "subscribe", conversation: this.#conv });
    await snap;
  }

  send(message: ClientMessage): void {
    this.socket.send(JSON.stringify(message));
  }

  next(predicate: (m: ServerMessage) => boolean, timeoutMs = 30_000): Promise<ServerMessage> {
    return new Promise((resolve, reject) => {
      const waiter = { test: predicate, resolve };
      this.#waiters.push(waiter);
      const timer = setTimeout(() => {
        this.#waiters = this.#waiters.filter((w) => w !== waiter);
        reject(new Error(`${this.name}: timeout waiting for server message`));
      }, timeoutMs);
      const original = waiter.resolve;
      waiter.resolve = (msg) => {
        clearTimeout(timer);
        original(msg);
      };
    });
  }

  close(): void {
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) this.socket.close();
  }

  #on(message: ServerMessage): void {
    if (message.t === "snapshot") {
      this.snapshots += 1;
      this.epoch = message.epoch;
      this.seq = message.seq;
      this.entries = new Map(message.entries.map((e) => [e.seq, e]));
    } else if (message.t === "entry" || message.t === "live" || message.t === "state") {
      if (message.epoch !== this.epoch || message.seq !== this.seq + 1) {
        this.gaps += 1;
        this.send({ t: "subscribe", conversation: this.#conv });
      } else {
        this.seq = message.seq;
      }
      if (message.t === "entry") this.entries.set(message.entry.seq, message.entry);
      if (message.t === "live") this.live.push(message.event);
    } else if (message.t === "ack") {
      this.acks.push(message);
    }
    for (const waiter of [...this.#waiters]) {
      if (waiter.test(message)) {
        this.#waiters = this.#waiters.filter((w) => w !== waiter);
        waiter.resolve(message);
      }
    }
  }
}

const settled = (client: E2EClient) => client.next((m) => m.t === "live" && (m.event as { type?: string }).type === "agent_settled");
const roles = (client: E2EClient) => [...client.entries.values()].map((e) => e.kind);

test("real Pi E2E protocol: sync, idempotency, concurrent prompts, reconnect, abort, kill -9 recovery, and pairing", { timeout: 90_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "gooko-e2e-protocol-"));
  const home = gookoHome({ GOOKO_HOME: root });
  prepareHome(home);
  const store = new Store(join(root, "app.sqlite"));
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);

  const host = new ConversationHost(home, store, { model: "gooko-scripted/default", stopTimeoutMs: 5_000 });
  host.setHooks({
    launch: async () => ({
      agent: { extensions: [SCRIPTED_EXT] },
      appendSystemPrompt: "Scripted E2E protocol test.",
    }),
  });

  const conv = "e2e-protocol-conv";
  const owner = store.accounts.owner().id;
  ensurePersonPiDir(home, owner);
  host.create(conv, "session", repo, "E2E Protocol", owner);

  const paired = store.redeemPairingCode(store.createPairingCode(owner), "e2e-client");
  assert.equal(paired.ok, true);
  if (!paired.ok) return;

  const port = await freePort();
  const localSecret = "s".repeat(64);
  const wss = await startServer({ host, store, tls: ensureTlsIdentity(join(root, "tls")), port, bind: "127.0.0.1", localSecret });
  const clients: E2EClient[] = [];

  try {
    const a = new E2EClient("A", port, paired.token, conv);
    const b = new E2EClient("B", port, paired.token, conv);
    clients.push(a, b);
    await a.connect();
    await b.connect();
    assert.equal(a.snapshots, 1);
    assert.equal(b.snapshots, 1);

    // 1. Idempotent retry: same command key sent twice runs once.
    const doneA = settled(a);
    const doneB = settled(b);
    a.send({ t: "command", key: "k1", conversation: conv, command: { type: "prompt", message: "Reply ALPHA" } });
    a.send({ t: "command", key: "k1", conversation: conv, command: { type: "prompt", message: "Reply ALPHA" } });
    await Promise.all([doneA, doneB]);
    await new Promise((resolve) => setTimeout(resolve, 150));

    const statuses = a.acks
      .filter((ack) => ack.key === "k1")
      .map((ack) => ack.status)
      .sort();
    assert.deepEqual(statuses, ["accepted", "duplicate"]);
    assert.equal(roles(a).filter((r) => r === "user").length, 1);
    assert.equal(a.gaps, 0);
    assert.equal(b.gaps, 0);
    assert.deepEqual([...a.entries.keys()], [...b.entries.keys()]);
    assert.ok(a.live.some((e) => (e as { type?: string }).type === "message_update"));

    // 1b. Two distinct prompts at once + Chinese text integrity.
    const userCount = () => roles(a).filter((r) => r === "user").length;
    const usersBefore = userCount();
    const bothSettled = settled(a);
    a.send({ t: "command", key: "k1b", conversation: conv, command: { type: "prompt", message: "只回复两个字：你好" } });
    a.send({ t: "command", key: "k1c", conversation: conv, command: { type: "prompt", message: "只回复两个字：再见" } });
    await bothSettled;
    for (let i = 0; i < 40 && userCount() < usersBefore + 2; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const acks2 = a.acks.filter((ack) => ack.key === "k1b" || ack.key === "k1c").map((ack) => ack.status);
    assert.deepEqual(acks2, ["accepted", "accepted"]);
    assert.equal(userCount(), usersBefore + 2);
    const projectedJson = JSON.stringify([...a.entries.values()]);
    assert.ok(projectedJson.includes("你好"));
    assert.ok(projectedJson.includes("再见"));
    assert.ok(!projectedJson.includes("\uFFFD"));

    // 2. Client B drops mid-run and reconnects: snapshot catches up identically.
    const bravoDone = settled(a);
    a.send({ t: "command", key: "k2", conversation: conv, command: { type: "prompt", message: "rivers summary" } });
    await a.next((m) => m.t === "live" && (m.event as { type?: string }).type === "message_update");
    b.close();
    await bravoDone;
    const b2 = new E2EClient("B2", port, paired.token, conv);
    clients.push(b2);
    await b2.connect();
    assert.deepEqual([...b2.entries.keys()], [...a.entries.keys()]);

    // 3. Abort mid-stream: partial text stays stored with stopReason === "aborted".
    const abortDone = settled(a);
    a.send({ t: "command", key: "k3", conversation: conv, command: { type: "prompt", message: "[HOLD_STREAM] count numbers" } });
    await a.next(
      (m) =>
        m.t === "live" &&
        (m.event as { type?: string; assistantMessageEvent?: { type?: string } }).type === "message_update" &&
        (m.event as { assistantMessageEvent?: { type?: string } }).assistantMessageEvent?.type === "text_delta",
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    a.send({ t: "command", key: "k4", conversation: conv, command: { type: "abort" } });
    await abortDone;
    await new Promise((resolve) => setTimeout(resolve, 150));
    const last = [...a.entries.values()].at(-1);
    assert.equal(last?.kind, "assistant");
    assert.equal(last.stop?.kind, "aborted");
    assert.ok(last.parts.some((c) => c.type === "text" && Boolean(c.text)));

    const b3 = new E2EClient("B3", port, paired.token, conv);
    clients.push(b3);
    await b3.connect();
    assert.deepEqual([...b3.entries.keys()], [...a.entries.keys()]);

    // 4. kill -9 mid-run and resume: epoch advances and projection equals Pi's session entries.
    const killedDelta = a.next((m) => m.t === "live" && (m.event as { type?: string }).type === "message_update");
    a.send({ t: "command", key: "k5", conversation: conv, command: { type: "prompt", message: "[SLOW_STREAM] mountains" } });
    await killedDelta;
    host.kill(conv);
    await a.next((m) => m.t === "state" && !m.state.running);
    const resumedSnap = a.next((m) => m.t === "snapshot");
    const resumedDone = settled(a);
    a.send({ t: "command", key: "k6", conversation: conv, command: { type: "prompt", message: "Reply OMEGA" } });
    await resumedSnap;
    await resumedDone;
    await new Promise((resolve) => setTimeout(resolve, 150));

    const entryIds = store.entries(conv, 10_000).map((row) => row.entryId);
    const piIds = await host.sessionEntryIds(conv);
    assert.ok(a.epoch >= 2, `expected epoch >= 2, got ${a.epoch}`);
    assert.deepEqual(entryIds, piIds);
    assert.equal(roles(a).at(-1), "assistant");
    assert.match(JSON.stringify([...a.entries.values()].at(-1)), /OMEGA/i);

    // 5. pair_local (bad vs good secret) and devices.createPairing redemption.
    const pairReply = (message: ClientMessage) =>
      new Promise<ServerMessage>((resolve, reject) => {
        const ws = new WebSocket(`wss://127.0.0.1:${port}`, { rejectUnauthorized: false });
        ws.once("open", () => ws.send(JSON.stringify(message)));
        ws.once("message", (data) => {
          ws.close();
          resolve(JSON.parse(String(data)) as ServerMessage);
        });
        ws.once("error", reject);
      });
    const badLocal = await pairReply({ t: "pair_local", secret: "wrong", name: "Bad" });
    assert.equal(badLocal.t, "pair_failed");
    assert.equal(badLocal.reason, "unauthorized");
    const okLocal = await pairReply({ t: "pair_local", secret: localSecret, name: "Local" });
    assert.equal(okLocal.t, "paired");
    assert.ok(store.deviceByToken(okLocal.token));

    const created = a.next((m) => m.t === "response" && m.key === "pair-req");
    a.send({ t: "request", key: "pair-req", method: "devices.createPairing", params: {} });
    const createdReply = (await created) as Extract<ServerMessage, { t: "response" }>;
    const offer = createdReply.result as { code?: string; link?: string } | undefined;
    assert.ok(offer?.code && offer?.link?.startsWith("gooko://pair#"));
    const redeemed = await pairReply({ t: "pair", code: offer.code, name: "Remote" });
    assert.equal(redeemed.t, "paired");
    assert.ok(store.deviceByToken(redeemed.token));
  } finally {
    for (const client of clients) client.close();
    await host.drainAll(5_000);
    await wss.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
