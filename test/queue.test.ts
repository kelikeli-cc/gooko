import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  applyQueueMutation,
  buildTrackedQueuedItem,
  executeQueueMutation,
  parseQueueMutation,
  type QueuePiLike,
  reconcileQueueWithPi,
  settleQueuedInFlight,
  toPublicQueue,
} from "../src/conversation-queue.ts";
import { writeBlobBufferSync } from "../src/files/blobs.ts";
import { formatFilesForPiPrompt } from "../src/files/user-entry.ts";
import {
  formatCommandKeyMarker,
  formatPeerPromptBody,
  hasAssistantPrefix,
  parseCommandKeyMarker,
  stripAssistantPrefix,
  stripCommandKeyMarker,
} from "../src/gooko/input-format.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import type { CommandBody } from "../src/pi/rpc.ts";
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
    assert.equal(hasAssistantPrefix(stripCommandKeyMarker(queued)), true);
    assert.equal(stripAssistantPrefix(stripCommandKeyMarker(queued)), "帮我看下这份 PR");
    assert.equal(formatPeerPromptBody(stripCommandKeyMarker(queued), "饼干", true), "[From assistant 饼干]\n帮我看下这份 PR");
    assert.equal(hasAssistantPrefix("帮我看下这份 PR"), false);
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

