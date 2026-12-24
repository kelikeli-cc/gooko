// What waits on a person (src/attention/): the store, answering across devices, and the conversation status it makes:
// - SQLite schema v9 `attention` persistence & restart semantics
// - What each kind of input does to an open card, and the hold on other assistants' messages
// - Two-phase `answer` claim across devices & recovery on failure/Stop
// - Stop (cancels question/update, preserves secret)
// - Pure `computeConversationStatus` + change-detecting tracker
// - Unified `gooko_dock` single-event broadcast & visibility while running
// - Extension tool `terminate: true` gating for `ask_user`, `request_update`, `request_secret`
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import gookoBridgeExtension from "../extensions/gooko-bridge.ts";
import { connectHost } from "../extensions/host.ts";
import { createSecretTools } from "../extensions/secret-tools.ts";
import { MemoryAttentionBackend } from "../src/attention/backend.ts";
import { applyInputToAttention, applyPersistedEntriesToAttention } from "../src/attention/rules.ts";
import { ConversationStatusTracker, computeConversationStatus } from "../src/attention/status.ts";
import { AttentionStore } from "../src/attention/store.ts";
import { ConversationHost } from "../src/conversations.ts";
import { type GookoDialogContext, handleGookoDialog } from "../src/gooko/dialog.ts";
import { Gooko } from "../src/gooko.ts";
import type { Dock, ServerMessage } from "../src/protocol.ts";
import { Store } from "../src/store.ts";
import { updatePaths } from "../src/update/report.ts";
import { createUpdateService } from "../src/update/service.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const FAKE_PI = join(import.meta.dirname, "fixtures/fake-agent.mjs");

const SAMPLE_QUESTION_PAYLOAD = {
  callId: "ask-1",
  questions: [
    {
      id: "ask-1:0",
      callId: "ask-1",
      index: 0,
      header: "Release",
      question: "Ship it now?",
      kind: "decision" as const,
      multiSelect: false,
      options: [
        { id: "opt-0", title: "Ship", recommended: true },
        { id: "opt-1", title: "Wait" },
      ],
    },
  ],
};

const SAMPLE_UPDATE_PAYLOAD = {
  request: "upd-1",
  from: "a".repeat(40),
  to: "b".repeat(40),
  source: "origin/main",
  behind: 4,
  subject: "feat: attention table",
};

const SAMPLE_SECRET_PAYLOAD = {
  id: "sec-1",
  conversationId: TEST_MAIN,
  name: "DEPLOY_TOKEN",
  label: "Deploy Token",
  suggestedScope: "session" as const,
  existsInKeychain: true,
  createdAt: 1000,
};

