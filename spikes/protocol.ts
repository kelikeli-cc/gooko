// The client protocol: projection, snapshot + updates, idempotent commands, reconnect, abort, kill -9
// (docs/architecture.md, "Client protocol").
// Server and two clients in one process over a real WebSocket on loopback.
//   node spikes/protocol.ts
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { ConversationHost } from "../src/conversations.ts";
import { ensurePersonPiDir } from "../src/gooko/person.ts";
import { type GookoHome, gookoHome, prepareHome } from "../src/home.ts";
import { type ClientMessage, PROTOCOL_VERSION, type ProjectedEntry, type ServerMessage } from "../src/protocol.ts";
import { startServer } from "../src/server.ts";
import { Store } from "../src/store.ts";
import { ensureTlsIdentity } from "../src/tls.ts";
import { check, summary } from "./lib.ts";

// People live in a throwaway root (their Pi folder links to Gooko's login); sessions stay in ~/.gooko/sessions.
const home: GookoHome = { ...gookoHome(), root: mkdtempSync(join(tmpdir(), "gooko-p0-4-root-")) };
prepareHome(home);
const dbDir = mkdtempSync(join(tmpdir(), "gooko-p0-4-db-"));
const store = new Store(join(dbDir, "app.sqlite"));
const host = new ConversationHost(home, store, { model: process.env.GOOKO_P0_MODEL ?? "anthropic/claude-sonnet-5-5" });
const repo = mkdtempSync(join(tmpdir(), "gooko-p0-4-repo-"));
execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
const conv = `p0-4-${Date.now().toString(36)}`;
const owner = store.accounts.owner().id;
ensurePersonPiDir(home, owner);
host.create(conv, "session", repo, "P0.4", owner);

const paired = store.redeemPairingCode(store.createPairingCode(owner), "p0-4");
if (!paired.ok) throw new Error("pairing failed");
const token = paired.token;
const port = 48000 + Math.floor(Math.random() * 1000);
const localSecret = "s".repeat(64);
const wss = await startServer({ host, store, tls: ensureTlsIdentity(join(dbDir, "tls")), port, bind: "127.0.0.1", localSecret });

/** A test client that keeps the conversation view the way the app will: snapshot, then numbered updates. */
class Client {
  readonly name: string;
  socket!: WebSocket;
  entries = new Map<number, ProjectedEntry>();
  epoch = 0;
  seq = 0;
  gaps = 0;
  snapshots = 0;
  live: unknown[] = [];
  acks: Extract<ServerMessage, { t: "ack" }>[] = [];
  constructor(name: string) {
    this.name = name;
  }
  async connect(): Promise<void> {
    // Test client only: the certificate is not pinned here (spikes/remote.ts covers pinning).
    this.socket = new WebSocket(`wss://127.0.0.1:${port}`, { rejectUnauthorized: false });
    await new Promise<void>((resolve, reject) => {
      this.socket.onopen = () => resolve();
      this.socket.onerror = () => reject(new Error("connect failed"));
    });
    const welcomed = this.next((m) => m.t === "welcome");
    this.socket.onmessage = (event) => this.#on(JSON.parse(String(event.data)) as ServerMessage);
    this.send({ t: "hello", protocol: PROTOCOL_VERSION, token });
    await welcomed;
    const snap = this.next((m) => m.t === "snapshot");
    this.send({ t: "subscribe", conversation: conv });
    await snap;
  }
  send(message: ClientMessage): void {
    this.socket.send(JSON.stringify(message));
  }
  #waiters: { test: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];
  next(test: (m: ServerMessage) => boolean, timeoutMs = 300_000): Promise<ServerMessage> {
    return new Promise((resolve, reject) => {
      const waiter = { test, resolve };
      this.#waiters.push(waiter);
      setTimeout(() => {
        this.#waiters = this.#waiters.filter((w) => w !== waiter);
        reject(new Error(`${this.name}: timeout`));
      }, timeoutMs);
    });
  }
  #on(message: ServerMessage): void {
    if (message.t === "snapshot") {
      this.snapshots += 1;
      this.epoch = message.epoch;
      this.seq = message.seq;
      this.entries = new Map(message.entries.map((e) => [e.seq, e]));
    } else if (message.t === "entry" || message.t === "live" || message.t === "state") {
      if (message.epoch !== this.epoch || message.seq !== this.seq + 1) {
        // Gap or new epoch: the app would subscribe again for a fresh snapshot.
        this.gaps += 1;
        this.send({ t: "subscribe", conversation: conv });
      } else this.seq = message.seq;
      if (message.t === "entry") this.entries.set(message.entry.seq, message.entry);
      if (message.t === "live") this.live.push(message.event);
    } else if (message.t === "ack") this.acks.push(message);
    for (const waiter of [...this.#waiters]) {
      if (waiter.test(message)) {
        this.#waiters = this.#waiters.filter((w) => w !== waiter);
        waiter.resolve(message);
      }
    }
  }
}

