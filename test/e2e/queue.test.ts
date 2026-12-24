// Real Pi E2E for messages queued behind a running turn. The server names each by an id
// and the agent tells which of them still wait (`queue_update`, `arrange_queue`). test/queue.test.ts and
// test/models/message-queue.tear.ts check each side without the other; this checks both together.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ClientContext, QueuedMessage } from "../../src/protocol.ts";
import { tmpRoot } from "../helpers.ts";
import { realPi } from "./harness.ts";
import { promptLab } from "./prompt-lab.ts";

interface QueueEvent {
  readonly queue: readonly QueuedMessage[];
  readonly handoff: readonly unknown[];
}

test("real Pi E2E queue: steer and follow-ups keep their ids and order, and edits go through Pi's clear_queue", { timeout: 90_000 }, async () => {
  const pi = await realPi("queue");
  const { host, store, conv } = pi;
  const queue = () => pi.live<{ type: "gooko_dock"; dock: { queue: QueueEvent["queue"] } }>("gooko_dock").at(-1)?.dock.queue ?? [];
  const texts = () => queue().map((item) => [item.mode, item.text]);
  try {
    // A slow reply leaves a few seconds to queue behind it.
    assert.equal((await host.command("run", conv, { type: "prompt", message: "[HOLD_STREAM] go" })).t, "ack");
    await pi.until(() => pi.live("agent_start").length > 0, "the run to start");

    for (const [key, type, message] of [
      ["f1", "follow_up", "FU-1 ALPHA"],
      ["s1", "steer", "ST-1 OMEGA"],
      ["f2", "follow_up", "FU-2 drop me"],
      ["f3", "follow_up", "FU-3 你好"],
    ] as const) {
      assert.deepEqual(await host.command(key, conv, { type, message }), {
        t: "ack",
        key,
        status: "accepted",
        disposition: type === "steer" ? "steered" : "queued",
      });
    }
    // A steer goes before the follow-ups, which keep the order they came in.
    assert.deepEqual(texts(), [
      ["steer", "ST-1 OMEGA"],
      ["follow_up", "FU-1 ALPHA"],
      ["follow_up", "FU-2 drop me"],
      ["follow_up", "FU-3 你好"],
    ]);
    const ids = new Map(queue().map((item) => [item.text, item.id]));

    // Deleting and editing drain Pi's queue (clear_queue) and put the rest back.
    await host.updateQueue(conv, { action: "delete", itemId: ids.get("FU-2 drop me")! });
    await host.updateQueue(conv, { action: "edit", itemId: ids.get("FU-3 你好")!, text: "FU-3 再见" });
    assert.deepEqual(texts(), [
      ["steer", "ST-1 OMEGA"],
      ["follow_up", "FU-1 ALPHA"],
      ["follow_up", "FU-3 再见"],
    ]);
    // Every item Pi reported back was matched to the one Gooko queued: none came back as a stranger with a new id.
    assert.deepEqual(
      queue().map((item) => item.id),
      [ids.get("ST-1 OMEGA"), ids.get("FU-1 ALPHA"), ids.get("FU-3 你好")],
    );

    await pi.until(() => queue().length === 0 && pi.live("agent_settled").length > 0, "the queue to drain");
    await pi.until(() => pi.shape().at(-1) === "message:assistant" && pi.shape().filter((s) => s === "message:user").length === 4, "the last reply");

    const users = store
      .entries(conv, 500)
      .map((row) => row.entry as { message?: { role?: string; content?: unknown } })
      .filter((entry) => entry.message?.role === "user")
      .map((entry) => JSON.stringify(entry.message?.content));
    assert.equal(users.length, 4);
    assert.match(users[0]!, /HOLD_STREAM/);
    assert.match(users[1]!, /ST-1 OMEGA/);
    assert.match(users[2]!, /FU-1 ALPHA/);
    assert.match(users[3]!, /FU-3 再见/);
    assert.ok(!users.some((text) => /drop me|你好/.test(text)), "a deleted or replaced item still reached Pi");

    assert.deepEqual(
      store.entries(conv, 500).map((row) => row.entryId),
      await host.sessionEntryIds(conv),
    );
  } finally {
    await pi.close();
  }
});

