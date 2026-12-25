// End-to-end tests of where an input came from: structured origin/intent/details persistence, non-mutating legacy tag stripping,
// degraded projection without details, `answer` command wire parsing and round-trip, zero-marker owner chat,
// SQLite-backed queue recovery, and `ack.disposition`.

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { MemoryAttentionBackend } from "../src/attention/backend.ts";
import { applyInputToAttention } from "../src/attention/rules.ts";
import { AttentionStore } from "../src/attention/store.ts";
import { interruptedFallbackText, prepareCommandInput } from "../src/conversation-input.ts";
import { applyQueueMutation, type TrackedQueuedItem } from "../src/conversation-queue.ts";
import { ConversationHost } from "../src/conversations.ts";
import { projectEntries } from "../src/entry-projection-batch.ts";
import { formatCommandKeyMarker } from "../src/gooko/input-format.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import type { AnswerItem, InputDetails, ServerMessage } from "../src/protocol.ts";
import { parseMessage } from "../src/server-parse.ts";
import { isTriggerIntent } from "../src/shared/timeline-events.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const FAKE_PI = fileURLToPath(new URL("./fixtures/fake-agent.mjs", import.meta.url));

async function until(check: () => boolean, what: string, ms = 6000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

test("projection strips legacy pre-v8 tags without mutating stored JSON and degrades cleanly without details", (t) => {
  const root = scratch("origin-legacy-projection");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "app.sqlite");
  const home = testHome(root);

  const store = testStore(path);
  t.after(() => store.close());
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: "assistant_pip", kind: "assistant", cwd: root, title: "Pip", userId: TEST_USER, ownerConversation: TEST_MAIN });

  const checkDb = new DatabaseSync(path);
  t.after(() => checkDb.close());
  const now = Date.now();
  const insertEntry = checkDb.prepare(
    "INSERT INTO entries (conversation_id, seq, entry_id, entry_type, role, custom_type, entry, timestamp_ms, origin, intent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const userJson = (id: string, text: string) => JSON.stringify({ type: "message", id, message: { role: "user", content: [{ type: "text", text }] } });

  insertEntry.run(TEST_MAIN, 1, "u1", "message", "user", null, userJson("u1", "Plain owner chat"), now, "owner", "chat");
  insertEntry.run(TEST_MAIN, 2, "u2", "message", "user", null, userJson("u2", "[From assistant Pip]\nDone!"), now + 1, "assistant:assistant_pip", "peer");
  insertEntry.run(TEST_MAIN, 3, "u3", "message", "user", null, userJson("u3", "A background command ended."), now + 2, "system", "job");
  insertEntry.run(TEST_MAIN, 4, "u4", "message", "user", null, userJson("u4", "PR #7 failed."), now + 3, "system", "pr_follow");
  insertEntry.run(TEST_MAIN, 5, "u5", "message", "user", null, userJson("u5", "已回复你的问题：\n- **Plan**: Ship it"), now + 4, "owner", "answer");
  insertEntry.run(
    TEST_MAIN,
    6,
    "u6",
    "message",
    "user",
    null,
    userJson("u6", "任务页：把「清理缓存」交给你来做（任务 task_1，项目 acme-app）"),
    now + 5,
    "owner",
    "handover",
  );

  const rows = store.entries(TEST_MAIN);

  // Rows without a command: the sender comes from `origin` and `intent`, the stored entry JSON is not changed,
  // and a row without details still projects.
  const projected = projectEntries(home, store, TEST_MAIN, rows);
  const bySeq = (seq: number) => projected.find((e) => e.seq === seq)!;
  const user1 = bySeq(1);
  assert.equal(user1.kind, "user");
  assert.equal(user1.peer, undefined);
  assert.equal(user1.text, "Plain owner chat");

  const user2 = bySeq(2);
  assert.equal(user2.kind, "user");
  assert.equal(user2.peer?.conversationId, "assistant_pip");
  assert.equal(user2.peer?.name, "Pip");
  assert.equal(user2.text, "Done!");

  const trig3 = bySeq(3);
  assert.equal(trig3.kind, "trigger");
  assert.equal(trig3.intent, "job");
  assert.equal(trig3.details, undefined);
  assert.equal(trig3.body, "A background command ended.");
  assert.equal(isTriggerIntent(trig3.intent), true);
  assert.deepEqual(trig3.line, { label: "job" });

  const trig6 = bySeq(6);
  assert.equal(trig6.kind, "trigger");
  assert.equal(trig6.intent, "handover");
  assert.deepEqual(trig6.line, { label: "named", name: "Task handed over" });

  const user5 = bySeq(5);
  assert.equal(user5.kind, "user");
  assert.equal(user5.text, "已回复你的问题：\n- **Plan**: Ship it");

  // The stored entry still holds what the model read, prefix included.
  const rawStored = (checkDb.prepare("SELECT entry FROM entries WHERE conversation_id = ? AND seq = 2").get(TEST_MAIN) as { entry: string }).entry;
  assert.ok(rawStored.includes("[From assistant Pip]"));
});

