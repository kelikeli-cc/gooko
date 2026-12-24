import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { QueueChange } from "../src/agent/channel.ts";
import { MessageQueue } from "../src/agent/message-queue.ts";
import type { AgentProcess } from "../src/agent/process.ts";
import {
  agentMode,
  applyQueueMutation,
  arrangeAs,
  buildTrackedQueuedItem,
  executeQueueMutation,
  parseQueueMutation,
  type QueueMutation,
  type TrackedQueuedItem,
} from "../src/conversation-queue.ts";
import { writeBlobBufferSync } from "../src/files/blobs.ts";
import { formatFilesForPiPrompt } from "../src/files/user-entry.ts";
import { formatCommandKeyMarker, formatPeerPromptBody, parseCommandKeyMarker, stripAssistantPrefix, stripCommandKeyMarker } from "../src/gooko/input-format.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import type { FileObject, QueuedSender } from "../src/protocol.ts";
import { TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

describe("command-key-marker", () => {
  it("round-trips key-only markers and strips the model-facing peer prefix", () => {
    const body = formatPeerPromptBody("帮我看下这份 PR", "饼干", true);
    const tagged = formatCommandKeyMarker("cmd-1", body);
    assert.ok(tagged.startsWith("<!--gooko:cmd cmd-1-->"));
    assert.ok(tagged.includes("[From assistant 饼干]\n帮我看下这份 PR"));
    assert.equal(parseCommandKeyMarker(tagged), "cmd-1");
    assert.equal(stripAssistantPrefix(stripCommandKeyMarker(tagged)), "帮我看下这份 PR");
  });

  it("reads the peer prefix of a queued prompt and writes it once when it is sent again", () => {
    const queued = "<!--gooko:cmd cmd-queued-->\n[From assistant 饼干]\n帮我看下这份 PR";
    assert.equal(stripAssistantPrefix(stripCommandKeyMarker(queued)), "帮我看下这份 PR");
    assert.equal(formatPeerPromptBody(stripCommandKeyMarker(queued), "饼干", true), "[From assistant 饼干]\n帮我看下这份 PR");
    assert.equal(stripAssistantPrefix("帮我看下这份 PR"), "帮我看下这份 PR");
  });

  it("never embeds JSON or avatar metadata into the wire marker", () => {
    const tagged = formatCommandKeyMarker("cmd-2", "hi");
    assert.equal(tagged, "<!--gooko:cmd cmd-2-->\nhi");
    assert.doesNotMatch(tagged, /avatar/);
    assert.doesNotMatch(tagged, /gooko:from/);
  });

  it("leaves plain assistant-looking text without a command key marker untouched", () => {
    assert.equal(parseCommandKeyMarker("[From assistant Gooko]\n请检查构建日志"), undefined);
    assert.equal(stripCommandKeyMarker("[From assistant Gooko]\n请检查构建日志"), "[From assistant Gooko]\n请检查构建日志");
  });

  it("leaves normal owner messages untouched", () => {
    assert.equal(parseCommandKeyMarker("普通用户消息"), undefined);
    assert.equal(stripCommandKeyMarker("普通用户消息"), "普通用户消息");
  });
});

/** An agent with these messages waiting in its queue; `got`: ones the model takes before it hears the next command. */
function agentWith(items: readonly TrackedQueuedItem[], got: readonly string[] = []) {
  const queue = new MessageQueue(() => {});
  for (const item of items) queue.push({ id: item.id, mode: agentMode(item.mode), text: item.rawMessage });
  const orders: (readonly QueueChange[])[] = [];
  const call = async (command: { type: string; order?: readonly QueueChange[] }) => {
    assert.equal(command.type, "arrange_queue");
    for (const item of queue.items) if (!("custom" in item) && got.includes(item.id!)) queue.take(item);
    orders.push(command.order!);
    return queue.arrange(command.order!);
  };
  return { queue, orders, agent: { call } as Pick<AgentProcess, "call"> };
}

describe("conversation-queue", () => {
  it("shows the queue as the agent has it: its order and modes, with the text, files and sender kept here", () => {
    const sender: QueuedSender = { kind: "assistant", id: "main", conversationId: "main", name: "Gooko" };
    const files: FileObject[] = [{ id: "f".repeat(64), name: "a.png", mediaType: "image/png", size: 8 }];
    const mk = (id: string, more: object = {}) =>
      buildTrackedQueuedItem({ id, commandKey: `k-${id}`, mode: "follow_up", rawMessage: `raw ${id}`, originalMessage: `text ${id}`, ...more });
    const known = [mk("q-1", { files, sender, intent: "peer" }), mk("q-2"), mk("q-taken")];
    const shown = arrangeAs(
      [
        { id: "q-2", mode: "steer" },
        { id: "q-nobody-knows", mode: "followUp" },
        { id: "q-1", mode: "followUp" },
      ],
      known,
    );
    assert.deepEqual(shown, [{ ...known[1], mode: "steer" }, known[0]]);
  });

  it("edits an item in place preserving exact queue order and peer prefix", () => {
    const sender: QueuedSender = { kind: "assistant", id: "starlight", conversationId: "assistant_starlight", name: "星光" };
    const a = buildTrackedQueuedItem({ id: "q-a", commandKey: "ka", mode: "follow_up", rawMessage: "第一条", originalMessage: "第一条" });
    const bOrig = formatCommandKeyMarker("kb", formatPeerPromptBody("第二条原稿", sender.name, true));
    const b = buildTrackedQueuedItem({
      id: "q-b",
      commandKey: "kb",
      mode: "follow_up",
      rawMessage: bOrig,
      originalMessage: bOrig,
      sender,
      origin: "assistant:assistant_starlight",
      intent: "peer",
      hadAssistantPrefix: true,
    });
    const c = buildTrackedQueuedItem({ id: "q-c", commandKey: "kc", mode: "follow_up", rawMessage: "第三条", originalMessage: "第三条" });

    const outcome = applyQueueMutation([a, b, c], { action: "edit", itemId: "q-b", text: "第二条改后" });
    assert.equal(outcome.targetFound, true);
    assert.deepEqual(
      outcome.nextItems.map((i) => i.id),
      ["q-a", "q-b", "q-c"],
    );
    assert.equal(outcome.nextItems[1]?.text, "第二条改后");
    assert.deepEqual(outcome.nextItems[1]?.sender, sender);
    assert.ok(outcome.nextItems[1]?.rawMessage.includes("[From assistant 星光]\n第二条改后"));
  });

  it("treats empty edit without files as delete", () => {
    const a = buildTrackedQueuedItem({ id: "q-a", commandKey: "ka", mode: "follow_up", rawMessage: "A", originalMessage: "A" });
    const b = buildTrackedQueuedItem({ id: "q-b", commandKey: "kb", mode: "follow_up", rawMessage: "B", originalMessage: "B" });
    const outcome = applyQueueMutation([a, b], { action: "edit", itemId: "q-a", text: "   ", files: [] });
    assert.equal(outcome.targetFound, true);
    assert.deepEqual(
      outcome.nextItems.map((i) => i.id),
      ["q-b"],
    );
    assert.deepEqual(
      outcome.removedItems.map((i) => i.id),
      ["q-a"],
    );
  });

  it("promotes a follow_up item to steer ahead of remaining follow_up items", () => {
    const s1 = buildTrackedQueuedItem({ id: "q-s1", commandKey: "ks1", mode: "steer", rawMessage: "S1", originalMessage: "S1" });
    const f1 = buildTrackedQueuedItem({ id: "q-f1", commandKey: "kf1", mode: "follow_up", rawMessage: "F1", originalMessage: "F1" });
    const f2 = buildTrackedQueuedItem({ id: "q-f2", commandKey: "kf2", mode: "follow_up", rawMessage: "F2", originalMessage: "F2" });
    const outcome = applyQueueMutation([s1, f1, f2], { action: "steer_now", itemId: "q-f2" });
    assert.deepEqual(
      outcome.nextItems.map((i) => `${i.id}:${i.mode}`),
      ["q-s1:steer", "q-f2:steer", "q-f1:follow_up"],
    );
  });

  it("clear_all with keepSteer drops only the follow_up items", () => {
    const mk = (id: string, mode: "steer" | "follow_up") => buildTrackedQueuedItem({ id, commandKey: `k-${id}`, mode, rawMessage: id, originalMessage: id });
    const items = [mk("q-s1", "steer"), mk("q-f1", "follow_up"), mk("q-f2", "follow_up")];
    const outcome = applyQueueMutation(items, { action: "clear_all", keepSteer: true });
    assert.deepEqual(
      outcome.nextItems.map((i) => i.id),
      ["q-s1"],
    );
    assert.deepEqual(
      outcome.removedItems.map((i) => i.id),
      ["q-f1", "q-f2"],
    );
    assert.equal(applyQueueMutation(items, { action: "clear_all" }).nextItems.length, 0);
    assert.deepEqual(parseQueueMutation({ action: "clear_all", keepSteer: true }), { action: "clear_all", keepSteer: true });
  });

  it("reorders follow_up items, keeping steer items first and unlisted items after the listed ones", () => {
    const mk = (id: string, mode: "steer" | "follow_up") => buildTrackedQueuedItem({ id, commandKey: `k-${id}`, mode, rawMessage: id, originalMessage: id });
    const items = [mk("q-s1", "steer"), mk("q-f1", "follow_up"), mk("q-f2", "follow_up"), mk("q-f3", "follow_up")];
    const outcome = applyQueueMutation(items, { action: "reorder", itemIds: ["q-f3", "q-gone", "q-s1", "q-f1", "q-f3"] });
    assert.deepEqual(
      outcome.nextItems.map((i) => `${i.id}:${i.mode}`),
      ["q-s1:steer", "q-f3:follow_up", "q-f1:follow_up", "q-f2:follow_up"],
    );
    assert.equal(outcome.removedItems.length, 0);
    assert.equal(outcome.targetFound, true);
  });

  it("changes the agent's queue in one step, and leaves out what the model got meanwhile", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-q-"));
    try {
      const home = gookoHome({ GOOKO_HOME: dir });
      prepareHome(home);
      const store = testStore(join(home.root, "server", "gooko.sqlite"));
      store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "main", kind: "main", cwd: dir, title: "Gooko" });
      const mk = (id: string) => buildTrackedQueuedItem({ id, commandKey: `k-${id}`, mode: "follow_up", rawMessage: id, originalMessage: id });
      const change = async (mutation: QueueMutation, got: readonly string[] = []) => {
        const items = [mk("q-1"), mk("q-2"), mk("q-3")];
        for (const { commandKey, text } of items) {
          store.recordCommand(commandKey, "main", { type: "follow_up", message: text });
          store.setCommandState(commandKey, "sent", undefined, "queued");
        }
        const { agent, queue, orders } = agentWith(items, got);
        const shown = { queuedItems: items };
        const { alreadySent, withdrawn } = await executeQueueMutation({ home, store, agent, conversationId: "main", queue: shown, mutation });
        const now = shown.queuedItems.map((item) => `${item.id}:${agentMode(item.mode)}`);
        assert.deepEqual(
          queue.waiting.map(({ id, mode }) => `${id}:${mode}`),
          now,
        );
        assert.equal(orders.length, 1);
        const cancelled = items.filter((item) => store.commandState(item.commandKey)?.state === "cancelled").map((item) => item.id);
        assert.deepEqual(
          withdrawn.map((item) => item.id),
          cancelled,
        );
        return { alreadySent, now, cancelled };
      };

      assert.deepEqual(await change({ action: "steer_now", itemId: "q-3" }), {
        alreadySent: false,
        now: ["q-3:steer", "q-1:followUp", "q-2:followUp"],
        cancelled: [],
      });
      assert.deepEqual(await change({ action: "delete", itemId: "q-2" }), { alreadySent: false, now: ["q-1:followUp", "q-3:followUp"], cancelled: ["q-2"] });
      // The model was quicker: the message is with it, not deleted.
      assert.deepEqual(await change({ action: "delete", itemId: "q-1" }, ["q-1"]), {
        alreadySent: true,
        now: ["q-2:followUp", "q-3:followUp"],
        cancelled: [],
      });
      assert.deepEqual(await change({ action: "reorder", itemIds: ["q-3", "q-1", "q-2"] }, ["q-1"]), {
        alreadySent: false,
        now: ["q-3:followUp", "q-2:followUp"],
        cancelled: [],
      });
      assert.deepEqual(await change({ action: "clear_all" }, ["q-1"]), { alreadySent: false, now: [], cancelled: ["q-2", "q-3"] });
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an edited message goes to the agent with its new words and its pictures, the others by name alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-q-"));
    try {
      const home = gookoHome({ GOOKO_HOME: dir });
      prepareHome(home);
      const store = testStore(join(home.root, "server", "gooko.sqlite"));
      const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
      const img: FileObject = { id: writeBlobBufferSync(home, pngBytes).id, name: "shot.png", mediaType: "image/png", size: pngBytes.length };
      const q1 = buildTrackedQueuedItem({
        id: "q-1",
        commandKey: "k1",
        mode: "follow_up",
        rawMessage: formatCommandKeyMarker("k1", formatFilesForPiPrompt(home, "main", "带图的排队", [img])),
        originalMessage: "带图的排队",
        files: [img],
      });
      const q2 = buildTrackedQueuedItem({ id: "q-2", commandKey: "k2", mode: "steer", rawMessage: "第二条", originalMessage: "第二条" });
      const { agent, orders } = agentWith([q2, q1]);
      const queue = { queuedItems: [q2, q1] };
      await executeQueueMutation({ home, store, agent, conversationId: "main", queue, mutation: { action: "edit", itemId: "q-1", text: "改过的" } });
      const [first, second] = orders[0]!;
      assert.deepEqual(first, { id: "q-2", mode: "steer" });
      assert.equal(second?.message, queue.queuedItems[1]?.rawMessage);
      assert.match(second!.message!, /^<!--gooko:cmd k1-->\n改过的[\s\S]*shot\.png/);
      assert.equal(second?.images?.length, 1);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps stored queued commands in sync across edit, delivery, cancel, and restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-queue-edit-"));
    try {
      const home = { root: dir, piDir: join(dir, "pi"), sessionsDir: join(dir, "sessions") };
      const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
      const blob = writeBlobBufferSync(home, pngBytes);
      const store = testStore(join(dir, "gooko.db"));
      store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "main", kind: "main", cwd: dir, title: "Gooko" });
      store.files.upsertFile({ id: blob.id, sniffedType: "image/png", size: pngBytes.length });
      const att: FileObject = { id: blob.id, name: "shot.png", mediaType: "image/png", size: pngBytes.length };

      // Case A: edit a queued message with a file, then the edited version is stored; restart must not mark it interrupted.
      const originalA = "第一段内容";
      const editedA = "第一段内容\n\n补充的第二段";
      const rawA = formatCommandKeyMarker("k-edit-delivered", formatFilesForPiPrompt(home, "main", originalA, [att]));
      store.recordCommand("k-edit-delivered", "main", { type: "follow_up", message: originalA, files: [att] }, { files: [att] });
      store.setCommandState("k-edit-delivered", "sent", undefined, "queued");
      const itemA = buildTrackedQueuedItem({
        id: "q-a",
        commandKey: "k-edit-delivered",
        mode: "follow_up",
        rawMessage: rawA,
        originalMessage: originalA,
        files: [att],
      });
      const edit = async (item: TrackedQueuedItem, text: string) => {
        const { agent, queue } = agentWith([item]);
        const mutation = { action: "edit", itemId: item.id, text } as const;
        const { alreadySent } = await executeQueueMutation({ home, store, agent, conversationId: "main", queue: { queuedItems: [item] }, mutation });
        assert.equal(alreadySent, false);
        const [waiting] = queue.items;
        assert.ok(waiting && "text" in waiting);
        return waiting.text;
      };
      const sentA = await edit(itemA, editedA);
      assert.ok(sentA.startsWith("<!--gooko:cmd k-edit-delivered-->"));
      assert.ok(sentA.includes(editedA));
      assert.ok(sentA.includes("shot.png"));

      // The model gets the edited message, then the server restarts and looks for commands that were lost.
      store.appendEntries("main", [
        {
          id: "e-a",
          type: "message",
          timestamp: new Date().toISOString(),
          message: { role: "user", content: [{ type: "text", text: sentA }] },
        } as { id: string },
      ]);
      assert.deepEqual(store.undeliveredCommands("main", new Set()), []);
      assert.equal(store.commandState("k-edit-delivered")?.state, "delivered");

      // Case B: edit a queued message, then Stop withdraws it.
      store.recordCommand("k-edit-cancel", "main", { type: "follow_up", message: "旧文案" });
      store.setCommandState("k-edit-cancel", "sent", undefined, "queued");
      const itemB = buildTrackedQueuedItem({ id: "q-b", commandKey: "k-edit-cancel", mode: "follow_up", rawMessage: "旧文案", originalMessage: "旧文案" });
      await edit(itemB, "新文案");
      store.cancelQueued("main", ["k-edit-cancel"]);
      assert.equal(store.commandState("k-edit-cancel")?.state, "cancelled");
      assert.deepEqual(store.undeliveredCommands("main", new Set()), []);

      // Case C: edit a queued message, then server crashes before delivery; undeliveredCommands reports the EDITED text.
      store.recordCommand("k-edit-lost", "main", { type: "follow_up", message: "未改前" });
      store.setCommandState("k-edit-lost", "sent", undefined, "queued");
      const itemC = buildTrackedQueuedItem({ id: "q-c", commandKey: "k-edit-lost", mode: "follow_up", rawMessage: "未改前", originalMessage: "未改前" });
      await edit(itemC, "已修改的新版本");
      assert.deepEqual(store.undeliveredCommands("main", new Set()), [{ key: "k-edit-lost", message: "已修改的新版本" }]);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates update_queue request params", () => {
    assert.deepEqual(parseQueueMutation({ action: "clear_all" }), { action: "clear_all" });
    assert.deepEqual(parseQueueMutation({ action: "delete", itemId: "q-1" }), { action: "delete", itemId: "q-1" });
    assert.deepEqual(parseQueueMutation({ action: "steer_now", itemId: "q-2" }), { action: "steer_now", itemId: "q-2" });
    assert.deepEqual(parseQueueMutation({ action: "reorder", itemIds: ["q-2", "q-1"] }), { action: "reorder", itemIds: ["q-2", "q-1"] });
    assert.throws(() => parseQueueMutation({ action: "reorder", itemIds: "q-1" }));
    assert.throws(() => parseQueueMutation({ action: "reorder", itemIds: ["q-1", 2] }));
    assert.throws(() => parseQueueMutation({ action: "delete" }));
    assert.throws(() => parseQueueMutation({ action: "bogus", itemId: "q-1" }));
  });

  it("a change the agent did not take leaves what waits as it was", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-queue-refused-"));
    const home = gookoHome({ GOOKO_HOME: dir });
    prepareHome(home);
    const store = testStore(join(home.root, "server", "gooko.sqlite"));
    try {
      const [first, second] = ["a", "b"].map((id) =>
        buildTrackedQueuedItem({ id, commandKey: `k-${id}`, mode: "follow_up", rawMessage: id, originalMessage: id, fromPerson: true }),
      );
      const queue = { queuedItems: [first!, second!] };
      const agent = {
        call: async () => {
          throw new Error("no answer");
        },
      };
      await assert.rejects(
        executeQueueMutation({ home, store, agent, conversationId: "main", queue, mutation: { action: "delete", itemId: "a" }, personOnly: true }),
      );
      assert.deepEqual(queue.queuedItems, [first, second]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("personOnly mutations never clear, edit, delete, promote, or displace non-person (system/assistant) queued items", () => {
    const sysSender: QueuedSender = { kind: "system", id: "secret", conversationId: "s1", name: "Secret" };
    const asstSender: QueuedSender = { kind: "assistant", id: "scout", conversationId: "assistant_scout", name: "Scout" };
    const mk = (id: string, text: string, sender?: QueuedSender) => {
      const raw = sender ? formatCommandKeyMarker(`k-${id}`, text) : text;
      return buildTrackedQueuedItem({
        id,
        commandKey: `k-${id}`,
        mode: "follow_up",
        rawMessage: raw,
        originalMessage: raw,
        ...(sender ? { sender } : {}),
      });
    };
    const items = [mk("q-sys", "Authorized secret", sysSender), mk("q-me1", "My first"), mk("q-asst", "From Scout", asstSender), mk("q-me2", "My second")];

    // clear_all (keepSteer) drops ONLY the person's own items, keeping system/assistant intact and excluding them from removed/Undo.
    const cleared = applyQueueMutation(items, { action: "clear_all", keepSteer: true }, { personOnly: true });
    assert.deepEqual(
      cleared.nextItems.map((i) => i.id),
      ["q-sys", "q-asst"],
    );
    assert.deepEqual(
      cleared.removedItems.map((i) => i.id),
      ["q-me1", "q-me2"],
    );

    // edit / delete / steer_now refuse non-person items without mutating the queue.
    for (const mutation of [
      { action: "edit", itemId: "q-sys", text: "Hijacked" },
      { action: "delete", itemId: "q-asst" },
      { action: "steer_now", itemId: "q-sys" },
    ] as const) {
      const res = applyQueueMutation(items, mutation, { personOnly: true });
      assert.equal(res.targetFound, false);
      assert.deepEqual(
        res.nextItems.map((i) => i.id),
        ["q-sys", "q-me1", "q-asst", "q-me2"],
      );
    }

    // reorder swaps only the person's own slots while leaving non-person items pinned in place.
    const reordered = applyQueueMutation(items, { action: "reorder", itemIds: ["q-me2", "q-me1"] }, { personOnly: true });
    assert.deepEqual(
      reordered.nextItems.map((i) => i.id),
      ["q-sys", "q-me2", "q-asst", "q-me1"],
    );
  });

  it("does not trouble the agent for a change that changes nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-q-noop-"));
    try {
      const home = gookoHome({ GOOKO_HOME: dir });
      prepareHome(home);
      const store = testStore(join(home.root, "server", "gooko.sqlite"));
      const raw = formatCommandKeyMarker("k-sys", "Authorized secret");
      const sender: QueuedSender = { kind: "system", id: "secret", conversationId: "main", name: "Secret" };
      const system = { sender, origin: "system", intent: "secret_resume" } as const;
      const item = buildTrackedQueuedItem({ id: "q-sys", commandKey: "k-sys", mode: "follow_up", rawMessage: raw, originalMessage: raw, ...system });
      const { agent, orders } = agentWith([item]);
      const queue = { queuedItems: [item] };
      const change = (mutation: QueueMutation) => executeQueueMutation({ home, store, agent, conversationId: "main", queue, mutation, personOnly: true });
      assert.deepEqual(await change({ action: "clear_all", keepSteer: true }), { alreadySent: false, withdrawn: [] });
      assert.deepEqual(await change({ action: "delete", itemId: "q-sys" }), { alreadySent: true, withdrawn: [] });
      assert.deepEqual(orders, []);
      assert.deepEqual(queue.queuedItems, [item]);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