// Pi queues a skill command (and a prompt template) expanded: the whole SKILL.md with its path on the host. It is still
// the person's message: one item with their text, and Stop hands that text back.
test("real Pi E2E queue: a skill command queued behind a turn is the person's one item, and Stop gives it back", { timeout: 90_000 }, async () => {
  const skills = mkdtempSync(join(tmpRoot(), "gooko-e2e-skills-"));
  mkdirSync(join(skills, "foo"));
  writeFileSync(join(skills, "foo", "SKILL.md"), "---\nname: foo\ndescription: Does foo things\n---\n\nFOO SKILL BODY\n");
  const pi = await realPi("queue-skill", [], { skills: [skills] });
  const { host, store, conv } = pi;
  const docks = () => pi.live<{ type: "gooko_dock"; dock: { queue: QueueEvent["queue"] } }>("gooko_dock");
  const queue = () => docks().at(-1)?.dock.queue ?? [];
  // From the person's device: what they sent is theirs to get back on Stop.
  const client: ClientContext = {
    deviceId: "d-1",
    language: "en",
    userId: store.accounts.owner().id,
    role: "owner",
    deviceName: "Mac",
    isLocal: true,
    platform: "macos",
    remoteAddress: "127.0.0.1",
    connectedAt: 0,
    lastActiveAt: 0,
  };
  try {
    assert.equal((await host.command("run", conv, { type: "prompt", message: "[HOLD_STREAM] go" }, client)).t, "ack");
    await pi.until(() => pi.live("agent_start").length > 0, "the run to start");
    assert.deepEqual(await host.command("f1", conv, { type: "follow_up", message: "/skill:foo do X" }, client), {
      t: "ack",
      key: "f1",
      status: "accepted",
      disposition: "queued",
    });
    assert.deepEqual(
      queue().map((item) => [item.mode, item.text]),
      [["follow_up", "/skill:foo do X"]],
    );
    assert.ok(!docks().some((dock) => JSON.stringify(dock).includes("FOO SKILL BODY")), "a dock showed Pi's expansion of the skill");

    const stop = await host.command("stop", conv, { type: "abort" }, client);
    assert.equal(stop.t, "ack");
    assert.deepEqual(
      (stop as { dropped?: QueuedMessage[] }).dropped?.map((item) => item.text),
      ["/skill:foo do X"],
    );
    assert.deepEqual(
      store.unsentMessages(conv).map((item) => [item.id, item.text]),
      [["f1", "/skill:foo do X"]],
    );
    await pi.until(() => queue().length === 0, "the dock to empty");

    // Left in the queue, it reaches Pi as the skill and leaves the dock when Pi takes it.
    assert.equal((await host.command("run2", conv, { type: "prompt", message: "[HOLD_STREAM] again" }, client)).t, "ack");
    await pi.until(() => pi.live("agent_start").length > 1, "the second run to start");
    assert.equal((await host.command("f2", conv, { type: "follow_up", message: "/skill:foo do Y" }, client)).t, "ack");
    assert.deepEqual(
      queue().map((item) => item.text),
      ["/skill:foo do Y"],
    );
    await pi.until(() => queue().length === 0 && pi.shape().filter((s) => s === "message:user").length === 3, "the skill to be taken", 60_000);
    assert.equal(store.commandState("f2")?.state, "sent");
    const last = store
      .entries(conv, 500)
      .map((row) => row.entry as { message?: { role?: string; content?: unknown } })
      .filter((entry) => entry.message?.role === "user")
      .at(-1);
    assert.match(JSON.stringify(last?.message?.content), /FOO SKILL BODY[\s\S]*do Y/);
    assert.ok(!docks().some((dock) => JSON.stringify(dock).includes("FOO SKILL BODY")), "a dock showed Pi's expansion of the skill");
  } finally {
    await pi.close();
    rmSync(skills, { recursive: true, force: true });
  }
});

test("real Pi E2E queue: messages still show as waiting, and are answered, after Gooko cuts off a reply that writes a tool call as text", {
  timeout: 90_000,
}, async () => {
  const lab = await promptLab("queue-leak", { mcp: false });
  const { host, store } = lab;
  const until = async (what: () => boolean) => {
    while (!what()) await sleep(5);
  };
  const id = lab.gooko.createSession({ userId: lab.owner, project: lab.project, title: "leak", origin: "owner" });
  await until(() => store.conversation(id)?.status === "ready");
  lab.api.reply = (request) =>
    JSON.stringify(request.body.messages).includes('"one"')
      ? undefined
      : { text: ['I will run it.\n<invoke name="bash">\n', '<parameter name="command">ls</parameter>\n</invoke>', "\nand on", " and on"], gapMs: 800 };
  const shown: string[][] = [];
  host.watchConversation(id, (frame) => {
    if (frame.t === "live" && frame.event.type === "gooko_dock") shown.push(frame.event.dock.queue.map(({ text }) => text));
  });
  const said = () =>
    store.entries(id, 50).flatMap((row) => {
      const { message } = row.entry as { message?: { role: string; content: string | { text?: string }[] } };
      return message?.role === "user" ? [typeof message.content === "string" ? message.content : message.content.map((part) => part.text).join("")] : [];
    });
  try {
    await host.command("run", id, { type: "prompt", message: "write a call" });
    await until(() => lab.api.requests.length > 0);
    for (const text of ["one", "two"]) await host.command(text, id, { type: "follow_up", message: text });
    await until(() => said().length === 3 && !host.isRunning(id));
    assert.deepEqual(said(), ["write a call", "one", "two"]);
    const steps = shown.map((queue) => queue.join()).filter((queue, at, all) => queue !== all[at - 1]);
    assert.deepEqual(steps.slice(-4), ["one", "one,two", "two", ""]);
  } finally {
    await lab.close();
  }
});
