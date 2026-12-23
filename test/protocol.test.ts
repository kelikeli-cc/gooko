import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import WebSocket from "ws";
import { ConversationHost } from "../src/conversations.ts";
import { fitProjectedEntry, fitProjectedPage } from "../src/entry-projection-fit.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import { type LiveDraft, MIN_CLIENT_PROTOCOL, PROTOCOL_VERSION, type ServerMessage } from "../src/protocol.ts";
import { parseMessage, startServer } from "../src/server.ts";
import { toolStepOf } from "../src/shared/tool-step.ts";
import { ensureTlsIdentity } from "../src/tls.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

const parse = (value: unknown) => parseMessage(JSON.stringify(value));

test("client messages are validated before use", () => {
  assert.equal(parseMessage("not json"), undefined);
  assert.deepEqual(parse({ t: "hello", token: "x" }), { t: "hello", token: "x" });
  assert.deepEqual(parse({ t: "hello", token: "x", platform: "macos" }), { t: "hello", token: "x", platform: "macos" });
  assert.deepEqual(parse({ t: "hello", token: "x", platform: "ios" }), { t: "hello", token: "x", platform: "ios" });
  assert.deepEqual(parse({ t: "hello", token: "x", localSecret: "s".repeat(64) }), { t: "hello", token: "x", localSecret: "s".repeat(64) });
  assert.deepEqual(parse({ t: "hello", token: "x", localSecret: 7 }), { t: "hello", token: "x" });
  // Empty is kept: it tells an app that knows the field and holds no credential from one made before the field.
  assert.deepEqual(parse({ t: "hello", token: "x", localSecret: "" }), { t: "hello", token: "x", localSecret: "" });
  assert.equal(parse({ t: "hello", token: "x", platform: "toaster" }), undefined);
  assert.equal(parse({ t: "command", key: "k", conversation: "c", command: { type: "prompt", message: "  " } }), undefined);
  assert.equal(parse({ t: "command", key: "k", conversation: "c", command: { type: "rm" } }), undefined);
  assert.deepEqual(parse({ t: "command", key: "k", conversation: "c", command: { type: "abort" } }), {
    t: "command",
    key: "k",
    conversation: "c",
    command: { type: "abort" },
  });
  assert.equal(parse({ t: "request", key: "k", method: "drop_database", params: {} }), undefined);
  assert.equal(parse({ t: "request", key: "k", method: "browse", params: [] }), undefined);
  assert.deepEqual(parse({ t: "request", key: "k", method: "revoke_device", params: { id: "d1" } }), {
    t: "request",
    key: "k",
    method: "revoke_device",
    params: { id: "d1" },
  });
  assert.deepEqual(parse({ t: "request", key: "k", method: "create_pairing", params: {} }), {
    t: "request",
    key: "k",
    method: "create_pairing",
    params: {},
  });
  assert.deepEqual(parse({ t: "pair_local", secret: "abc", name: "Mac mini" }), {
    t: "pair_local",
    secret: "abc",
    name: "Mac mini",
  });
  assert.equal(parse({ t: "pair_local", secret: 123, name: "Mac mini" }), undefined);
});

test("history pages: whole numbers only, at most 200", () => {
  assert.equal(parse({ t: "history", conversation: "c", beforeSeq: -1 }), undefined);
  assert.equal(parse({ t: "history", conversation: "c", beforeSeq: 10, limit: 0 }), undefined);
  assert.equal(parse({ t: "history", conversation: "c", beforeSeq: 10, limit: 201 }), undefined);
  assert.equal(parse({ t: "history", conversation: "c", beforeSeq: 1.5 }), undefined);
  assert.deepEqual(parse({ t: "history", conversation: "c", beforeSeq: 10, limit: 50 }), { t: "history", conversation: "c", beforeSeq: 10, limit: 50 });
});

test("pages stay under the client's frame limit, in bytes", () => {
  const big = "汉".repeat(400_000); // 1.2 MB of UTF-8
  const entry = { seq: 1, id: "e", kind: "assistant" as const, parts: [{ type: "text" as const, text: big }] };
  const fitted = fitProjectedEntry(entry);
  assert.equal(fitted.kind, "assistant");
  assert.ok(Buffer.byteLength(JSON.stringify(fitted)) <= 512 * 1024);
  assert.ok(fitted.parts[0]?.type === "text" && /more characters not shown/.test(fitted.parts[0].text));
  const page = fitProjectedPage(Array.from({ length: 40 }, (_, i) => ({ ...entry, seq: i + 1, id: `e${i}` })));
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4 * 2 ** 20 + 512 * 1024);
  assert.equal(page.at(-1)?.seq, 40);
});