test("SQLite attention table persists question and secret across restart while retiring update on boot", () => {
  const root = scratch("attention-sqlite-restart");
  const dbPath = join(root, "app.sqlite");
  try {
    const store1 = testStore(dbPath);
    store1.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
    store1.attention.open({ id: "ask-1", conversationId: TEST_MAIN, kind: "question", payload: SAMPLE_QUESTION_PAYLOAD });
    store1.attention.open({ id: "sec-1", conversationId: TEST_MAIN, kind: "secret", payload: SAMPLE_SECRET_PAYLOAD });
    store1.attention.open({ id: "upd-2", conversationId: "other", kind: "update", payload: { ...SAMPLE_UPDATE_PAYLOAD, request: "upd-2" } });
    // Opening an update in TEST_MAIN supersedes ask-1 (question and update share one slot), so reopen question in s-2.
    store1.upsertConversation({ id: "s-2", kind: "session", cwd: root, title: "S2", userId: TEST_USER, ownerConversation: TEST_MAIN });
    store1.attention.open({ id: "upd-s2", conversationId: "s-2", kind: "update", payload: { ...SAMPLE_UPDATE_PAYLOAD, request: "upd-s2" } });
    store1.close();

    // Reopen fresh Store on the same SQLite file (simulates server restart).
    const store2 = new Store(dbPath);
    const retired = store2.attention.retireUpdatesOnBoot();
    assert.deepEqual(retired.map((r) => r.id).sort(), ["upd-2", "upd-s2"]);
    assert.equal(store2.attention.get("upd-s2")?.resolution, "retired");
    assert.equal(store2.attention.get("upd-s2")?.resolvedBy, "restart");

    // Question and secret survived restart intact.
    assert.deepEqual(
      store2.attention.openRows(TEST_MAIN).map((r) => r.id),
      ["ask-1", "sec-1"],
    );
    assert.equal(store2.attention.hasOpen("s-2"), false);
    store2.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("input to a conversation with open cards: the owner's resolves them, other assistants' is held, secrets stay apart, and resolving twice changes nothing", () => {
  const changes: string[] = [];
  const unblocked: string[] = [];
  const attn = new AttentionStore(new MemoryAttentionBackend(), { scheduleTimer: false });
  attn.setCallbacks({
    onChanged: (id) => changes.push(id),
    onUnblocked: (id) => unblocked.push(id),
  });

  attn.open({ id: "q1", conversationId: "c1", kind: "question", payload: { ...SAMPLE_QUESTION_PAYLOAD, callId: "q1" } });
  attn.open({ id: "s1", conversationId: "c1", kind: "secret", payload: { ...SAMPLE_SECRET_PAYLOAD, id: "s1", conversationId: "c1" } });

  // 1. Background intents never resolve question or secret.
  for (const intent of ["job", "pr_follow", "notes_wake", "secret_resume", "greet"] as const) {
    assert.deepEqual(applyInputToAttention(attn, { conversationId: "c1", commandKey: `bg-${intent}`, origin: "system", intent }), []);
  }
  assert.deepEqual(
    attn.openRows("c1").map((r) => r.id),
    ["q1", "s1"],
  );

  // 2. Unheld peer cannot supersede q1; after checkPeerHold records peer-a in held_for, peer-a can supersede q1, leaving s1 intact.
  assert.deepEqual(applyInputToAttention(attn, { conversationId: "c1", commandKey: "peer-1", origin: "assistant:peer-a", intent: "peer" }), []);
  assert.equal(attn.openRows("c1").length, 2);

  const hold = attn.checkPeerHold("c1", "peer-a", false);
  assert.equal(hold?.sent, false);
  assert.deepEqual(hold?.pending_questions, ["Release：Ship it now?"]);
  assert.deepEqual(hold?.pending_secret, { name: "DEPLOY_TOKEN", label: "Deploy Token" });
  // Second check from same peer goes through.
  assert.equal(attn.checkPeerHold("c1", "peer-a", false), undefined);
  // Different peer (peer-b) is STILL held!
  assert.equal(attn.checkPeerHold("c1", "peer-b", false)?.sent, false);

  const peerResolved = applyInputToAttention(attn, { conversationId: "c1", commandKey: "peer-2", origin: "assistant:peer-a", intent: "peer" });
  assert.deepEqual(
    peerResolved.map((r) => r.id),
    ["q1"],
  );
  // Secret s1 was NOT touched by peer message; conversation is still blocked.
  assert.deepEqual(
    attn.openRows("c1").map((r) => r.id),
    ["s1"],
  );
  assert.equal(unblocked.length, 0);

  // 3. Owner chat / handover supersedes update, still leaves secret untouched.
  attn.open({ id: "u1", conversationId: "c1", kind: "update", payload: { ...SAMPLE_UPDATE_PAYLOAD, request: "u1" } });
  const chatResolved = applyInputToAttention(attn, { conversationId: "c1", commandKey: "owner-chat", origin: "owner", intent: "chat" });
  assert.deepEqual(
    chatResolved.map((r) => r.id),
    ["u1"],
  );
  assert.deepEqual(
    attn.openRows("c1").map((r) => r.id),
    ["s1"],
  );

  // 4. Resolving secret is idempotent and unblocks once.
  const changeCountBefore = changes.length;
  assert.equal(attn.resolve("s1", "answered", "secret")?.resolution, "answered");
  assert.equal(attn.resolve("s1", "cancelled", "secret"), undefined);
  assert.equal(changes.length, changeCountBefore + 1);
  assert.deepEqual(unblocked, ["c1"]);
});

test("a question the agent goes on without holds nothing and nobody takes its place; only a message that begins a turn closes it", () => {
  const attn = new AttentionStore(new MemoryAttentionBackend(), { scheduleTimer: false });
  const unblocked: string[] = [];
  attn.setCallbacks({ onUnblocked: (id) => unblocked.push(id) });
  const open = () => attn.openRows("c1").map((row) => row.id);
  const ask = (id: string, keepsWorking?: true) =>
    attn.open({
      id,
      conversationId: "c1",
      kind: "question",
      payload: { ...SAMPLE_QUESTION_PAYLOAD, callId: id, ...(keepsWorking ? { keepsWorking } : {}) },
    });
  ask("k1", true);
  ask("k2", true);
  assert.equal(attn.hasBlocking("c1"), false, "background work goes on");
  assert.equal(attn.checkPeerHold("c1", "peer-a", true), undefined, "another assistant's message is not held");
  ask("q1");
  assert.equal(attn.hasBlocking("c1"), true);
  ask("q2");
  assert.deepEqual(open(), ["q2", "k1", "k2"], "a question that waits only replaces one that waited, and shows first");

  const chat = { conversationId: "c1", commandKey: "k", origin: "owner", intent: "chat" } as const;
  applyInputToAttention(attn, { ...chat, joinsTurn: true });
  assert.deepEqual(unblocked, ["c1"], "what waited in the background is looked at again, though these stay open");
  assert.deepEqual(open(), ["k1", "k2"], "the message lets the waiting one go, and may be of something else than the others");
  attn.claimForAnswer("c1", "k1", "answer-1");
  assert.equal(attn.asksWhileWorking("c1"), true);
  assert.equal(attn.openItems("c1")[0]?.id, "k2", "the next card shows while an answer waits for the running turn's next step");
  attn.claimForAnswer("c1", "k2", "answer-2");
  assert.equal(attn.asksWhileWorking("c1"), false, "answered, though the agent has not read it yet");
  applyInputToAttention(attn, chat);
  assert.deepEqual(open(), []);
});

test("Two-phase answer claim blocks second device, recovers on failure, and commits cleanly on Pi accept", async () => {
  const root = scratch("attention-host-claim-stop");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  store.upsertConversation({ id: "c1", kind: "session", cwd: root, title: "Test", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const host = new ConversationHost(home, store, {
    model: "test/mock",
    prepare: async (_argv, env) => ({ argv: [process.execPath, FAKE_PI], env }),
  });
  store.attention.setCallbacks({ onChanged: (id) => host.broadcastDock(id) });

  const docks: Dock[] = [];
  const unsub = host.subscribe("c1", (msg: ServerMessage) => {
    if (msg.t === "snapshot" && msg.draft.dock) docks.push(msg.draft.dock);
    if (msg.t === "live" && (msg.event as { type?: string }).type === "gooko_dock") {
      docks.push((msg.event as { dock: Dock }).dock);
    }
  });

  try {
    // Open question + secret via ask_user dialog and attention.
    await handleGookoDialog({ store, home, host } as unknown as GookoDialogContext, store.conversation("c1")!, "ask_user", {
      callId: "ask-host-1",
      questions: [{ header: "Mode", question: "Pick one?", options: [{ label: "Fast" }, { label: "Safe" }] }],
    });
    assert.equal(store.attention.openItems("c1").length, 1);
    assert.equal(docks.at(-1)?.attention[0]?.id, "ask-host-1");

    // Pre-claim from Device A to simulate an in-flight submission; Device B must be refused cleanly.
    const claimA = store.attention.claimForAnswer("c1", "ask-host-1", "k-dev-a");
    assert.equal(claimA.ok, true);
    const claimedDockItem = docks.at(-1)?.attention[0];
    assert.equal(claimedDockItem?.kind, "question");
    assert.equal(claimedDockItem?.kind === "question" ? claimedDockItem.submitting : undefined, true);

    const devBAck = await host.command("k-dev-b", "c1", {
      type: "answer",
      request: "ask-host-1",
      answers: [{ question: "Pick one?", answer: "Safe" }],
    });
    assert.equal(devBAck.t, "ack");
    assert.equal(devBAck.status, "failed");
    assert.match(devBAck.error ?? "", /already being submitted/);
    // Question is still open and claimed by Device A (refused Device B never touched it).
    assert.equal(store.attention.claimedBy("ask-host-1"), "k-dev-a");

    // Release Device A's claim -> card recovers cleanly without submitting flag.
    store.attention.releaseAnswerClaim("ask-host-1", "k-dev-a");
    assert.equal(store.attention.claimedBy("ask-host-1"), undefined);
    const recoveredDockItem = docks.at(-1)?.attention[0];
    assert.equal(recoveredDockItem?.kind === "question" ? recoveredDockItem.submitting : "wrong", undefined);

    // Real accepted answer commits claim and resolves as "answered".
    const okAck = await host.command("k-real-ans", "c1", {
      type: "answer",
      request: "ask-host-1",
      answers: [{ question: "Pick one?", answer: "Fast" }],
    });
    assert.equal(okAck.t, "ack");
    assert.equal(okAck.status, "accepted");
    assert.equal(store.attention.get("ask-host-1")?.resolution, "answered");

    // Wait for fake-agent turn to settle, then verify Stop: it cancels question/update, preserves secret!
    for (let i = 0; i < 60 && host.isRunning("c1"); i += 1) await new Promise((r) => setTimeout(r, 25));
    store.attention.open({ id: "ask-stop", conversationId: "c1", kind: "question", payload: { ...SAMPLE_QUESTION_PAYLOAD, callId: "ask-stop" } });
    store.attention.open({ id: "sec-stop", conversationId: "c1", kind: "secret", payload: { ...SAMPLE_SECRET_PAYLOAD, id: "sec-stop", conversationId: "c1" } });

    const stopAck = await host.command("k-stop", "c1", { type: "abort" });
    assert.equal(stopAck.t, "ack");
    assert.equal(stopAck.status, "accepted");
    assert.equal(store.attention.get("ask-stop")?.resolution, "cancelled");
    assert.equal(store.attention.get("ask-stop")?.resolvedBy, "stop");
    assert.equal(store.attention.get("sec-stop")?.resolvedAt, null, "Stop must leave open secret untouched");
    assert.deepEqual(
      docks.at(-1)?.attention.map((i) => i.id),
      ["sec-stop"],
    );
  } finally {
    unsub();
    await host.drainAll(5_000);
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("computeConversationStatus and ConversationStatusTracker emit only on real transitions", () => {
  assert.deepEqual(computeConversationStatus({ running: false, openAttention: [] }), { phase: "idle" });
  assert.deepEqual(computeConversationStatus({ running: true, openAttention: ["question", "secret"] }), { phase: "running" });
  assert.deepEqual(computeConversationStatus({ running: false, openAttention: ["secret", "question"] }), {
    phase: "waiting",
    on: ["question", "secret"],
  });

  const tracker = new ConversationStatusTracker();
  const emitted: string[] = [];
  const push = (s: { phase: string; on?: readonly string[] }) => emitted.push(s.on ? `${s.phase}:${s.on.join(",")}` : s.phase);

  assert.equal(tracker.recompute("c1", { running: false, openAttention: [] }, push).changed, true);
  assert.equal(tracker.recompute("c1", { running: false, openAttention: [] }, push).changed, false);
  assert.equal(tracker.recompute("c1", { running: false, openAttention: ["question"] }, push).changed, true);
  assert.equal(tracker.recompute("c1", { running: false, openAttention: ["question", "secret"] }, push).changed, true);
  assert.equal(tracker.recompute("c1", { running: true, openAttention: ["question", "secret"] }, push).changed, true);
  assert.deepEqual(emitted, ["idle", "waiting:question", "waiting:question,secret", "running"]);
});

test("ask_user, request_update, and request_secret return terminate: true ONLY when writing an attention card", async () => {
  const tools = new Map<string, ToolDefinition>();
  const fakeApi = {
    registerTool: (def: ToolDefinition) => tools.set(def.name, def),
    registerCommand: () => undefined,
    on: () => undefined,
    sendMessage: () => undefined,
  } as unknown as ExtensionAPI;

  const prevKind = process.env.GOOKO_KIND;
  const prevConv = process.env.GOOKO_CONVERSATION;
  process.env.GOOKO_KIND = "main";
  process.env.GOOKO_CONVERSATION = TEST_MAIN;
  try {
    gookoBridgeExtension(fakeApi);
  } finally {
    if (prevKind === undefined) delete process.env.GOOKO_KIND;
    else process.env.GOOKO_KIND = prevKind;
    if (prevConv === undefined) delete process.env.GOOKO_CONVERSATION;
    else process.env.GOOKO_CONVERSATION = prevConv;
  }

  let dialogReply: unknown = {};
  connectHost({ ask: async () => dialogReply, log: () => undefined });
  const makeCtx = () => ({ mode: "rpc" }) as never;

  const askTool = tools.get("ask_user")!;
  assert.ok(askTool, "ask_user tool registered");
  // Validation error -> NO terminate.
  const badAsk = (await askTool.execute("c-bad", { questions: [] } as never, undefined, undefined, makeCtx())) as { terminate?: boolean };
  assert.equal(badAsk.terminate, undefined);
  // Valid ask_user written -> terminate: true and NO legacy "End your turn now" string.
  dialogReply = { ok: true, id: "c-ok", questionCount: 1 };
  const okAsk = (await askTool.execute("c-ok", { questions: [{ question: "Proceed?", kind: "approval" }] } as never, undefined, undefined, makeCtx())) as {
    terminate?: boolean;
    content: { text: string }[];
  };
  assert.equal(okAsk.terminate, true);
  assert.equal(okAsk.content[0]?.text.includes("End your turn"), false);

  const updTool = tools.get("request_update")!;
  assert.ok(updTool, "request_update tool registered");
  // up_to_date -> NO terminate.
  dialogReply = { upToDate: true, from: "aaa", to: "aaa", behind: 0 };
  const upToDate = (await updTool.execute("u-1", {} as never, undefined, undefined, makeCtx())) as { terminate?: boolean };
  assert.equal(upToDate.terminate, undefined);
  // Card created (has `request` id) -> terminate: true and NO legacy "End your turn" string.
  dialogReply = { request: "req-upd-9", from: "aaa", to: "bbb", behind: 2, commits: [] };
  const updCard = (await updTool.execute("u-2", {} as never, undefined, undefined, makeCtx())) as {
    terminate?: boolean;
    content: { text: string }[];
  };
  assert.equal(updCard.terminate, true);
  assert.equal(updCard.content[0]?.text.includes("End your turn"), false);

  // request_secret via createSecretTools: already_authorized -> NO terminate; awaiting_owner_secret -> terminate: true.
  let secReply: unknown = {};
  const secretDefs = createSecretTools((async () => secReply) as never, (value: unknown, extra?: { readonly terminate?: true }) => ({
    content: [{ type: "text", text: JSON.stringify(value) }],
    details: value,
    ...extra,
  }));
  const secTool = secretDefs.find((d) => d.name === "request_secret")!;
  assert.ok(secTool, "request_secret tool defined");
  secReply = { ok: true, status: "already_authorized", name: "API_TOKEN" };
  const already = (await secTool.execute("s-1", { name: "API_TOKEN" } as never, undefined, undefined, makeCtx())) as { terminate?: boolean };
  assert.equal(already.terminate, undefined);
  secReply = { ok: true, status: "awaiting_owner_secret", requestId: "sec-1", name: "API_TOKEN" };
  const awaiting = (await secTool.execute("s-2", { name: "API_TOKEN" } as never, undefined, undefined, makeCtx())) as { terminate?: boolean };
  assert.equal(awaiting.terminate, true);

  // Regression: when the server throws and answers `{ error }` without `ok: false`,
  // `ask_user` must NOT return `ok: true` or `terminate: true`.
  dialogReply = { error: "ask_user failed on host" };
  const errAsk = (await askTool.execute("c-err", { questions: [{ question: "Proceed?", kind: "approval" }] } as never, undefined, undefined, makeCtx())) as {
    terminate?: boolean;
    content: { text: string }[];
  };
  assert.equal(errAsk.terminate, undefined);
  assert.equal(JSON.parse(errAsk.content[0]!.text).ok, false);
});

test("Gooko boots cleanly when SQLite has pre-expired secret attention rows", async () => {
  const dir = scratch("attention-boot-expired");
  try {
    const home = testHome(dir);
    const store = testStore(join(dir, "app.sqlite"));
    store.attention.open({
      id: "sec-pre-expired",
      conversationId: TEST_MAIN,
      kind: "secret",
      expiresAt: Date.now() - 60_000,
      payload: {
        id: "sec-pre-expired",
        conversationId: TEST_MAIN,
        name: "EXPIRED_KEY",
        suggestedScope: "session",
        existsInKeychain: false,
        createdAt: Date.now() - 120_000,
      },
    });
    const host = new ConversationHost(home, store, {
      model: "test/mock",
      prepare: async (_argv, env) => ({ argv: [process.execPath, FAKE_PI], env }),
    });
    const gooko = new Gooko(home, store, host, { scheduler: false, autoGreet: false });
    try {
      const expired = store.attention.get("sec-pre-expired");
      assert.equal(expired?.resolution, "expired");
      assert.equal(store.attention.hasOpen(TEST_MAIN), false);
    } finally {
      await gooko.dispose();
      await host.drainAll(1_000);
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("plain owner chat & crash-recovery entry sync never supersede newer question cards", () => {
  let now = 2_000;
  const store = new AttentionStore(new MemoryAttentionBackend(), { now: () => now, scheduleTimer: false });
  const conv = "s-chat";
  // 1) Plain owner `chat` (no commandKey) that already `started` (consumeQueuedUnmarkedOwnerChat returns false):
  now = 2_100;
  store.open({ id: "ask-fresh", conversationId: conv, kind: "question", payload: { ...SAMPLE_QUESTION_PAYLOAD, callId: "ask-fresh" } });
  applyPersistedEntriesToAttention(
    store,
    conv,
    [{ entryId: "e-user-1", entry: { type: "message", message: { role: "user", timestamp: 2_000, content: "deploy?" } }, origin: "owner", intent: "chat" }],
    new Set(),
    () => new Map(),
    { consumeQueuedUnmarkedOwnerChat: () => false },
  );
  assert.equal(store.get("ask-fresh")?.resolvedAt, null, "started plain owner chat must not wipe ask-fresh during #queueSync");

  // 2) Crash recovery: queued marked handover + ask_user in the same synced batch must NOT supersede ask-fresh.
  applyPersistedEntriesToAttention(
    store,
    conv,
    [
      {
        entryId: "e-handover",
        entry: { type: "message", message: { role: "user", timestamp: 2_050, content: "run task" } },
        commandKey: "k-handover",
        origin: "owner",
        intent: "handover",
      },
      {
        entryId: "e-asst",
        entry: { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "ask-fresh", name: "ask_user", arguments: {} }] } },
      },
    ],
    new Set(),
    () => new Map([["k-handover", { disposition: "queued" }]]),
  );
  assert.equal(store.get("ask-fresh")?.resolvedAt, null, "same-batch user entry before ask_user must not supersede ask-fresh");

  // 3) Queued plain owner chat that lands AFTER ask-fresh (timestamp >= createdAt) DOES supersede ask-fresh.
  let queuedCount = 1;
  applyPersistedEntriesToAttention(
    store,
    conv,
    [{ entryId: "e-queued", entry: { type: "message", message: { role: "user", timestamp: 2_500, content: "never mind" } }, origin: "owner", intent: "chat" }],
    new Set(),
    () => new Map(),
    {
      consumeQueuedUnmarkedOwnerChat: () => {
        if (queuedCount <= 0) return false;
        queuedCount -= 1;
        return true;
      },
    },
  );
  assert.equal(store.get("ask-fresh")?.resolution, "superseded");
  assert.equal(queuedCount, 0);
});

test("orphaned claim cleanup, zero-side-effect expiry reads, running peer hold, and update claim guard", async () => {
  let now = 10_000;
  let changed = 0;
  let resolvedCount = 0;
  const attention = new AttentionStore(new MemoryAttentionBackend(), { now: () => now, scheduleTimer: false });
  attention.setCallbacks({
    onChanged: () => {
      changed += 1;
    },
    onResolved: () => {
      resolvedCount += 1;
    },
  });

  // Orphaned claim cleanup: claim released when key is neither inFlight nor queuedKeys.
  attention.open({ id: "q-orphan", conversationId: "c1", kind: "question", payload: SAMPLE_QUESTION_PAYLOAD });
  assert.equal(attention.claimForAnswer("c1", "q-orphan", "k-popped").ok, true);
  assert.equal(attention.claimedBy("q-orphan"), "k-popped");
  // Keep set does NOT include k-popped -> released!
  assert.equal(attention.releaseAnswerClaimsForConversation("c1", new Set(["k-other"])), 1);
  assert.equal(attention.claimedBy("q-orphan"), undefined);

  // Running peer hold: checkPeerHold holds peers on open question even when running=true.
  const hold = attention.checkPeerHold("c1", "asst-peer", true);
  assert.ok(hold && hold.sent === false);
  assert.equal(hold.pending_questions?.length, 1);

  // Zero-side-effect expiry reads: after TTL passes, reads ignore expired items without mutating/firing callbacks.
  attention.open({
    id: "sec-ttl",
    conversationId: "c2",
    kind: "secret",
    expiresAt: now + 1_000,
    payload: { id: "sec-ttl", conversationId: "c2", name: "K", suggestedScope: "session", existsInKeychain: false, createdAt: now },
  });
  const changedBefore = changed;
  const resolvedBefore = resolvedCount;
  now += 2_000;
  assert.equal(attention.hasOpen("c2"), false);
  assert.equal(attention.firstOpenSecret("c2"), undefined);
  assert.equal(changed, changedBefore, "read paths must not fire onChanged");
  assert.equal(resolvedCount, resolvedBefore, "read paths must not mutate/resolve rows");

  // UpdateService claim guard & launch-failure preservation.
  const dir = scratch("attention-update-guard");
  try {
    let shouldFailLaunch = true;
    const home = testHome(dir);
    const svc = createUpdateService({
      home,
      paths: updatePaths(home.root),
      attention,
      now: () => now,
      release: { id: "aaa", mode: "source", version: "0.0.0" },
      plan: async () => ({ ok: true, plan: { from: "aaa", to: "bbb", source: "origin/main", commits: [{ sha: "bbb", subject: "fix" }] } }),
      serviceUnavailable: () => undefined,
      launch: () => {
        if (shouldFailLaunch) throw new Error("spawn failed");
      },
      note: () => undefined,
    });
    try {
      const req = await svc.request("c-upd");
      assert.ok("request" in req);
      // Concurrent Decline holds claim -> Approve must refuse without destroying the card.
      assert.equal(attention.claimForAnswer("c-upd", req.request, "k-decline").ok, true);
      assert.throws(() => svc.start({ request: req.request }), /submitting|提交/);
      assert.equal(attention.findOpenUpdate(req.request)?.id, req.request);
      attention.releaseAnswerClaim(req.request, "k-decline");
      // Launch failure must NOT destroy the open update card.
      assert.throws(() => svc.start({ request: req.request }), /spawn failed/);
      assert.equal(attention.findOpenUpdate(req.request)?.id, req.request);
      // Launch success resolves the card cleanly.
      shouldFailLaunch = false;
      const started = svc.start({ request: req.request });
      assert.ok(started.run);
      assert.equal(attention.get(req.request)?.resolution, "answered");
    } finally {
      svc.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
