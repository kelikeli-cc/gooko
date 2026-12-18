import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { fitDraft, fitToolArgs, projectLiveEvent, reduceLiveDraft } from "../src/conversation-fit.ts";
import { ConversationHost } from "../src/conversations.ts";
import { gookoHome } from "../src/home.ts";
import { type PiEvent, PiProcess } from "../src/pi/rpc.ts";
import type { DraftToolCall, LiveDraft, ServerMessage } from "../src/protocol.ts";
import { toolStepOf } from "../src/shared/tool-step.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

test("projectLiveEvent strips multi-MB tool results, message_start attachments, and toolcall_delta storms", () => {
  // tool_execution_end strips unbounded result
  const end = projectLiveEvent({
    type: "tool_execution_end",
    toolCallId: "tc-1",
    toolName: "bash",
    result: { content: [{ type: "text", text: "x".repeat(500_000) }] },
    isError: false,
  } as unknown as JsonAgentSessionEvent) as Record<string, unknown>;
  assert.deepEqual(end, { type: "tool_execution_end", toolCallId: "tc-1" });

  // message_start drops user/toolResult payloads and strips assistant payload down to role
  // Clients (and the spikes) learn that a run is over from agent_settled: it must stay on the live stream.
  assert.deepEqual(projectLiveEvent({ type: "agent_settled" } as unknown as JsonAgentSessionEvent), { type: "agent_settled" });
  assert.equal(projectLiveEvent({ type: "message_start", message: { role: "user", content: "big" } } as unknown as JsonAgentSessionEvent), undefined);
  assert.deepEqual(projectLiveEvent({ type: "message_start", message: { role: "assistant", content: [] } } as unknown as JsonAgentSessionEvent), {
    type: "message_start",
    message: { role: "assistant" },
  });

  // message_update drops toolcall_delta and strips usage from text_delta
  assert.equal(
    projectLiveEvent({
      type: "message_update",
      assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: '{"a":1}' },
    } as unknown as JsonAgentSessionEvent),
    undefined,
  );
  assert.deepEqual(
    projectLiveEvent({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hi", usage: { input: 100 } },
    } as unknown as JsonAgentSessionEvent),
    {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hi" },
    },
  );

  // tool_execution_start and fitDraft cap huge write file bodies
  const hugeArgs = { path: "/tmp/a.ts", content: "A".repeat(200_000) };
  const capped = fitToolArgs(hugeArgs) as { path: string; content: string };
  assert.equal(capped.path, "/tmp/a.ts");
  assert.ok(capped.content.length < 5000);

  // A tool that starts is sent with its label, made from the whole arguments; the running tool of a snapshot keeps it.
  const pushes = { description: "Tidy up", command: `echo ${"a".repeat(6000)} && git push --force origin main` };
  const started = projectLiveEvent({ type: "tool_execution_start", toolCallId: "tc-9", toolName: "bash", args: pushes } as unknown as JsonAgentSessionEvent);
  assert.ok(started?.type === "tool_execution_start");
  assert.deepEqual(started.step, { verb: "say", target: "Tidy up", risks: ["push"], activity: "git" });
  assert.ok(!(started.args as { command: string }).command.includes("git push"));
  const running = reduceLiveDraft({ parts: [] }, {
    type: "tool_execution_start",
    toolCallId: "tc-9",
    toolName: "bash",
    args: pushes,
  } as unknown as JsonAgentSessionEvent);
  const call = (draft: LiveDraft, callId: string) =>
    draft.parts.find((part) => part.type === "tool_call" && part.callId === callId) as DraftToolCall | undefined;
  assert.deepEqual(call(running, "tc-9")?.step, started.step);
  assert.deepEqual(call(fitDraft(running), "tc-9")?.step, started.step);

  const draft = fitDraft({
    parts: [
      { type: "text", text: "ok" },
      { type: "tool_call", callId: "tc-1", name: "write", args: hugeArgs, step: toolStepOf("write", hugeArgs), startedAt: 1 },
    ],
  });
  assert.ok((call(draft, "tc-1")!.args as { content: string }).content.length < 5000);
});