test("server welcome carries host/self context and broadcasts live presence across devices", async () => {
  const dir = scratch("server-presence");
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  const host = new ConversationHost(home, store, { model: "anthropic/claude-sonnet-4-6" });
  const tls = ensureTlsIdentity(join(dir, "tls"));
  const devA = store.registerDevice("Mac mini (Local)");
  const devB = store.registerDevice("iPhone");
  const port = 18000 + Math.floor(Math.random() * 20000);
  const localSecret = "s".repeat(64);
  const server = await startServer({ host, store, tls, port, bind: "127.0.0.1", localSecret });

  const openClient = (token: string, platform: "macos" | "ios", secret?: string) =>
    new Promise<{ ws: WebSocket; welcome: Extract<ServerMessage, { t: "welcome" }>; next: () => Promise<ServerMessage> }>((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${port}`, { rejectUnauthorized: false });
      const queue: ServerMessage[] = [];
      const waiters: ((msg: ServerMessage) => void)[] = [];
      const next = () =>
        queue.length > 0
          ? Promise.resolve(queue.shift()!)
          : new Promise<ServerMessage>((res, rej) => {
              const timer = setTimeout(() => rej(new Error("timeout waiting for message")), 5000);
              waiters.push((msg) => {
                clearTimeout(timer);
                res(msg);
              });
            });
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as ServerMessage;
        const waiter = waiters.shift();
        if (waiter) waiter(msg);
        else queue.push(msg);
      });
      ws.on("error", reject);
      ws.on("open", async () => {
        ws.send(JSON.stringify({ t: "hello", token, platform, ...(secret ? { localSecret: secret } : {}) }));
        const first = await next();
        assert.equal(first.t, "welcome");
        resolve({ ws, welcome: first, next });
      });
    });

  try {
    // The host's own app shows the secret of the host's local.json; the socket's address alone makes nothing local.
    const a = await openClient(devA.token, "macos", localSecret);
    assert.equal(a.welcome.self?.deviceId, devA.device.id);
    assert.equal(a.welcome.self?.isLocal, true);
    assert.equal(a.welcome.self?.platform, "macos");
    assert.deepEqual(a.welcome.self?.user, { id: TEST_USER, name: "Owner", role: "owner" });
    assert.ok(a.welcome.host?.name);
    assert.equal(a.welcome.onlineDevices?.length, 1);

    const presenceJoin = a.next();
    const b = await openClient(devB.token, "ios");
    assert.equal(b.welcome.self?.deviceId, devB.device.id);
    assert.equal(b.welcome.self?.platform, "ios");
    assert.equal(b.welcome.self?.isLocal, false);
    assert.equal(b.welcome.onlineDevices?.length, 2);

    const joinMsg = await presenceJoin;
    assert.equal(joinMsg.t, "presence");
    assert.equal(joinMsg.onlineDevices.length, 2);
    assert.equal(server.onlineDevices().length, 2);

    const presenceLeave = a.next();
    b.ws.close();
    const leaveMsg = await presenceLeave;
    assert.equal(leaveMsg.t, "presence");
    assert.deepEqual(
      leaveMsg.onlineDevices.map((d) => d.deviceId),
      [devA.device.id],
    );

    // Malformed authenticated request with a key gets a keyed response error instead of hanging.
    const badReqReply = a.next();
    a.ws.send(JSON.stringify({ t: "request", key: "bad-req-1", method: "nonexistent_method", params: {} }));
    const errMsg = await badReqReply;
    assert.equal(errMsg.t, "response");
    if (errMsg.t === "response") {
      assert.equal(errMsg.key, "bad-req-1");
      assert.ok(errMsg.error);
    }

    // A member's device is welcomed as that person.
    const member = store.accounts.createMember("Bob");
    const memberDevice = store.redeemPairingCode(store.createPairingCode(member.id, 60_000), "iPhone");
    assert.ok(memberDevice.ok);
    const bob = await openClient(memberDevice.token, "ios");
    assert.deepEqual(bob.welcome.self?.user, { id: member.id, name: "Bob", role: "member" });
    bob.ws.close();

    // Revoked devices are immediately blocked on subscribe/history as well as commands.
    store.revokeDevice(devA.device.id);
    const closed = new Promise<number>((resolve) => a.ws.once("close", (code) => resolve(code)));
    a.ws.send(JSON.stringify({ t: "subscribe", conversation: "main" }));
    assert.equal(await closed, 4403);
  } finally {
    await server.close();
  }
});

test("an app below the protocol window is welcomed and answered, but sent no conversation it could not read", async () => {
  const dir = scratch("server-older-app");
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const hi = { id: "u1", type: "message", timestamp: new Date().toISOString(), message: { role: "user", content: [{ type: "text", text: "hi" }] } };
  store.appendEntries(TEST_MAIN, [hi]);
  const host = new ConversationHost(home, store, { model: "anthropic/claude-sonnet-4-6" });
  const tls = ensureTlsIdentity(join(dir, "tls"));
  const device = store.registerDevice("Mac");
  const port = 18000 + Math.floor(Math.random() * 20000);
  // A page around an entry, as the server's requests answer it.
  const around = {
    conversation: TEST_MAIN,
    epoch: 0,
    total: 1,
    anchorSeq: 0,
    entries: [{ kind: "user", text: "hi" }],
    hasOlder: false,
    hasNewer: false,
    archived: false,
  };
  const none = () => () => undefined;
  const gooko = {
    handle: async (method: string) => (method === "history_around" ? around : {}),
    tasks: { watch: none, blockedSeen: () => 0, tasks: { list: () => [] } },
    projects: () => [],
    assistants: () => [],
    watchProjects: none,
    watchAssistants: none,
    hostActivity: { agentAlone: none },
    push: { badgeOf: () => 0, hostPushInfo: none, clientPushStatus: none, onPresenceChanged: none, cleanupUser: none, sweepOrphans: none },
    reads: { presenceChanged: none },
  };
  const server = await startServer({ host, store, tls, port, bind: "127.0.0.1", gooko: gooko as never });
  // Everything a client is sent after its hello, until `until` has come.
  const session = (hello: Record<string, unknown>, then: readonly unknown[], until: (got: readonly ServerMessage[]) => boolean) =>
    new Promise<ServerMessage[]>((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${port}`, { rejectUnauthorized: false });
      const got: ServerMessage[] = [];
      const timer = setTimeout(() => reject(new Error(`timeout after ${got.map((m) => m.t).join(", ")}`)), 5000);
      ws.on("message", (raw) => {
        const message = JSON.parse(String(raw)) as ServerMessage;
        got.push(message);
        if (message.t === "welcome") for (const next of then) ws.send(JSON.stringify(next));
        if (!until(got)) return;
        clearTimeout(timer);
        ws.close();
        resolve(got);
      });
      ws.on("error", reject);
      ws.on("open", () => ws.send(JSON.stringify({ t: "hello", token: device.token, platform: "macos", ...hello })));
    });
  // The request comes after the subscribe on the same socket: a snapshot would have come before its answer.
  const asked = [
    { t: "subscribe", conversation: TEST_MAIN },
    { t: "request", key: "k1", method: "update_proxy", params: {} },
  ];
  const aroundOf = (got: readonly ServerMessage[]) => {
    const answer = got.find((m) => m.t === "response" && m.key === "k2");
    return answer?.t === "response" && answer.result ? (answer.result as { entries: unknown[] }).entries.length : undefined;
  };
  // And pages of history after it: one before an entry, one around it (a request, answered when the server's requests
  // have read it).
  const paged = [
    ...asked,
    { t: "history", conversation: TEST_MAIN, beforeSeq: 1000, limit: 10 },
    { t: "request", key: "k2", method: "history_around", params: { conversation: TEST_MAIN, anchorSeq: 0 } },
  ];
  const pageOf = (got: readonly ServerMessage[]) => got.find((m) => m.t === "history");
  const answered = (got: readonly ServerMessage[]) => pageOf(got) !== undefined && aroundOf(got) !== undefined;
  try {
    // Below the window, subscribing in its hello too: the old desktop app broke on the snapshot's new shape. Its
    // history request is answered with nothing.
    const older = await session({ protocol: MIN_CLIENT_PROTOCOL - 1, subscribe: { conversation: TEST_MAIN } }, paged, answered);
    assert.equal(older[0]?.t === "welcome" && older[0].host?.protocol, PROTOCOL_VERSION);
    assert.deepEqual(
      older.filter((m) => m.t === "snapshot" || m.t === "entry" || m.t === "live" || m.t === "error"),
      [],
    );
    assert.ok(older.some((m) => m.t === "response"));
    assert.equal(aroundOf(older), 0);
    assert.deepEqual(pageOf(older), { t: "history", conversation: TEST_MAIN, entries: [] });
    // An app in the window (its oldest and this one), one that names none (an app from before the handshake) and a
    // newer one are sent it.
    for (const protocol of [MIN_CLIENT_PROTOCOL, PROTOCOL_VERSION, undefined, PROTOCOL_VERSION + 1]) {
      const current = await session(protocol === undefined ? {} : { protocol }, paged, answered);
      assert.equal(current.filter((m) => m.t === "snapshot").length, 1, `protocol ${protocol}`);
      const page = pageOf(current);
      assert.equal(page?.t === "history" && page.entries.length, 1, `protocol ${protocol}`);
      assert.equal(aroundOf(current), 1, `protocol ${protocol}`);
    }
  } finally {
    await server.close();
  }
});