test("parseMessage validates structured `answer` commands and rejects malformed payloads", () => {
  const valid = parseMessage(
    JSON.stringify({
      t: "command",
      key: "k-ans-1",
      conversation: "c1",
      language: "zh-CN",
      command: {
        type: "answer",
        request: "call-42",
        answers: [
          { header: "  Mode  ", question: "  Which mode? ", answer: "  Fast ", skipped: false },
          { question: "Extra?", answer: "跳过", skipped: true },
        ],
        note: "  keep it brief  ",
      },
    }),
  );
  assert.deepEqual(valid, {
    t: "command",
    key: "k-ans-1",
    conversation: "c1",
    language: "zh-CN",
    command: {
      type: "answer",
      request: "call-42",
      answers: [
        { header: "Mode", question: "Which mode?", answer: "Fast", skipped: false },
        { question: "Extra?", answer: "跳过", skipped: true },
      ],
      note: "keep it brief",
    },
  });

  // Invalid cases
  assert.equal(
    parseMessage(
      JSON.stringify({ t: "command", key: "k1", conversation: "c1", command: { type: "answer", request: "  ", answers: [{ question: "Q", answer: "A" }] } }),
    ),
    undefined,
  );
  assert.equal(
    parseMessage(JSON.stringify({ t: "command", key: "k1", conversation: "c1", command: { type: "answer", request: "r1", answers: [] } })),
    undefined,
  );
  assert.equal(
    parseMessage(
      JSON.stringify({ t: "command", key: "k1", conversation: "c1", command: { type: "answer", request: "r1", answers: [{ question: "Q", answer: "  " }] } }),
    ),
    undefined,
  );
  assert.equal(
    parseMessage(
      JSON.stringify({
        t: "command",
        key: "k1",
        conversation: "c1",
        command: { type: "answer", request: "r1", answers: [{ question: "Q", answer: "A", skipped: "yes" }] },
      }),
    ),
    undefined,
  );
  assert.equal(
    parseMessage(
      JSON.stringify({
        t: "command",
        key: "k1",
        conversation: "c1",
        command: { type: "answer", request: "r1", answers: Array.from({ length: 33 }, (_, i) => ({ question: `Q${i}`, answer: "A" })) },
      }),
    ),
    undefined,
  );
});

