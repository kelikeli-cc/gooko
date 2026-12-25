import assert from "node:assert/strict";
import test from "node:test";
import type { ConnectionStatus, ConversationInfo, SafePairLink } from "../apps/desktop/src/client.ts";
import { takesQuotes } from "../apps/desktop/src/olderServer.ts";
import type { ClientMessage, HostInfo, ProjectedEntry, ServerMessage } from "../src/protocol.ts";

test("entry_updated replaces in place, tracks mediaRev across reconnects, and clears views on unpair", async (ctx) => {
  const subscribes: ClientMessage[] = [];
  const { client, bridge } = await fakeClient(ctx, (message) => {
    if (message.t === "subscribe") subscribes.push(message);
  });

  bridge.onStatus("connected");
  const stop = client.subscribe("s1");
  const initialEntry: ProjectedEntry = {
    seq: 1,
    id: "e1",
    kind: "assistant",
    parts: [{ type: "text", text: "![shot](gooko://fs?path=%2Ftmp%2Fshot.png)" }],
  };
  bridge.onMessage({
    t: "snapshot",
    conversation: "s1",
    epoch: 1,
    seq: 1,
    mediaRev: 2,
    entries: [initialEntry],
    total: 1,
    state: { running: true, streaming: true },
    draft: { parts: [{ type: "text", text: "still streaming" }] },
    unsent: [],
    interrupted: [],
  });
  assert.equal(client.view("s1").mediaRev, 2);
  assert.equal(client.view("s1").total, 1);

  const fileId = "a".repeat(64);
  const updatedEntry: ProjectedEntry = {
    seq: 1,
    id: "e1",
    kind: "assistant",
    parts: [{ type: "text", text: `![shot](gooko://files/${fileId})` }],
    files: { [fileId]: { id: fileId, name: "shot.png", mediaType: "image/png", size: 512, sourcePath: "/tmp/shot.png" } },
    embeddedFileIds: [fileId],
  };
  bridge.onMessage({
    t: "entry_updated",
    conversation: "s1",
    epoch: 1,
    seq: 2,
    mediaRev: 3,
    entry: updatedEntry,
  });

  const afterUpdate = client.view("s1");
  assert.equal(afterUpdate.entries.length, 1);
  assert.equal(afterUpdate.total, 1);
  assert.equal(afterUpdate.mediaRev, 3);
  assert.equal(afterUpdate.draft.parts.length, 1);
  assert.equal(afterUpdate.entries[0]?.kind === "assistant" ? afterUpdate.entries[0].embeddedFileIds?.[0] : undefined, fileId);

  bridge.onStatus("offline");
  bridge.onStatus("connected");
  const reconnectSub = subscribes.at(-1);
  assert.equal(reconnectSub?.t, "subscribe");
  assert.equal(reconnectSub?.t === "subscribe" ? reconnectSub.since?.mediaRev : undefined, 3);

  bridge.onStatus("unpaired");
  assert.equal(client.view("s1").loaded, false);
  assert.equal(client.view("s1").entries.length, 0);
  stop();
});