test("running tool output keeps the last printed line and sends it only when changed and due", async () => {
  const { reduceLiveDraft, toolOutputTail, toolTailDue } = await import("../src/conversation-fit.ts");
  assert.equal(toolOutputTail({ content: [{ type: "text", text: "a\n\u001b[32m142 passed\u001b[0m\n\n" }] }), "142 passed");
  assert.equal(toolOutputTail({ content: [] }), undefined);
  const event = (text: string) =>
    ({ type: "tool_execution_update", toolCallId: "c", toolName: "bash", args: {}, partialResult: { content: [{ type: "text", text }] } }) as never;
  const state: { draft: LiveDraft; tailSentAt?: number } = {
    draft: { parts: [{ type: "tool_call", callId: "c", name: "bash", args: {}, step: toolStepOf("bash", {}), startedAt: 1 }] },
  };
  const first = reduceLiveDraft(state.draft, event("one"));
  assert.equal(toolTailDue(state, first, 1000), true);
  state.draft = first;
  assert.equal(toolTailDue(state, reduceLiveDraft(state.draft, event("one")), 2000), false);
  assert.equal(toolTailDue(state, reduceLiveDraft(state.draft, event("two")), 1100), false);
  const later = reduceLiveDraft(state.draft, event("two"));
  assert.equal(toolTailDue(state, later, 1500), true);
  assert.deepEqual(later.parts, [{ type: "tool_call", callId: "c", name: "bash", args: {}, step: toolStepOf("bash", {}), startedAt: 1, tail: "two" }]);
});