test("ConversationHost round-trips zero-marker owner chat, structured `answer`, `job`, `peer`, `ack.disposition`, and SQLite queue recovery", async (t) => {
  const dir = scratch("origin-host-roundtrip");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  const host = new ConversationHost(home, store, {
    model: "test/mock",
    stopTimeoutMs: 300,
    prepare: async (_argv, env) => ({ argv: [process.execPath, FAKE_PI], env }),
  });
  host.create("c1", "assistant", dir, "Helper", TEST_USER);
  host.create("assistant_pip", "assistant", dir, "Pip", TEST_USER);
  const frames: ServerMessage[] = [];
  host.watchConversation("c1", (frame) => frames.push(frame));

  try {
    const entryRole = (e: { readonly entry: unknown }) => (e.entry as { message?: { role?: string } }).message?.role;
    // 1. Owner chat: zero markers in Pi & SQLite, disposition = "started", projected `from` omitted.
    const chatAck = await host.command("k-chat", "c1", { type: "prompt", message: "hello plain" });
    assert.deepEqual(chatAck, { t: "ack", key: "k-chat", status: "accepted", disposition: "started" });
    await until(() => store.entries("c1").some((e) => entryRole(e) === "user") && !host.isRunning("c1"), "chat turn to settle");

    const chatEntryRow = store.entries("c1").find((e) => entryRole(e) === "user");
    assert.ok(chatEntryRow);
    assert.equal(chatEntryRow.origin, "owner");
    assert.equal(chatEntryRow.intent, "chat");
    assert.equal(JSON.stringify(chatEntryRow.entry).includes("<!--gooko:"), false, "owner chat carries zero markers");
    const chatProjected = projectEntries(home, store, "c1", [chatEntryRow])[0]!;
    assert.equal(chatProjected.kind, "user");
    assert.equal(chatProjected.peer, undefined);

    // 2. Owner `answer` command: server formats text, persists structured `answers`/`details`, strips cmd marker on projection.
    store.attention.open({
      id: "call-99",
      conversationId: "c1",
      kind: "question",
      payload: {
        callId: "call-99",
        questions: [
          {
            id: "call-99:0",
            callId: "call-99",
            index: 0,
            header: "发布",
            question: "立刻发版吗？",
            kind: "decision",
            multiSelect: false,
            options: [
              { id: "opt-0", title: "先跑测试" },
              { id: "opt-1", title: "直接发" },
            ],
          },
        ],
      },
    });
    const answers: AnswerItem[] = [
      { header: "发布", question: "立刻发版吗？", answer: "先跑测试" },
      { question: "备注", answer: "跳过", skipped: true },
    ];
    const ansAck = await host.command(
      "k-ans",
      "c1",
      { type: "answer", request: "call-99", answers, note: "晚点再看" },
      {
        deviceId: "d1",
        userId: TEST_USER,
        role: "owner",
        deviceName: "Mac",
        isLocal: true,
        platform: "macos",
        language: "zh-CN",
        remoteAddress: "",
        connectedAt: 0,
        lastActiveAt: 0,
      },
    );
    assert.deepEqual(ansAck, { t: "ack", key: "k-ans", status: "accepted", disposition: "started" });
    await until(() => store.entries("c1").some((e) => e.commandKey === "k-ans") && !host.isRunning("c1"), "answer turn to settle");

    const ansRow = store.entries("c1").find((e) => e.commandKey === "k-ans")!;
    assert.equal(ansRow.origin, "owner");
    assert.equal(ansRow.intent, "answer");
    assert.ok(JSON.stringify(ansRow.entry).includes("<!--gooko:cmd k-ans-->"), "raw SQLite entry keeps command key marker");

    const ansProjected = projectEntries(home, store, "c1", [ansRow])[0]!;
    assert.equal(ansProjected.kind, "user");
    assert.deepEqual(ansProjected.answers, [
      { header: "发布", question: "立刻发版吗？", answer: "先跑测试" },
      { question: "备注", answer: "跳过", skipped: true },
    ]);
    assert.equal(ansProjected.text.includes("<!--gooko:cmd"), false, "wire projection strips command key marker");
    assert.ok(ansProjected.text.includes("已回复以上问题："));
    assert.ok(ansProjected.text.includes("晚点再看"));

    // 3. Peer message with includeAssistantPrefix + system job details: structured projection & disposition = "steered"/"queued".
    const holdAck = await host.command("k-hold", "c1", { type: "prompt", message: "hold" });
    assert.deepEqual(holdAck, { t: "ack", key: "k-hold", status: "accepted", disposition: "started" });
    await until(() => host.isRunning("c1"), "hold run to start");

    const steerAck = await host.command(
      "k-steer-peer",
      "c1",
      { type: "steer", message: "Check the logs" },
      undefined,
      { kind: "assistant", conversationId: "assistant_pip" },
      false,
      {
        origin: "assistant:assistant_pip",
        intent: "peer",
        sender: { kind: "assistant", id: "pip", conversationId: "assistant_pip", name: "Pip" },
        includeAssistantPrefix: true,
      },
    );
    assert.deepEqual(steerAck, { t: "ack", key: "k-steer-peer", status: "accepted", disposition: "steered" });

    const jobDetails: InputDetails = {
      kind: "job",
      jobs: [{ id: "job_12345678", description: "Build", outcome: "exited with code 0", exitCode: 0, failed: false, duration: "2s" }],
      failed: false,
    };
    const followAck = await host.command("k-job", "c1", { type: "follow_up", message: "A background command ended." }, undefined, { kind: "system" }, false, {
      origin: "system",
      intent: "job",
      sender: { kind: "system", id: "jobs", conversationId: "c1", name: "Background command" },
      details: jobDetails,
    });
    assert.deepEqual(followAck, { t: "ack", key: "k-job", status: "accepted", disposition: "queued" });

    // 4. What the model reads of an assistant's message names it; what the person reads does not.
    const preparedPeer = prepareCommandInput(
      home,
      "k-steer-peer",
      "c1",
      { type: "steer", message: "Check the logs" },
      { kind: "assistant", conversationId: "assistant_pip" },
      undefined,
      {
        origin: "assistant:assistant_pip",
        intent: "peer",
        sender: { kind: "assistant", id: "pip", conversationId: "assistant_pip", name: "Pip" },
        includeAssistantPrefix: true,
      },
    );
    assert.ok(preparedPeer.rawMessage.includes("[From assistant Pip]\nCheck the logs"), "the peer marker written for the model is English");
    assert.equal(preparedPeer.displayText, "Check the logs");

    await host.command("k-stop", "c1", { type: "abort" });
    await until(() => !host.isRunning("c1"), "hold run to abort");
  } finally {
    await host.drainAll(1000);
    store.close();
  }
});