/** A desktop client on a fake bridge: `send` sees what it sends, `onMessage`/`onStatus` play the server. */
async function fakeClient(
  ctx: test.TestContext,
  send: (message: ClientMessage, reply: (message: ServerMessage) => void) => void,
  bridgeExtra: Record<string, unknown> = {},
) {
  const bridge: { onStatus: (status: ConnectionStatus, isLocal?: boolean) => void; onMessage: (message: ServerMessage) => void } = {
    onStatus: () => {},
    onMessage: () => {},
  };
  const globals = {
    document: { documentElement: {} },
    localStorage: { getItem: () => "en" },
    window: {
      addEventListener() {},
      gooko: {
        state: async () => undefined,
        onStatus: (listener: (status: ConnectionStatus, isLocal?: boolean) => void) => {
          bridge.onStatus = listener;
          return () => undefined;
        },
        onMessage: (listener: (message: ServerMessage) => void) => {
          bridge.onMessage = listener;
          return () => undefined;
        },
        send: async (message: ClientMessage) => {
          send(message, (reply) => queueMicrotask(() => bridge.onMessage(reply)));
          return true;
        },
        ...bridgeExtra,
      },
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    ctx.after(() => {
      if (prior) Object.defineProperty(globalThis, key, prior);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const { GookoClient } = await import("../apps/desktop/src/client.ts");
  const client = new GookoClient();
  ctx.after(() => client.dispose());
  return { client, bridge };
}

for (const works of [true, false])
  test(`a pairing link opened while this Mac's server is set up waits until that ${works ? "is connected" : "failed"}`, async (ctx) => {
    const link = { link: "gooko://pair", urls: [], fp: "" } as unknown as SafePairLink;
    let open = (_link: SafePairLink) => {};
    const installed = Promise.withResolvers<void>();
    const { client } = await fakeClient(ctx, () => {}, {
      onPairLink: (listener: typeof open) => {
        open = listener;
        return () => undefined;
      },
      localInstall: () => installed.promise,
      localConnect: async () => {
        assert.equal(client.pendingPairLink, undefined);
      },
    });
    const setUp = client.localConnect(() => client.localInstall());
    open(link);
    assert.equal(client.pendingPairLink, undefined);
    if (works) installed.resolve();
    else installed.reject(new Error("no space"));
    await setUp.catch(() => undefined);
    assert.equal(client.pendingPairLink, link);
    client.consumePairLink();
    open(link);
    assert.equal(client.pendingPairLink, link);
  });

test("a wake-up from a server one protocol behind has its line, however it comes", async (ctx) => {
  // As protocol 16 sent it: no `line`.
  const woken = (seq: number) =>
    ({ seq, id: `t${seq}`, kind: "trigger", intent: "job", name: "Background command", absorb: true, body: "It ended." }) as unknown as ProjectedEntry;
  const { client, bridge } = await fakeClient(ctx, (message, reply) => {
    if (message.t !== "request" || message.method !== "history_around") return;
    reply({
      t: "response",
      key: message.key,
      result: { conversation: "s1", epoch: 1, total: 3, anchorSeq: 3, entries: [woken(3)], hasOlder: false, hasNewer: false, archived: false },
    });
  });
  const labels = () => client.view("s1").entries.map((entry) => entry.kind === "trigger" && entry.line.label);
  bridge.onStatus("connected");
  const stop = client.subscribe("s1");
  bridge.onMessage(snapshot([woken(1)]));
  bridge.onMessage({ t: "entry", conversation: "s1", epoch: 1, seq: 2, entry: woken(2) });
  assert.deepEqual(labels(), ["job", "job"]);
  await client.loadHistoryAround("s1", 3);
  assert.deepEqual(labels(), ["job"]);
  stop();
});

test("a changed conversation takes the place of its row, and the others stay as they are", async (ctx) => {
  const { client, bridge } = await fakeClient(ctx, () => undefined);
  const row = (id: string, title: string) => ({ id, kind: "session", title }) as never;
  bridge.onStatus("connected");
  bridge.onMessage({ t: "welcome", conversations: [row("s1", "One"), row("s2", "Two"), row("s3", "Three")], projects: [] });
  const [first] = client.conversations;
  bridge.onMessage({ t: "conversations_changed", conversations: [row("s2", "Second")] });
  assert.deepEqual(
    client.conversations.map((c) => c.title),
    ["One", "Second", "Three"],
  );
  assert.equal(client.conversations[0], first);
});

test("a turn that goes on shows as going with a server that does not say when it began", async (ctx) => {
  const { client, bridge } = await fakeClient(ctx, () => undefined);
  const stop = client.subscribe("s1");
  bridge.onStatus("connected");
  const state = { running: true, streaming: true };
  bridge.onMessage({ t: "snapshot", conversation: "s1", epoch: 1, seq: 0, entries: [], total: 0, state, draft: { parts: [] }, unsent: [], interrupted: [] });
  const since = client.view("s1").state.turnStartedAt;
  assert.equal(typeof since, "number");
  await new Promise((resolve) => setTimeout(resolve, 5));
  bridge.onMessage({ t: "state", conversation: "s1", epoch: 1, seq: 1, state: { ...state, model: "acme/m" } });
  assert.equal(client.view("s1").state.turnStartedAt, since, "its clock does not start again");
  bridge.onMessage({ t: "conversations", conversations: [{ id: "s1", kind: "session", runStartedAt: 1_000 } as never] });
  bridge.onMessage({ t: "state", conversation: "s1", epoch: 1, seq: 2, state });
  assert.equal(client.view("s1").state.turnStartedAt, 1_000, "the list says when it began");
  bridge.onMessage({ t: "state", conversation: "s1", epoch: 1, seq: 3, state: { ...state, streaming: false } });
  assert.equal(client.view("s1").state.turnStartedAt, undefined);
  stop();
});

test("a page read around a search hit keeps its messages when the conversation list changes", async (ctx) => {
  const { client, bridge } = await fakeClient(ctx, (message, reply) => {
    if (message.t === "request" && message.method === "history_around") {
      const entry = { seq: 1, id: "e1", kind: "user", text: "hi" };
      const result = { conversation: "s1", epoch: 1, total: 1, anchorSeq: 1, entries: [entry], hasOlder: false, hasNewer: false, archived: true };
      reply({ t: "response", key: message.key, result });
    }
  });
  bridge.onStatus("connected");
  const stop = client.onViewChange("s1", () => undefined);
  await client.loadHistoryAround("s1", 0, 60, 0);
  // Another conversation started or stopped: the list (of active conversations, without this one) comes again.
  bridge.onMessage({ t: "conversations", conversations: [] });
  assert.equal(client.view("s1").entries.length, 1, "the open page went blank");
  stop();
  bridge.onMessage({ t: "conversations", conversations: [] });
  assert.equal(client.view("s1").loaded, false, "a view no longer on screen is let go");
});

test("a search hit opened with its conversation is shown whether the snapshot or the page around it comes first", async (ctx) => {
  let answer: (() => void) | undefined;
  const { client, bridge } = await fakeClient(ctx, (message, reply) => {
    if (message.t !== "request" || message.method !== "history_around") return;
    const seq = Number(message.params.seq);
    const entries = page(seq - 5, 11);
    const result = { conversation: "s1", epoch: 1, total: 300, anchorSeq: seq, entries, hasOlder: true, hasNewer: true, archived: false };
    answer = () => reply({ t: "response", key: message.key, result });
  });
  const seqs = () => client.view("s1").entries.map((e) => e.seq);
  bridge.onStatus("connected");

  // The page around the hit is asked for as the conversation mounts, before it is followed: the server may answer in any order.
  const old = client.loadHistoryAround("s1", 50);
  const stop = client.subscribe("s1");
  bridge.onMessage(snapshot(page(200, 101)));
  answer?.();
  assert.ok(await old, "the hit was given up and the conversation opened at its end");
  assert.deepEqual([seqs().at(0), seqs().at(-1), client.view("s1").anchorHasNewer], [45, 55, true]);
  stop();

  // The snapshot already has the hit: it stays, with what is new in the conversation.
  client.views.clear();
  const recent = client.loadHistoryAround("s1", 250);
  const stopAgain = client.subscribe("s1");
  bridge.onMessage(snapshot(page(200, 101)));
  answer?.();
  assert.ok(await recent);
  assert.deepEqual([seqs().at(0), seqs().at(-1)], [200, 300]);
  stopAgain();

  // Left before the page came, then opened from the list: it opens at its end and stays there.
  client.views.clear();
  const left = client.loadHistoryAround("s1", 50);
  client.subscribe("s1")();
  const stopLast = client.subscribe("s1");
  bridge.onMessage(snapshot(page(200, 101)));
  answer?.();
  assert.equal(await left, undefined);
  assert.deepEqual([seqs().at(0), seqs().at(-1)], [200, 300]);
  stopLast();
});

test("a finished task that is open keeps what it is and stays followed once its folder is put away and it leaves the list", async (ctx) => {
  const subscribes: string[] = [];
  const { client, bridge } = await fakeClient(ctx, (message) => {
    if (message.t === "subscribe") subscribes.push(message.conversation);
  });
  const listed = { id: "s1", kind: "session", title: "Fix the export", project: "web", setup: "ready", running: false } as ConversationInfo;
  const snapshot = { t: "snapshot", conversation: "s1", epoch: 1, seq: 0, total: 0, entries: [], draft: { parts: [] }, unsent: [], interrupted: [] } as const;
  bridge.onStatus("connected");
  bridge.onMessage({ t: "conversations", conversations: [listed] });
  const stop = client.subscribe("s1");
  bridge.onMessage({ ...snapshot, state: { running: false, streaming: false } });
  bridge.onMessage({ t: "conversations", conversations: [{ ...listed, id: "s2" }] });
  assert.equal(client.view("s1").info?.title, "Fix the export", "the open page forgot its title and project");
  assert.equal(client.view("s1").info?.setup, "archived");

  bridge.onStatus("offline");
  bridge.onStatus("connected");
  assert.deepEqual(subscribes, ["s1", "s1"], "nothing written in it after the reconnect would show");
  // Opened from the Done page: only the server's snapshot knows what it is.
  bridge.onMessage({ ...snapshot, state: { running: false, streaming: false }, info: { ...listed, title: "Renamed", setup: "archived" } });
  assert.equal(client.view("s1").info?.title, "Renamed");
  stop();
});

test("an open routine run is followed again after a reconnect", async (ctx) => {
  const subscribes: string[] = [];
  const { client, bridge } = await fakeClient(ctx, (message) => {
    if (message.t === "subscribe") subscribes.push(message.conversation);
  });
  bridge.onStatus("connected");
  // Something else in the list: a run is never in it.
  bridge.onMessage({ t: "conversations", conversations: [{ id: "s2" } as never] });
  const stop = client.subscribe("run-r1");
  bridge.onStatus("offline");
  bridge.onStatus("connected");
  assert.deepEqual(subscribes, ["run-r1", "run-r1"], "the run's live output stopped after the reconnect");
  stop();
});

test("leaving a conversation while offline still tells the app shell, so the reconnect does not follow it again", async (ctx) => {
  const sent: string[] = [];
  const { client, bridge } = await fakeClient(ctx, (message) => {
    if (message.t === "subscribe" || message.t === "unsubscribe") sent.push(`${message.t} ${message.conversation}`);
  });
  bridge.onStatus("connected");
  const stop = client.subscribe("main_u");
  bridge.onStatus("offline");
  stop();
  assert.deepEqual(sent, ["subscribe main_u", "unsubscribe main_u"]);
});

test("tasks and suggestions come whole with welcome and with each `tasks` message, and go when the desktop is unpaired", async (ctx) => {
  const { client, bridge } = await fakeClient(ctx, () => undefined);
  const task = (id: string) =>
    ({
      id,
      userId: "u1",
      list: "main_u1",
      title: id,
      attention: "quiet",
      reason: "idle",
      word: "idle",
      row: {},
      createdAt: 1,
      updatedAt: 1,
    }) as const;
  const suggestion = (id: string) => ({ id, userId: "u1", list: "main_u1", title: id, createdAt: 1, expiresAt: 2 }) as const;
  let changes = 0;
  client.onChange(() => {
    changes += 1;
  });
  bridge.onStatus("connected");
  bridge.onMessage({ t: "welcome", conversations: [], projects: [], tasks: [task("t1")], suggestions: [suggestion("s1")] });
  assert.deepEqual([client.tasks.map((t) => t.id), client.suggestions.map((s) => s.id)], [["t1"], ["s1"]]);
  const before = changes;
  bridge.onMessage({ t: "tasks", tasks: [task("t1"), task("t2")], suggestions: [] });
  assert.deepEqual([client.tasks.map((t) => t.id), client.suggestions.map((s) => s.id), changes > before], [["t1", "t2"], [], true]);
  // A server from before suggestions sends none: read as none, not as the ones from the last message.
  bridge.onMessage({ t: "tasks", tasks: [task("t2")], suggestions: [suggestion("s2")] });
  bridge.onMessage({ t: "tasks", tasks: [task("t2")] });
  assert.deepEqual([client.tasks.map((t) => t.id), client.suggestions], [["t2"], []]);
  // The other lists are untouched by a `tasks` message.
  bridge.onMessage({ t: "assistants", assistants: [] });
  assert.equal(client.tasks.length, 1);
  bridge.onStatus("unpaired");
  assert.deepEqual([client.tasks, client.suggestions], [[], []]);
});

test("tasks and pull requests from a server that does not say how they are shown are listed all the same", async (ctx) => {
  // As protocol 16 sent them: no `row`, `word`, `taskCounts` or `tone`, the tasks in any order.
  const { client, bridge } = await fakeClient(ctx, () => undefined);
  const task = (id: string, attention: string, reason: string, line?: string) =>
    ({ id, userId: "u1", list: "main_u1", title: id, attention, reason, ...(line ? { line } : {}), createdAt: 1, updatedAt: 1 }) as never;
  const conversation = { id: "s1", kind: "session", pr: { number: 7, url: "https://example.com/pr/7", state: "OPEN", draft: false, checks: "fail" } } as never;
  const tasks = [task("later", "quiet", "idle"), task("first", "blocked", "question", "Which one?")];
  const listed = () => [client.tasks.map((t) => [t.id, t.row.line]), client.taskCounts, client.conversations[0]?.pr?.tone];
  const expected = [
    [
      ["first", "Which one?"],
      ["later", undefined],
    ],
    { waiting: 1, news: 0 },
    "failed",
  ];
  bridge.onStatus("connected");
  bridge.onMessage({ t: "welcome", conversations: [conversation], projects: [], tasks });
  assert.deepEqual(listed(), expected);
  bridge.onMessage({ t: "conversations", conversations: [conversation] });
  bridge.onMessage({ t: "tasks", tasks });
  assert.deepEqual(listed(), expected);
});

// Older history: a request for the page above what is loaded is answered, or ends with the history it was for. The
// conversation asks once as it mounts and again only when its history or `loadingHistory` changes, so a request the
// client dropped while waiting (for a snapshot, a connection, being followed) left it stuck under a turn cut in half.

/** `count` entries from seq `first`, as the host's latest page sends them. */
function page(first: number, count: number): ProjectedEntry[] {
  return Array.from({ length: count }, (_, i) => ({ seq: first + i, id: `e${first + i}`, kind: "assistant", parts: [{ type: "text", text: "step" }] }));
}

function snapshot(entries: readonly ProjectedEntry[], options: { delta?: number; epoch?: number; total?: number } = {}): ServerMessage {
  const last = entries.at(-1)?.seq ?? options.delta ?? 0;
  return {
    t: "snapshot",
    conversation: "s1",
    epoch: options.epoch ?? 1,
    seq: 1,
    total: options.total ?? last,
    entries: [...entries],
    state: { running: true, streaming: false },
    draft: { parts: [] },
    unsent: [],
    interrupted: [],
    ...(options.delta !== undefined ? { delta: true, baseSeq: options.delta } : {}),
  };
}

const historyAsks = (sent: readonly ClientMessage[]) => sent.flatMap((m) => (m.t === "history" ? [m.beforeSeq] : []));

test("older history asked for while a conversation opened again waits for its snapshot is asked of the host once an unchanged snapshot is in", async (ctx) => {
  const sent: ClientMessage[] = [];
  const { client, bridge } = await fakeClient(ctx, (message) => sent.push(message));
  bridge.onStatus("connected");
  // The pointer rested on it in the sidebar: its latest page loaded.
  client.prefetch("s1");
  bridge.onMessage(snapshot(page(30, 50)));
  // Opened: followed with `since`, and the conversation asks for the page above as it mounts.
  const stop = client.subscribe("s1");
  client.loadEarlier("s1");
  assert.deepEqual(historyAsks(sent), [], "asked before the snapshot that may replace the history");
  // Nothing new since: the snapshot leaves the history as it was, so the conversation does not ask again.
  bridge.onMessage(snapshot([], { delta: 79, total: 79 }));
  assert.deepEqual(historyAsks(sent), [30], "the page above the turn cut in half was never asked for");
  assert.equal(client.view("s1").loadingHistory, true);
  bridge.onMessage({ t: "history", conversation: "s1", entries: page(1, 29) });
  assert.deepEqual([client.view("s1").entries[0]?.seq, client.view("s1").entries.length, client.view("s1").loadingHistory], [1, 79, false]);
  stop();
});

test("older history asked for as a conversation mounts, before the app shell follows it, is asked for once it is followed", async (ctx) => {
  const sent: ClientMessage[] = [];
  const { client, bridge } = await fakeClient(ctx, (message) => sent.push(message));
  bridge.onStatus("connected");
  client.prefetch("s1");
  bridge.onMessage(snapshot(page(30, 50)));
  // The conversation's effects run before the app shell's: it asks before it is followed.
  client.loadEarlier("s1");
  const stop = client.subscribe("s1");
  bridge.onMessage(snapshot([], { delta: 79, total: 79 }));
  assert.deepEqual(historyAsks(sent), [30]);
  stop();
});

test("older history asked for offline is asked of the host after the reconnect, also when nothing new came meanwhile", async (ctx) => {
  const sent: ClientMessage[] = [];
  const { client, bridge } = await fakeClient(ctx, (message) => sent.push(message));
  bridge.onStatus("connected");
  const stop = client.subscribe("s1");
  bridge.onMessage(snapshot(page(30, 50)));
  bridge.onStatus("offline");
  client.loadEarlier("s1");
  client.loadEarlier("s1");
  bridge.onStatus("connected");
  assert.deepEqual(historyAsks(sent), [], "asked before the reconnect's snapshot");
  bridge.onMessage(snapshot([], { delta: 79, total: 79 }));
  assert.deepEqual(historyAsks(sent), [30]);
  stop();
});

test("older history asked of the host when the connection went is asked again once connected and in sync", async (ctx) => {
  const sent: ClientMessage[] = [];
  const { client, bridge } = await fakeClient(ctx, (message) => sent.push(message));
  bridge.onStatus("connected");
  const stop = client.subscribe("s1");
  bridge.onMessage(snapshot(page(30, 50)));
  client.loadEarlier("s1");
  assert.deepEqual([historyAsks(sent), client.view("s1").loadingHistory], [[30], true]);
  bridge.onStatus("offline");
  assert.equal(client.view("s1").loadingHistory, false);
  // The conversation sees loading end and asks again: still the same page, kept until it can be asked for.
  client.loadEarlier("s1");
  bridge.onStatus("connected");
  bridge.onMessage(snapshot([], { delta: 79, total: 79 }));
  assert.deepEqual(historyAsks(sent), [30, 30]);
  stop();
});

test("older history the local cache misses while the snapshot is on its way is asked of the host after it", async (ctx) => {
  const sent: ClientMessage[] = [];
  const reads: number[] = [];
  const { client, bridge } = await fakeClient(ctx, (message) => sent.push(message), {
    cacheLoadOlder: async (_id: string, epoch: number) => {
      reads.push(epoch);
      return [];
    },
  });
  bridge.onStatus("connected");
  client.prefetch("s1");
  bridge.onMessage(snapshot(page(30, 50)));
  const stop = client.subscribe("s1");
  client.loadEarlier("s1");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([reads, historyAsks(sent)], [[1], []]);
  bridge.onMessage(snapshot([], { delta: 79, total: 79 }));
  assert.deepEqual([reads, historyAsks(sent)], [[1], [30]], "the cache is read once per epoch, then the host is asked");
  stop();
});

test("older history the local cache found for an epoch a snapshot then replaced is read again for the new one", async (ctx) => {
  const sent: ClientMessage[] = [];
  const reads: { epoch: number; answer: (entries: ProjectedEntry[]) => void }[] = [];
  const { client, bridge } = await fakeClient(ctx, (message) => sent.push(message), {
    cacheLoadOlder: (_id: string, epoch: number) => new Promise<ProjectedEntry[]>((answer) => reads.push({ epoch, answer })),
  });
  bridge.onStatus("connected");
  const stop = client.subscribe("s1");
  bridge.onMessage(snapshot(page(30, 50)));
  client.loadEarlier("s1");
  // The host restarted: the same history under a new epoch (the cache adopts its rows).
  bridge.onMessage(snapshot([], { delta: 79, total: 79, epoch: 2 }));
  reads[0]!.answer(page(1, 29));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(
    reads.map((r) => r.epoch),
    [1, 2],
  );
  reads[1]!.answer(page(1, 29));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([client.view("s1").entries[0]?.seq, historyAsks(sent)], [1, []]);
  stop();
});

test("a request for older history ends when the history it was for is replaced, and the next one is for the new top", async (ctx) => {
  const sent: ClientMessage[] = [];
  const { client, bridge } = await fakeClient(ctx, (message) => sent.push(message));
  bridge.onStatus("connected");
  const stop = client.subscribe("s1");
  bridge.onMessage(snapshot(page(30, 50)));
  client.loadEarlier("s1");
  assert.equal(client.view("s1").loadingHistory, true);
  // A new epoch's full snapshot replaces the history: the page above seq 30 is no longer what is above it.
  bridge.onMessage(snapshot(page(60, 40), { epoch: 2 }));
  assert.equal(client.view("s1").loadingHistory, false);
  // The late answer is for the old top and is not stapled on.
  bridge.onMessage({ t: "history", conversation: "s1", entries: page(1, 29) });
  assert.equal(client.view("s1").entries[0]?.seq, 60);
  client.loadEarlier("s1");
  assert.deepEqual(historyAsks(sent), [30, 60]);
  stop();
});

test("a late answer for an older top is set aside without ending the request asked for the new one", async (ctx) => {
  const sent: ClientMessage[] = [];
  const { client, bridge } = await fakeClient(ctx, (message) => sent.push(message));
  bridge.onStatus("connected");
  const stop = client.subscribe("s1");
  bridge.onMessage(snapshot(page(30, 50)));
  client.loadEarlier("s1");
  bridge.onMessage(snapshot(page(60, 40), { epoch: 2 }));
  client.loadEarlier("s1");
  assert.deepEqual([historyAsks(sent), client.view("s1").loadingHistory], [[30, 60], true]);
  // The answer to the first request arrives, for a top that is gone (in the same batch as the snapshot, as like as not).
  bridge.onMessage({ t: "history", conversation: "s1", entries: page(1, 29) });
  assert.equal(client.view("s1").loadingHistory, true, "the request for the new top was ended by an answer for the old one");
  bridge.onMessage({ t: "history", conversation: "s1", entries: page(1, 59) });
  assert.deepEqual([client.view("s1").entries[0]?.seq, client.view("s1").loadingHistory, historyAsks(sent)], [1, false, [30, 60]]);
  stop();
});

test("older history the host could not be sent, the connection going before its status said so, is asked for once back in sync", async (ctx) => {
  const sent: ClientMessage[] = [];
  let up = true;
  const { client, bridge } = await fakeClient(ctx, () => undefined, {
    send: async (message: ClientMessage) => {
      sent.push(message);
      return up;
    },
  });
  bridge.onStatus("connected");
  const stop = client.subscribe("s1");
  bridge.onMessage(snapshot(page(30, 50)));
  up = false;
  client.loadEarlier("s1");
  await new Promise((resolve) => setTimeout(resolve, 0));
  // Not sent: not loading, and nothing else changed, so the conversation will not ask again by itself.
  assert.equal(client.view("s1").loadingHistory, false);
  up = true;
  bridge.onStatus("offline");
  bridge.onStatus("connected");
  bridge.onMessage(snapshot([], { delta: 79, total: 79 }));
  assert.deepEqual(historyAsks(sent), [30, 30]);
  stop();
});

test("whether the server is this computer's own is what the main process says, kept until it says otherwise", async (ctx) => {
  const { client, bridge } = await fakeClient(ctx, () => {});
  bridge.onStatus("connecting", true);
  assert.equal(client.isLocal, true);
  bridge.onMessage({ t: "welcome", conversations: [], projects: [], self: { isLocal: false } } as unknown as ServerMessage);
  assert.equal(client.isLocal, true);
  bridge.onStatus("connected", false);
  assert.equal(client.isLocal, false);
});

test("a quote is offered only to a server that keeps it: an older one would drop it from the message without a word", () => {
  const host = (protocol: number | undefined) => ({ protocol }) as HostInfo;
  assert.deepEqual(
    [17, 16, undefined].map((protocol) => takesQuotes(host(protocol))),
    [true, false, false],
  );
  assert.equal(takesQuotes(undefined), true, "not connected yet: what is written now goes to a server that is not known");
});

test("without the server, a search within a project finds only that project's conversations and messages", async (ctx) => {
  const message = (conversationId: string, seq: number) => ({
    conversationId,
    seq,
    entryId: `e${seq}`,
    role: "user" as const,
    timestampMs: seq,
    snippet: "maps",
    highlights: [],
  });
  // Two of the other project's messages come first: a cache that is not told whose to look in gives only those.
  const cached = [message("s2", 3), message("s2", 2), message("s1", 1)];
  const { client, bridge } = await fakeClient(ctx, () => undefined, {
    cacheSearch: async (query: string, options?: { conversationIds?: readonly string[]; limit?: number }) => ({
      query,
      tookMs: 0,
      messages: cached.filter((m) => options?.conversationIds?.includes(m.conversationId) ?? true).slice(0, options?.limit),
    }),
  });
  bridge.onMessage({
    t: "welcome",
    conversations: [
      { id: "s1", kind: "session", title: "Offline maps", project: "app" },
      { id: "s2", kind: "session", title: "Maps on the site", project: "site" },
    ],
    projects: [],
    self: {},
  } as unknown as ServerMessage);
  bridge.onStatus("offline");

  const found = await client.search({ query: "maps", project: "app", limit: 2 });
  assert.deepEqual([found.conversations.map((c) => c.id), found.messages.map((m) => m.conversationId)], [["s1"], ["s1"]]);
});