test("ConversationHost.snapshot supports incremental delta catch-up via since cursor", () => {
  const dir = scratch("delta-subscribe");
  const home = gookoHome({ GOOKO_HOME: dir });
  const store = testStore(`${dir}/app.sqlite`);
  after(() => store.close());
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c1", kind: "main", cwd: dir, title: "Main" });
  store.appendEntries("c1", [
    { id: "e1", type: "message", message: { role: "user", content: "one" } } as { id: string },
    { id: "e2", type: "message", message: { role: "assistant", content: [{ type: "text", text: "two" }] } } as { id: string },
  ]);
  const host = new ConversationHost(home, store, { model: "test/mock" });

  // Matching cursor with 0 new entries returns an empty delta snapshot
  const upToDate = host.snapshot("c1", { seq: 2, entryId: "e2" }) as Extract<ServerMessage, { t: "snapshot" }>;
  assert.equal(upToDate.delta, true);
  assert.equal(upToDate.baseSeq, 2);
  assert.equal(upToDate.entries.length, 0);
  assert.equal(upToDate.total, 2);

  // Appending 1 new entry returns only seq 3 in the delta snapshot
  store.appendEntries("c1", [{ id: "e3", type: "message", message: { role: "user", content: "three" } } as { id: string }]);
  const oneNew = host.snapshot("c1", { seq: 2, entryId: "e2" }) as Extract<ServerMessage, { t: "snapshot" }>;
  assert.equal(oneNew.delta, true);
  assert.equal(oneNew.baseSeq, 2);
  assert.deepEqual(
    oneNew.entries.map((e) => e.seq),
    [3],
  );

  // Mismatched entryId falls back cleanly to a full snapshot
  const fallback = host.snapshot("c1", { seq: 2, entryId: "wrong-id" }) as Extract<ServerMessage, { t: "snapshot" }>;
  assert.equal(fallback.delta, undefined);
  assert.deepEqual(
    fallback.entries.map((e) => e.seq),
    [1, 2, 3],
  );
});

test("Pi retry and extension failure reach live subscribers and survive a delta or full reconnect", async (t) => {
  const dir = scratch("pi-status");
  const store = testStore(`${dir}/app.sqlite`);
  t.after(() => store.close());
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c1", kind: "main", cwd: dir, title: "Main" });
  store.appendEntries("c1", [{ id: "pi-entry" }]);
  const host = new ConversationHost(gookoHome({ GOOKO_HOME: dir }), store, { model: "test/mock" });
  let emit!: (event: PiEvent) => void;
  t.mock.method(PiProcess.prototype, "onEvent", (listener: typeof emit) => {
    emit = listener;
    return () => {};
  });
  t.mock.method(PiProcess.prototype, "start", async () => ({ isStreaming: false }));
  t.mock.getter(PiProcess.prototype, "running", () => true);
  t.mock.method(PiProcess.prototype, "call", async (command: { type: string; since?: string }) => {
    if (command.type === "get_entries") {
      assert.equal(command.since, "pi-entry");
      return { entries: [] };
    }
    return {};
  });
  await host.internal("c1", "/test");

  const messages: ServerMessage[] = [];
  const unsubscribe = host.subscribe("c1", (message) => messages.push(message));
  emit({ type: "agent_start" });
  const retry = { attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: "Service unavailable" };
  emit({ type: "auto_retry_start", ...retry });
  const liveRetry = messages.at(-1);
  assert.equal(liveRetry?.t, "state");
  assert.deepEqual(liveRetry.state.retry, retry);
  emit({ type: "extension_error", extensionPath: "/plugins/example.ts", event: "agent_start", error: "Extension failed" });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const liveNotice = messages.at(-1);
  assert.equal(liveNotice?.t, "entry");
  assert.match(liveNotice.entry.id, /^gooko:extension-error:/);
  unsubscribe();

  const delta = host.snapshot("c1", { seq: 1, entryId: "pi-entry" });
  assert.equal(delta.t, "snapshot");
  assert.equal(delta.delta, true);
  assert.deepEqual(delta.state.retry, retry);
  assert.deepEqual(delta.entries, [liveNotice.entry]);
  const full = host.snapshot("c1");
  assert.equal(full.t, "snapshot");
  assert.deepEqual(full.state.retry, retry);
  assert.deepEqual(full.entries.at(-1), liveNotice.entry);
  assert.equal(store.lastPiEntryId("c1"), "pi-entry");

  emit({ type: "auto_retry_end", success: true, attempt: 1 });
  const cleared = host.snapshot("c1");
  assert.equal(cleared.t, "snapshot");
  assert.equal(cleared.state.retry, undefined);
  emit({ type: "auto_retry_start", ...retry, attempt: 2 });
  emit({ type: "agent_settled", aborted: true });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const settled = host.snapshot("c1");
  assert.equal(settled.t, "snapshot");
  assert.equal(settled.state.retry, undefined);
  assert.equal(settled.state.streaming, false);
  assert.deepEqual(settled.entries.at(-1), liveNotice.entry);
});