const settled = (client: Client) => client.next((m) => m.t === "live" && (m.event as { type: string }).type === "agent_settled");
const roles = (client: Client) => [...client.entries.values()].map((e) => e.kind);

const a = new Client("A");
const b = new Client("B");
await a.connect();
await b.connect();
check("two clients subscribed, each got a snapshot", a.snapshots === 1 && b.snapshots === 1);

// 1. Same command sent twice (a client retry): runs once.
const doneA = settled(a);
const doneB = settled(b);
a.send({ t: "command", key: "k1", conversation: conv, command: { type: "prompt", message: "Reply with the single word ALPHA." } });
a.send({ t: "command", key: "k1", conversation: conv, command: { type: "prompt", message: "Reply with the single word ALPHA." } });
await Promise.all([doneA, doneB]);
await new Promise((resolve) => setTimeout(resolve, 500));
const statuses = a.acks
  .filter((ack) => ack.key === "k1")
  .map((ack) => ack.status)
  .sort();
check("retried command acknowledged once, the retry as duplicate", JSON.stringify(statuses) === JSON.stringify(["accepted", "duplicate"]), statuses.join(","));
check("one user message stored for the two sends", roles(a).filter((r) => r === "user").length === 1, roles(a).join(","));
check(
  "both clients have the same entries, no gaps",
  a.gaps === 0 && b.gaps === 0 && JSON.stringify([...a.entries.keys()]) === JSON.stringify([...b.entries.keys()]),
  `${a.entries.size} entries`,
);
check(
  "live text deltas reached the clients",
  a.live.some((e) => (e as { type: string }).type === "message_update"),
);

// 1b. Two different prompts at once: both acknowledged, both run (the second after the first), Chinese text intact.
const userCount = () => roles(a).filter((r) => r === "user").length;
const usersBefore = userCount();
// A queued follow-up continues the same agent run, so there may be one agent_settled for both.
const bothSettled = settled(a);
a.send({ t: "command", key: "k1b", conversation: conv, command: { type: "prompt", message: "只回复两个字：你好" } });
a.send({ t: "command", key: "k1c", conversation: conv, command: { type: "prompt", message: "只回复两个字：再见" } });
await bothSettled;
for (let i = 0; i < 60 && userCount() < usersBefore + 2; i++) await new Promise((resolve) => setTimeout(resolve, 1000));
await new Promise((resolve) => setTimeout(resolve, 800));
const acks2 = a.acks.filter((ack) => ack.key === "k1b" || ack.key === "k1c").map((ack) => ack.status);
check(
  "two different prompts at once: both accepted and both stored",
  acks2.length === 2 && acks2.every((s) => s === "accepted") && userCount() === usersBefore + 2,
  `${acks2.join(",")}; users ${usersBefore}→${userCount()}`,
);
const projected = JSON.stringify([...a.entries.values()]);
check(
  "Chinese text arrives intact (no replacement characters)",
  projected.includes("你好") && projected.includes("再见") && !projected.includes("\uFFFD") && !projected.includes("�"),
);

// 2. Client B drops mid-run and reconnects: its snapshot catches up.
const bravoDone = settled(a);
a.send({ t: "command", key: "k2", conversation: conv, command: { type: "prompt", message: "Write three short sentences about rivers." } });
await a.next((m) => m.t === "live" && (m.event as { type: string }).type === "message_update");
b.socket.close();
await bravoDone;
const b2 = new Client("B2");
await b2.connect();
check(
  "reconnected client's snapshot matches the live client",
  JSON.stringify([...b2.entries.keys()]) === JSON.stringify([...a.entries.keys()]),
  `${b2.entries.size} vs ${a.entries.size}`,
);