describe("conversation-queue", () => {
  it("reconciles Pi queue_update preserving ids, files, and sender", () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-q-rec-"));
    try {
      const home = gookoHome({ GOOKO_HOME: dir });
      prepareHome(home);
      const blob = writeBlobBufferSync(home, Buffer.from("iVBORw0KGgo=", "base64"));
      const sender: QueuedSender = { kind: "assistant", id: "main", conversationId: "main", name: "Gooko" };
      const img: FileObject = { id: blob.id, name: "a.png", mediaType: "image/png", size: 8 };
      const orig = formatCommandKeyMarker("k-1", "看看截图");
      const raw = formatCommandKeyMarker("k-1", formatFilesForPiPrompt(home, "main", "看看截图", [img]));
      const inFlight = buildTrackedQueuedItem({
        id: "q-1",
        commandKey: "k-1",
        mode: "follow_up",
        rawMessage: raw,
        originalMessage: orig,
        files: [img],
        sender,
        origin: "assistant:main",
        intent: "peer",
      });

      const first = reconcileQueueWithPi([], [], [raw], inFlight);
      assert.equal(first.length, 1);
      assert.equal(first[0]?.id, "q-1");
      assert.equal(first[0]?.text, "看看截图");
      assert.deepEqual(first[0]?.sender, sender);
      assert.equal(first[0]?.files?.length, 1);

      // When Pi consumes the head item, queue becomes empty cleanly.
      const afterConsume = reconcileQueueWithPi(first, [], []);
      assert.equal(afterConsume.length, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

  it("executes clear_queue + ordered re-enqueue and handles already-sent races", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-q-"));
    try {
      const home = gookoHome({ GOOKO_HOME: dir });
      prepareHome(home);
      const store = testStore(join(home.root, "server", "gooko.sqlite"));
      const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
      const blob = writeBlobBufferSync(home, pngBytes);
      const img: FileObject = { id: blob.id, name: "shot.png", mediaType: "image/png", size: pngBytes.length };
      const raw1 = formatCommandKeyMarker("k1", formatFilesForPiPrompt(home, "main", "带图的排队", [img]));
      const q1 = buildTrackedQueuedItem({
        id: "q-1",
        commandKey: "k1",
        mode: "follow_up",
        rawMessage: raw1,
        originalMessage: "带图的排队",
        files: [img],
      });
      const q2 = buildTrackedQueuedItem({ id: "q-2", commandKey: "k2", mode: "follow_up", rawMessage: "第二条", originalMessage: "第二条" });

      const calls: CommandBody[] = [];
      const fakePi: QueuePiLike = {
        running: true,
        async call<T>(cmd: CommandBody): Promise<T> {
          calls.push(cmd);
          if (cmd.type === "clear_queue") return { steering: [], followUp: [raw1, "第二条"] } as T;
          return { disposition: "queued" } as T;
        },
      };

      const res = await executeQueueMutation({
        home,
        store,
        pi: fakePi,
        conversationId: "main",
        trackedItems: [q1, q2],
        mutation: { action: "steer_now", itemId: "q-2" },
      });
      assert.equal(res.alreadySent, false);
      assert.deepEqual(
        res.queuedItems.map((i) => `${i.id}:${i.mode}`),
        ["q-2:steer", "q-1:follow_up"],
      );
      assert.equal(calls[0]?.type, "clear_queue");
      assert.equal(calls[1]?.type, "prompt");
      assert.equal((calls[1] as { streamingBehavior?: string }).streamingBehavior, "steer");
      assert.equal((calls[2] as { streamingBehavior?: string }).streamingBehavior, "followUp");
      assert.equal((calls[2] as { images?: unknown[] }).images?.length, 1);

      // Race: Pi already popped q-2 before clear_queue returned
      const racePi: QueuePiLike = {
        running: true,
        async call<T>(cmd: CommandBody): Promise<T> {
          if (cmd.type === "clear_queue") return { steering: [], followUp: [raw1] } as T;
          return { disposition: "queued" } as T;
        },
      };
      const race = await executeQueueMutation({
        home,
        store,
        pi: racePi,
        conversationId: "main",
        trackedItems: [q1, q2],
        mutation: { action: "delete", itemId: "q-2" },
      });
      assert.equal(race.alreadySent, true);
      assert.deepEqual(
        race.queuedItems.map((i) => i.id),
        ["q-1"],
      );

      // Stop during the hand-back: nothing more goes to Pi; clear_all reports exactly what it took out.
      let prompts = 0;
      const stopPi: QueuePiLike = {
        running: true,
        async call<T>(cmd: CommandBody): Promise<T> {
          if (cmd.type === "clear_queue") return { steering: [], followUp: [raw1, "第二条"] } as T;
          prompts += 1;
          return { disposition: "queued" } as T;
        },
      };
      const stopped = await executeQueueMutation({
        home,
        store,
        pi: stopPi,
        conversationId: "main",
        trackedItems: [q1, q2],
        mutation: { action: "reorder", itemIds: ["q-2", "q-1"] },
        stopped: () => prompts >= 1,
      });
      assert.equal(prompts, 1);
      assert.deepEqual(
        stopped.queuedItems.map((i) => i.id),
        ["q-2"],
      );
      const cleared = await executeQueueMutation({
        home,
        store,
        pi: racePi,
        conversationId: "main",
        trackedItems: [q1, q2],
        mutation: { action: "clear_all" },
      });
      assert.deepEqual(
        cleared.removed?.map((i) => i.text),
        ["带图的排队"],
      );

      // A message Gooko did not hand over itself (a skill Pi expanded, an extension's follow-up) has no command: deleting
      // it hands the rest back all the same.
      const prompted: string[] = [];
      const foreignPi: QueuePiLike = {
        running: true,
        async call<T>(cmd: CommandBody): Promise<T> {
          if (cmd.type === "clear_queue") return { steering: [], followUp: ["expanded skill text", "第二条"] } as T;
          if (cmd.type === "prompt") prompted.push(cmd.message);
          return { disposition: "queued" } as T;
        },
      };
      const foreign = reconcileQueueWithPi([q2], [], ["expanded skill text", "第二条"]);
      const deleted = await executeQueueMutation({
        home,
        store,
        pi: foreignPi,
        conversationId: "main",
        trackedItems: foreign,
        mutation: { action: "delete", itemId: foreign[0]!.id },
      });
      assert.deepEqual(prompted, ["第二条"]);
      assert.deepEqual(
        deleted.queuedItems.map((i) => i.id),
        ["q-2"],
      );

      // Pending notes read-only query
      store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "main", kind: "main", cwd: dir, title: "Gooko" });
      store.addNote("main", "Session 完成了", "sess-1", "action");
      assert.equal(store.pendingNotes("main").length, 1);
      assert.equal(store.pendingNotes("main")[0]?.subject, "sess-1");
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

      // Case A: edit a queued message with a file, then Pi stores the edited version; restart must not mark it interrupted.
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
      let sentToPiA = "";
      const piA: QueuePiLike = {
        running: true,
        async call<T>(cmd: CommandBody): Promise<T> {
          if (cmd.type === "clear_queue") return { steering: [], followUp: [rawA] } as T;
          if (cmd.type === "prompt") sentToPiA = cmd.message;
          return { disposition: "queued" } as T;
        },
      };
      const resA = await executeQueueMutation({
        home,
        store,
        pi: piA,
        conversationId: "main",
        trackedItems: [itemA],
        mutation: { action: "edit", itemId: "q-a", text: editedA },
      });
      assert.equal(resA.alreadySent, false);
      assert.ok(sentToPiA.startsWith("<!--gooko:cmd k-edit-delivered-->"));
      assert.ok(sentToPiA.includes(editedA));
      assert.ok(sentToPiA.includes("shot.png"));

      // Simulate Pi popping & storing the edited entry, then server restarting and running undeliveredCommands.
      store.appendEntries("main", [
        {
          id: "e-a",
          type: "message",
          timestamp: new Date().toISOString(),
          message: { role: "user", content: [{ type: "text", text: sentToPiA }] },
        } as { id: string },
      ]);
      assert.deepEqual(store.undeliveredCommands("main", new Set()), []);
      assert.equal(store.commandState("k-edit-delivered")?.state, "delivered");

      // Case B: edit a queued message, then Stop clears Pi's queue with the edited text; cancelQueued must cancel it cleanly.
      store.recordCommand("k-edit-cancel", "main", { type: "follow_up", message: "旧文案" });
      store.setCommandState("k-edit-cancel", "sent", undefined, "queued");
      const itemB = buildTrackedQueuedItem({ id: "q-b", commandKey: "k-edit-cancel", mode: "follow_up", rawMessage: "旧文案", originalMessage: "旧文案" });
      const piB: QueuePiLike = {
        running: true,
        async call<T>(cmd: CommandBody): Promise<T> {
          if (cmd.type === "clear_queue") return { steering: [], followUp: ["旧文案"] } as T;
          return { disposition: "queued" } as T;
        },
      };
      await executeQueueMutation({
        home,
        store,
        pi: piB,
        conversationId: "main",
        trackedItems: [itemB],
        mutation: { action: "edit", itemId: "q-b", text: "新文案" },
      });
      store.cancelQueued("main", ["新文案"], ["k-edit-cancel"]);
      assert.equal(store.commandState("k-edit-cancel")?.state, "cancelled");
      assert.deepEqual(store.undeliveredCommands("main", new Set()), []);

      // Case C: edit a queued message, then server crashes before delivery; undeliveredCommands reports the EDITED text.
      store.recordCommand("k-edit-lost", "main", { type: "follow_up", message: "未改前" });
      store.setCommandState("k-edit-lost", "sent", undefined, "queued");
      const itemC = buildTrackedQueuedItem({ id: "q-c", commandKey: "k-edit-lost", mode: "follow_up", rawMessage: "未改前", originalMessage: "未改前" });
      const piC: QueuePiLike = {
        running: true,
        async call<T>(cmd: CommandBody): Promise<T> {
          if (cmd.type === "clear_queue") return { steering: [], followUp: ["未改前"] } as T;
          return { disposition: "queued" } as T;
        },
      };
      await executeQueueMutation({
        home,
        store,
        pi: piC,
        conversationId: "main",
        trackedItems: [itemC],
        mutation: { action: "edit", itemId: "q-c", text: "已修改的新版本" },
      });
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

  it("personOnly executeQueueMutation skips clear_queue when the mutation is a no-op on non-person items", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-q-noop-"));
    try {
      const home = gookoHome({ GOOKO_HOME: dir });
      prepareHome(home);
      const store = testStore(join(home.root, "server", "gooko.sqlite"));
      const sysSender: QueuedSender = { kind: "system", id: "secret", conversationId: "main", name: "Secret" };
      const raw = formatCommandKeyMarker("k-sys", "Authorized secret");
      const qSys = buildTrackedQueuedItem({
        id: "q-sys",
        commandKey: "k-sys",
        mode: "follow_up",
        rawMessage: raw,
        originalMessage: raw,
        sender: sysSender,
        origin: "system",
        intent: "secret_resume",
      });
      let piCalls = 0;
      const pi: QueuePiLike = {
        running: true,
        async call<T>(): Promise<T> {
          piCalls += 1;
          return {} as T;
        },
      };
      const cleared = await executeQueueMutation({
        home,
        store,
        pi,
        conversationId: "main",
        trackedItems: [qSys],
        mutation: { action: "clear_all", keepSteer: true },
        personOnly: true,
      });
      assert.equal(piCalls, 0, "must not drain Pi's queue when no person items are affected");
      assert.deepEqual(cleared.removed, []);
      assert.deepEqual(
        cleared.queuedItems.map((i) => i.id),
        ["q-sys"],
      );
      const deleted = await executeQueueMutation({
        home,
        store,
        pi,
        conversationId: "main",
        trackedItems: [qSys],
        mutation: { action: "delete", itemId: "q-sys" },
        personOnly: true,
      });
      assert.equal(piCalls, 0);
      assert.equal(deleted.alreadySent, true);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Pi queues a prompt that starts with `/` (a skill command, a prompt template) in its expanded form. The string it
// queued is the person's message only when it is the one new string in that queue since the message was sent.
describe("a prompt Pi expands while queued", () => {
  const SKILL = "/skill:foo do X";
  const EXPANDED =
    '<skill name="foo" location="/Users/me/repo/.agents/skills/foo/SKILL.md">\nReferences are relative to /Users/me/repo.\n\nBody\n</skill>\n\ndo X';
  const older = () =>
    buildTrackedQueuedItem({ id: "q-old", commandKey: "k-old", mode: "follow_up", rawMessage: "older", originalMessage: "older", fromPerson: true });
  const skill = (mode: "steer" | "follow_up" = "follow_up") =>
    buildTrackedQueuedItem({ id: "q-skill", commandKey: "k-skill", mode, rawMessage: SKILL, originalMessage: SKILL, fromPerson: true });

  it("adopts the one string Pi took while the message was on its way, keeping the person's text", () => {
    const items = reconcileQueueWithPi([older()], [], ["older", EXPANDED], skill(), undefined, ["older"]);
    assert.deepEqual(
      items.map((i) => [i.id, i.commandKey, i.text, i.rawMessage, i.sentMessage]),
      [
        ["q-old", "k-old", "older", "older", undefined],
        ["q-skill", "k-skill", SKILL, EXPANDED, SKILL],
      ],
    );
    assert.ok(!JSON.stringify(toPublicQueue(items)).includes("<skill"), "the dock shows Pi's expansion");
    // Once adopted it is matched by Pi's string, on the next update and when Pi delivers it.
    assert.deepEqual(
      reconcileQueueWithPi(items, [], ["older", EXPANDED]).map((i) => i.id),
      ["q-old", "q-skill"],
    );
    assert.deepEqual(
      reconcileQueueWithPi(items, [], ["older"]).map((i) => i.id),
      ["q-old"],
    );
    // A steer is looked for in Pi's steering queue.
    const steered = reconcileQueueWithPi([], [EXPANDED], [], skill("steer"), undefined, []);
    assert.deepEqual(
      steered.map((i) => [i.id, i.mode, i.text]),
      [["q-skill", "steer", SKILL]],
    );
  });

  it("does not adopt a real stranger", () => {
    const fresh = (items: readonly { commandKey: string }[]) => items.map((i) => i.commandKey);
    // A message that Pi does not expand is matched by its text only: an unknown string is another channel's.
    const plain = buildTrackedQueuedItem({ id: "q-plain", commandKey: "k-plain", mode: "follow_up", rawMessage: "hello", originalMessage: "hello" });
    assert.deepEqual(fresh(reconcileQueueWithPi([], [], ["from an extension"], plain, undefined, [])), [""]);
    // Two new strings since the send (another channel queued too): which one is ours is not known, so neither is taken.
    assert.deepEqual(fresh(reconcileQueueWithPi([], [], ["from an extension", EXPANDED], skill(), undefined, [])), ["", ""]);
    assert.deepEqual(fresh(reconcileQueueWithPi([], [], [EXPANDED, "from an extension"], skill(), undefined, [])), ["", ""]);
    // A stranger that was there before the send keeps its id and is not taken for ours.
    const before = reconcileQueueWithPi([], [], ["from an extension"]);
    const after = reconcileQueueWithPi(before, [], ["from an extension"], skill(), undefined, ["from an extension"]);
    assert.deepEqual(
      after.map((i) => [i.id, i.commandKey]),
      [[before[0]!.id, ""]],
    );
    // A new string in the other queue is not ours (a follow-up is never in Pi's steering queue).
    assert.deepEqual(fresh(reconcileQueueWithPi([], ["from an extension"], [], skill(), undefined, [])), [""]);
    // Without the queue it was sent against (Stop's clear_queue, a restart) nothing is adopted.
    assert.deepEqual(fresh(reconcileQueueWithPi([], [], [EXPANDED], skill())), [""]);
  });

  it("settles the message when Pi answers: kept, added, or given up when another channel queued in the meantime", () => {
    const mine = skill();
    // Adopted, and Pi took exactly one string since the send: it stays.
    const adopted = reconcileQueueWithPi([older()], [], ["older", EXPANDED], mine, undefined, ["older"]);
    assert.deepEqual(
      settleQueuedInFlight(adopted, mine, ["older"]).map((i) => [i.id, i.text]),
      [
        ["q-old", "older"],
        ["q-skill", SKILL],
      ],
    );
    // Not adopted: a message Pi keeps as sent is added at the end, as before; one Pi may have expanded is not, or it
    // would show twice (Pi's queue holds it, as a string not known to be ours).
    const plain = buildTrackedQueuedItem({ id: "q-plain", commandKey: "k-plain", mode: "follow_up", rawMessage: "hello", originalMessage: "hello" });
    const unseen = reconcileQueueWithPi([older()], [], ["older"]);
    assert.deepEqual(
      settleQueuedInFlight(unseen, plain, ["older"]).map((i) => i.id),
      ["q-old", "q-plain"],
    );
    const twoNew = reconcileQueueWithPi([older()], [], ["older", "from an extension", EXPANDED], mine, undefined, ["older"]);
    assert.deepEqual(
      settleQueuedInFlight(twoNew, mine, ["older"]).map((i) => i.commandKey),
      ["k-old", "", ""],
    );
    // Adopted on the first update, but a second new string came before Pi's answer: the adopted one may be the other
    // channel's, so it goes back to being a stranger.
    const raced = reconcileQueueWithPi(adopted, [], ["older", EXPANDED, "from an extension"]);
    const settled = settleQueuedInFlight(raced, mine, ["older"]);
    assert.deepEqual(
      settled.map((i) => [i.commandKey, i.rawMessage]),
      [
        ["k-old", "older"],
        ["", EXPANDED],
        ["", "from an extension"],
      ],
    );
    assert.equal(new Set(settled.map((i) => i.id)).size, 3);
  });

  it("cancels an adopted message by the text it was stored with, and adopts a slash command an edit re-sends", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-queue-expand-"));
    try {
      const home = gookoHome({ GOOKO_HOME: dir });
      prepareHome(home);
      const store = testStore(join(dir, "gooko.db"));
      store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "main", kind: "main", cwd: dir, title: "Gooko" });
      for (const [key, message] of [
        ["k-old", "older"],
        ["k-skill", SKILL],
      ] as const) {
        store.recordCommand(key, "main", { type: "follow_up", message });
        store.setCommandState(key, "sent", undefined, "queued");
      }
      // A Pi that expands what starts with `/skill:`, and the queue its latest `queue_update` showed.
      let followUp: string[] = [];
      const seen = { steering: [] as string[], followUp: [] as string[] };
      const prompted: string[] = [];
      const pi: QueuePiLike = {
        running: true,
        async call<T>(cmd: CommandBody): Promise<T> {
          if (cmd.type === "clear_queue") {
            const out = { steering: [], followUp };
            followUp = [];
            seen.followUp = [];
            return out as T;
          }
          if (cmd.type === "prompt") {
            prompted.push(cmd.message);
            followUp.push(cmd.message.startsWith("/skill:foo ") ? `<skill name="foo">Body</skill>\n\n${cmd.message.slice(11)}` : cmd.message);
            seen.followUp = [...followUp];
          }
          return { disposition: "queued" } as T;
        },
      };
      followUp = ["older", EXPANDED];
      const items = reconcileQueueWithPi([older()], [], followUp, skill(), undefined, ["older"]);

      // Editing the older item re-sends the adopted one as Pi holds it, which Pi keeps as it is.
      const edited = await executeQueueMutation({
        home,
        store,
        pi,
        conversationId: "main",
        trackedItems: items,
        mutation: { action: "edit", itemId: "q-old", text: "older, edited" },
        piQueue: () => seen,
      });
      assert.deepEqual(prompted, ["older, edited", EXPANDED]);
      assert.deepEqual(
        edited.queuedItems.map((i) => [i.id, i.text]),
        [
          ["q-old", "older, edited"],
          ["q-skill", SKILL],
        ],
      );

      // Editing it into another skill command: Pi expands what is re-sent, and that is the item's string now.
      prompted.length = 0;
      const reworded = await executeQueueMutation({
        home,
        store,
        pi,
        conversationId: "main",
        trackedItems: edited.queuedItems,
        mutation: { action: "edit", itemId: "q-skill", text: "/skill:foo do Y" },
        piQueue: () => seen,
      });
      assert.deepEqual(prompted, ["older, edited", "/skill:foo do Y"]);
      const again = reworded.queuedItems[1]!;
      assert.deepEqual([again.id, again.text, again.rawMessage, again.sentMessage], ["q-skill", "/skill:foo do Y", followUp[1], "/skill:foo do Y"]);
      assert.deepEqual(
        reconcileQueueWithPi(reworded.queuedItems, [], followUp).map((i) => i.id),
        ["q-old", "q-skill"],
      );

      // Deleting it cancels its command, which holds the person's text, not Pi's expansion.
      await executeQueueMutation({
        home,
        store,
        pi,
        conversationId: "main",
        trackedItems: reworded.queuedItems,
        mutation: { action: "delete", itemId: "q-skill" },
        piQueue: () => seen,
      });
      assert.equal(store.commandState("k-skill")?.state, "cancelled");
      assert.equal(store.commandState("k-old")?.state, "sent");
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