test("calls a codemode script makes are neither running tools nor sent to clients", async () => {
  const { projectLiveEvent, reduceLiveDraft } = await import("../src/conversation-fit.ts");
  const draft: LiveDraft = { parts: [{ type: "tool_call", callId: "c", name: "codemode", args: {}, step: toolStepOf("codemode", {}), startedAt: 1 }] };
  const nested = [
    { type: "tool_execution_start", toolCallId: "c/1", toolName: "posthog_exec", args: {}, parentToolCallId: "c" },
    {
      type: "tool_execution_update",
      toolCallId: "c/1",
      toolName: "posthog_exec",
      args: {},
      partialResult: { content: [{ type: "text", text: "row" }] },
      parentToolCallId: "c",
    },
    { type: "tool_execution_end", toolCallId: "c/1", toolName: "posthog_exec", result: { content: [] }, isError: false, parentToolCallId: "c" },
  ] as never[];
  for (const event of nested) {
    assert.equal(reduceLiveDraft(draft, event), draft);
    assert.equal(projectLiveEvent(event), undefined);
  }
  const own = { type: "tool_execution_start", toolCallId: "d", toolName: "bash", args: {} } as never;
  assert.deepEqual(
    reduceLiveDraft(draft, own).parts.map((part) => part.type === "tool_call" && part.callId),
    ["c", "d"],
  );
  assert.ok(projectLiveEvent(own));
});

test("toolOutputTail never sends half of an emoji", async () => {
  const { toolOutputTail } = await import("../src/conversation-fit.ts");
  const tail = toolOutputTail({ content: [{ type: "text", text: `${"a".repeat(158)}😀 more` }] });
  assert.equal(tail, `${"a".repeat(158)}…`);
  assert.equal(tail?.isWellFormed(), true);
});

test("holdToolTail sends the newest held-back line once the throttle window has passed", async (t) => {
  const { holdToolTail } = await import("../src/conversation-fit.ts");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: string[] = [];
  const state: { heldTail?: string; tailTimer?: ReturnType<typeof setTimeout> } = {};
  holdToolTail<string>(state, "two", (line) => sent.push(line));
  holdToolTail<string>(state, "three", (line) => sent.push(line));
  t.mock.timers.tick(399);
  assert.equal(sent.join(), "");
  t.mock.timers.tick(1);
  assert.equal(sent.join(), "three");
  // A line that went out in the meantime clears the held one: nothing older is sent after it.
  holdToolTail<string>(state, "four", (line) => sent.push(line));
  state.heldTail = undefined;
  t.mock.timers.tick(400);
  assert.equal(sent.join(), "three");
});

test("a tool line held back goes with its Pi process: nothing is sent after it ended", async (t) => {
  const { holdToolTail } = await import("../src/conversation-fit.ts");
  const { clearRuntimeForExit, createRuntime } = await import("../src/conversation-runtime.ts");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: unknown[] = [];
  const runtime = createRuntime("s1", false);
  holdToolTail(runtime as { heldTail?: unknown }, "last line", (line) => sent.push(line));
  clearRuntimeForExit(runtime);
  t.mock.timers.tick(1000);
  assert.deepEqual(sent, []);
});