// 3. Abort mid-answer: the stopped answer stays in the projection.
const abortDone = settled(a);
a.send({ t: "command", key: "k3", conversation: conv, command: { type: "prompt", message: "Count from 1 to 300 in English words, one per line." } });
await a.next(
  (m) =>
    m.t === "live" &&
    (m.event as { type: string; assistantMessageEvent?: { type: string } }).type === "message_update" &&
    (m.event as { assistantMessageEvent: { type: string } }).assistantMessageEvent.type === "text_delta",
);
await new Promise((resolve) => setTimeout(resolve, 1500));
a.send({ t: "command", key: "k4", conversation: conv, command: { type: "abort" } });
await abortDone;
await new Promise((resolve) => setTimeout(resolve, 500));
const last = [...a.entries.values()].at(-1);
check(
  "aborted answer stored with its partial text",
  last?.kind === "assistant" && last.stop?.kind === "aborted" && last.parts.some((p) => p.type === "text" && Boolean(p.text)),
  `${last?.kind} ${last?.kind === "assistant" ? last.stop?.kind : ""}`,
);
const b3 = new Client("B3");
await b3.connect();
check("a fresh client sees the aborted answer", JSON.stringify([...b3.entries.keys()]) === JSON.stringify([...a.entries.keys()]));

// 4. kill -9 during a run, then continue: Pi resumes from its session file, the projection has no duplicates or holes.
const killedRun = a.next((m) => m.t === "live" && (m.event as { type: string }).type === "message_update");
a.send({ t: "command", key: "k5", conversation: conv, command: { type: "prompt", message: "Write ten short sentences about mountains." } });
await killedRun;
host.kill(conv);
await a.next((m) => m.t === "state" && !m.state.running);
const resumedSnap = a.next((m) => m.t === "snapshot");
const resumedDone = settled(a);
a.send({ t: "command", key: "k6", conversation: conv, command: { type: "prompt", message: "Reply with the single word OMEGA." } });
await resumedSnap;
await resumedDone;
await new Promise((resolve) => setTimeout(resolve, 500));
const entryIds = store.entries(conv, 10_000).map((row) => row.entryId);
const piIds = await host.sessionEntryIds(conv);
check("epoch advanced after the restart", a.epoch >= 2, `epoch ${a.epoch}`);
check(
  "projection equals Pi's session entries after kill -9 and resume",
  JSON.stringify(entryIds) === JSON.stringify(piIds),
  `${entryIds.length} projected, ${piIds.length} in the session`,
);
check("the turn after the restart is stored", roles(a).at(-1) === "assistant" && /omega/i.test(JSON.stringify([...a.entries.values()].at(-1))));

// 5. pair_local (valid vs wrong secret) and devices.createPairing (issue and redeem).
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
check("pair_local rejects wrong secret", badLocal.t === "pair_failed" && badLocal.reason === "unauthorized");
const okLocal = await pairReply({ t: "pair_local", secret: localSecret, name: "Local" });
check("pair_local issues device token for valid secret", okLocal.t === "paired" && Boolean(store.deviceByToken(okLocal.token)));

const created = a.next((m) => m.t === "response" && m.key === "pair-req");
a.send({ t: "request", key: "pair-req", method: "devices.createPairing", params: {} });
const createdReply = (await created) as Extract<ServerMessage, { t: "response" }>;
const offer = createdReply.result as { code?: string; link?: string } | undefined;
check("devices.createPairing returns a pairing link and code", Boolean(offer?.code && offer?.link?.startsWith("gooko://pair#")));
const redeemed = offer?.code ? await pairReply({ t: "pair", code: offer.code, name: "Remote" }) : undefined;
check("code from devices.createPairing can be redeemed by a new client", redeemed?.t === "paired" && Boolean(store.deviceByToken(redeemed.token)));

for (const client of [a, b2, b3]) client.socket.close();
await host.drainAll();
await wss.close();
summary();
process.exit();