test("a turn_end extension warning follows the reply when its projection sync is still in flight", { timeout: 5000 }, async (t) => {
  const dir = scratch("pi-status-order");
  const store = testStore(`${dir}/app.sqlite`);
  t.after(() => store.close());
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c1", kind: "main", cwd: dir, title: "Main" });
  const host = new ConversationHost(gookoHome({ GOOKO_HOME: dir }), store, { model: "test/mock" });
  const reply = { id: "reply", type: "message", message: { role: "assistant", content: [{ type: "text", text: "Reply" }] } };
  const enteredSync = Promise.withResolvers<void>();
  const finishSync = Promise.withResolvers<void>();
  let hasReply = false;
  let emit!: (event: PiEvent) => void;
  t.mock.method(PiProcess.prototype, "onEvent", (listener: typeof emit) => {
    emit = listener;
    return () => {};
  });
  t.mock.method(PiProcess.prototype, "start", async () => ({ isStreaming: false }));
  t.mock.getter(PiProcess.prototype, "running", () => true);
  t.mock.method(PiProcess.prototype, "call", async (command: { type: string; since?: string }) => {
    if (command.type !== "get_entries") return {};
    if (!hasReply || command.since === reply.id) return { entries: [] };
    enteredSync.resolve();
    await finishSync.promise;
    return { entries: [reply] };
  });
  await host.internal("c1", "/test");

  const liveEntries: { kind: string; id: string }[] = [];
  const settledState = Promise.withResolvers<void>();
  const unsubscribe = host.subscribe("c1", (message) => {
    if (message.t === "entry") liveEntries.push(message.entry);
    if (message.t === "state" && !message.state.streaming) settledState.resolve();
  });
  emit({ type: "agent_start" });
  hasReply = true;
  emit({ type: "message_end", message: reply.message } as JsonAgentSessionEvent);
  await enteredSync.promise;
  emit({ type: "extension_error", extensionPath: "/plugins/example.ts", event: "turn_end", error: "Hook failed" });
  emit({ type: "agent_settled", aborted: false });
  finishSync.resolve();
  await settledState.promise;
  unsubscribe();

  const snapshot = host.snapshot("c1");
  assert.equal(snapshot.t, "snapshot");
  assert.deepEqual(snapshot.entries, liveEntries);
  assert.deepEqual(
    liveEntries.map((entry) => entry.kind),
    ["assistant", "notice"],
  );
});

test("a burst of identical extension errors produces one notice per Pi turn", async (t) => {
  const dir = scratch("pi-status-dedupe");
  const store = testStore(`${dir}/app.sqlite`);
  t.after(() => store.close());
  store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "c1", kind: "main", cwd: dir, title: "Main" });
  const host = new ConversationHost(gookoHome({ GOOKO_HOME: dir }), store, { model: "test/mock" });
  let emit!: (event: PiEvent) => void;
  t.mock.method(PiProcess.prototype, "onEvent", (listener: typeof emit) => {
    emit = listener;
    return () => {};
  });
  t.mock.method(PiProcess.prototype, "start", async () => ({ isStreaming: false }));
  t.mock.getter(PiProcess.prototype, "running", () => true);
  t.mock.method(PiProcess.prototype, "call", async () => ({ entries: [] }));
  await host.internal("c1", "/test");

  const liveEntries: unknown[] = [];
  const unsubscribe = host.subscribe("c1", (message) => {
    if (message.t === "entry") liveEntries.push(message.entry);
  });
  const warning = { type: "extension_error", extensionPath: "/plugins/example.ts", event: "message_update", error: "Hook failed" } as const;
  emit({ type: "agent_start" });
  for (let i = 0; i < 300; i++) emit({ ...warning });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(liveEntries.length, 1);
  assert.equal(store.lastSeq("c1"), 1);

  emit({ ...warning, extensionPath: "/plugins/other.ts" });
  emit({ ...warning, event: "message_end" });
  emit({ ...warning, error: "Different failure" });
  emit({ type: "turn_end", message: { role: "assistant", content: [] }, toolResults: [] } as unknown as JsonAgentSessionEvent);
  emit({ type: "turn_start" });
  emit(warning);
  emit(warning);
  emit({ type: "agent_settled", aborted: true });
  emit({ type: "agent_start" });
  emit(warning);
  await new Promise<void>((resolve) => setImmediate(resolve));
  unsubscribe();

  assert.equal(liveEntries.length, 6);
  const snapshot = host.snapshot("c1");
  assert.equal(snapshot.t, "snapshot");
  assert.deepEqual(snapshot.entries, liveEntries);
});