test("a plain message is bound to its own command by what the agent says, not by its words", (t) => {
  const root = scratch("sent-as");
  const store = testStore(join(root, "app.sqlite"));
  t.after(() => store.close());
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  for (const key of ["k1", "k2"]) {
    store.recordCommand(key, TEST_MAIN, { type: "prompt", message: "ok" }, { origin: "owner", intent: "chat" });
    store.setCommandState(key, "sent");
  }
  const said = (id: string, sentAs?: string) => ({
    type: "message",
    id,
    ...(sentAs ? { sentAs } : {}),
    message: { role: "user", content: [{ type: "text", text: "ok" }] },
  });
  // The second one's agent took it first; an id of no command, and one already taken, say nothing.
  const added = store.appendEntries(TEST_MAIN, [said("m1", "k2"), said("m2", "an-extension"), said("m3", "k2")]);
  assert.deepEqual(
    added.map((entry) => entry.commandKey),
    ["k2", undefined, undefined],
  );
  const projected = projectEntries(testHome(root), store, TEST_MAIN, added);
  assert.deepEqual(
    projected.map((entry) => entry.kind === "user" && entry.key),
    ["k2", undefined, undefined],
  );
});

test("a routine's run shows what its person wrote, not what Gooko adds for the model, and a marker they wrote stays", (t) => {
  const root = scratch("sent-as-shown");
  const store = testStore(join(root, "app.sqlite"));
  t.after(() => store.close());
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const shown = (key: string, text: string) => {
    store.recordCommand(key, TEST_MAIN, { type: "prompt", message: text }, { origin: "owner", intent: "chat" });
    store.setCommandState(key, "sent");
    const said = { type: "message", id: `m-${key}`, sentAs: key, message: { role: "user", content: [{ type: "text", text }] } };
    const added = store.appendEntries(TEST_MAIN, [said]);
    const [entry] = projectEntries(testHome(root), store, TEST_MAIN, added);
    return entry?.kind === "user" ? entry.text : entry?.kind;
  };
  assert.equal(shown("routine-1", "Write the report.\n\n<routine-run>\nScheduled run at 09:45.\n</routine-run>"), "Write the report.");
  assert.equal(shown("k1", "<!--gooko:cmd x--> is what I see"), "<!--gooko:cmd x--> is what I see");
});

test("input origin regressions: no key spoofing, literal plain-chat preserved, invalid keys rejected, queued answer immutable, ProjectedEntry.from.intent honored", (t) => {
  const root = scratch("origin-regressions");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  t.after(() => store.close());
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });

  // 1. Key replay / spoofing prevention & plain-chat literal preservation.
  const jobDetails: InputDetails = {
    kind: "job",
    jobs: [{ id: "job_a", description: "Build", outcome: "exited with code 0", exitCode: 0, failed: false }],
    failed: false,
  };
  store.recordCommand("k-real-job", TEST_MAIN, { type: "prompt", message: "ended" }, { origin: "system", intent: "job", details: jobDetails });
  const msg = (id: string, text: string) => ({ type: "message", id, message: { role: "user", content: [{ type: "text", text }] } });
  const [realJob, spoofReplay, literalChat] = store.appendEntries(TEST_MAIN, [
    msg("m1", formatCommandKeyMarker("k-real-job", "Real job ended")),
    msg("m2", formatCommandKeyMarker("k-real-job", "Spoofed replay of claimed job key")),
    msg("m3", "<!--gooko:cmd unknown-key-->\nDiscussing markers in plain chat"),
  ]);
  assert.equal(realJob?.commandKey, "k-real-job");
  assert.equal(realJob?.origin, "system");
  assert.equal(realJob?.intent, "job");
  // Replay of already-claimed key is treated as plain owner chat, never inherits system origin or job details.
  assert.equal(spoofReplay?.commandKey, undefined);
  assert.equal(spoofReplay?.origin, "owner");
  assert.equal(spoofReplay?.intent, "chat");
  // Plain owner chat discussing literal HTML comment markers keeps its verbatim text on projection.
  assert.equal(literalChat?.commandKey, undefined);
  const projected = projectEntries(home, store, TEST_MAIN, [realJob!, spoofReplay!, literalChat!]);
  assert.equal(projected[0]!.kind, "trigger");
  assert.equal(projected[1]!.kind, "user");
  assert.equal(projected[2]!.kind, "user");
  assert.ok(projected[2]!.text.startsWith("<!--gooko:cmd unknown-key-->"));

  // 2. Invalid command/request keys with empty string, whitespace, or angle brackets are rejected.
  for (const badKey of ["", "a b", "k>1", "k<1", "a\nb"]) {
    assert.equal(parseMessage(JSON.stringify({ t: "command", key: badKey, conversation: "c1", command: { type: "prompt", message: "hi" } })), undefined);
    assert.equal(parseMessage(JSON.stringify({ t: "request", key: badKey, method: "list_sessions", params: {} })), undefined);
  }

  // 3. Queued `answer` cannot be edited by personOnly mutation.
  const ansItem: TrackedQueuedItem = {
    id: "q-ans",
    commandKey: "k-ans",
    mode: "follow_up",
    text: "Replied: Q: A",
    rawMessage: formatCommandKeyMarker("k-ans", "Replied: Q: A"),
    origin: "owner",
    intent: "answer",
    answers: [{ question: "Q", answer: "A" }],
    fromPerson: true,
    createdAt: 1,
  };
  const editRes = applyQueueMutation([ansItem], { action: "edit", itemId: "q-ans", text: "Tampered" }, { personOnly: true });
  assert.equal(editRes.targetFound, false);
  assert.equal(editRes.nextItems[0]?.text, "Replied: Q: A");

  // 4. Handover and peer prompts do not leak into interruptedFallbackText.
  const hoPrepared = prepareCommandInput(
    home,
    "k-ho",
    TEST_MAIN,
    { type: "prompt", message: "From the task page: “X” is yours to do" },
    { kind: "owner" },
    undefined,
    {
      origin: "owner",
      intent: "handover",
    },
  );
  assert.equal(interruptedFallbackText(hoPrepared), "");
  const peerPrepared = prepareCommandInput(home, "k-peer", TEST_MAIN, { type: "prompt", message: "Hi" }, { kind: "assistant", conversationId: "a1" });
  assert.equal(interruptedFallbackText(peerPrepared), "");

  // 5. applyInputToAttention honors structured origin+intent (system job does not clear pending ask_user).
  const attn = new AttentionStore(new MemoryAttentionBackend(), { scheduleTimer: false });
  attn.open({
    id: "call-1",
    conversationId: TEST_MAIN,
    kind: "question",
    payload: {
      callId: "call-1",
      questions: [{ id: "call-1:0", callId: "call-1", index: 0, question: "Ship?", kind: "approval", multiSelect: false, options: [] }],
    },
  });
  applyInputToAttention(attn, { conversationId: TEST_MAIN, commandKey: "k-job-1", origin: "system", intent: "job" });
  assert.equal(attn.openRows(TEST_MAIN)[0]?.id, "call-1");
  assert.equal(isTriggerIntent("notes_wake"), false);
  assert.equal(isTriggerIntent("job"), true);
});
