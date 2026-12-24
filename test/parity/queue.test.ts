// Messages written while a turn runs: how they wait, how a person changes them, and how each reaches the model.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CommandInputMeta } from "../../src/conversation-input.ts";
import { ingestUploadedTempFile } from "../../src/files/ingest.ts";
import type { Command, ServerMessage } from "../../src/protocol.ts";
import { dock, gate, idle, lastSaid, midAnswer, queued, release, settled, shown, started, status, streamed, waiting, waitingCall } from "./control.ts";
import { type Stage, scenario } from "./parity.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** A file the person attached in their app. */
async function attach(lab: Stage, id: string, name: string, bytes: string | Buffer) {
  const dir = join(lab.root, "uploads");
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, name);
  writeFileSync(tmpPath, bytes);
  const { id: file } = await ingestUploadedTempFile(lab.home, lab.store.files.db, { tmpPath, conversationId: id, name, purpose: "attachment" });
  return { id: file, name };
}

/** The person's messages the conversation holds, in order. */
const said = (lab: Stage, id: string) => shown(lab, id).flatMap((line) => (line.startsWith("user: ") ? [line.slice(6)] : []));

scenario("queue/follow-ups-in-order", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "first thing");
  const acks: ServerMessage[] = [];
  acks.push(await lab.send(id, { type: "follow_up", message: "second thing" }));
  // The composer's plain send while a turn runs waits as well.
  acks.push(await lab.send(id, { type: "prompt", message: "third thing" }));
  acks.push(await lab.send(id, { type: "follow_up", message: "第四件事" }));
  lab.note("acks", acks);
  assert.deepEqual(waiting(lab, id), ["follow_up: second thing", "follow_up: third thing", "follow_up: 第四件事"]);
  const before = lab.seen(id, "agent_settled");
  held.open();
  await settled(lab, id, before);
  assert.deepEqual(said(lab, id), ["first thing", "second thing", "third thing", "第四件事"]);
  assert.equal(lab.requests(id).length, 4, "each has an answer of its own");
  lab.note("turns settled", lab.seen(id, "agent_settled") - before);
});

scenario("queue/steer-before-follow-ups", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "start");
  await lab.send(id, { type: "follow_up", message: "later one" });
  lab.note("steer ack", await lab.send(id, { type: "steer", message: "now one" }));
  await lab.send(id, { type: "steer", message: "now two" });
  await lab.send(id, { type: "follow_up", message: "later two" });
  assert.deepEqual(waiting(lab, id), ["steer: now one", "steer: now two", "follow_up: later one", "follow_up: later two"]);
  const before = lab.seen(id, "agent_settled");
  held.open();
  await settled(lab, id, before);
  assert.deepEqual(said(lab, id), ["start", "now one", "now two", "later one", "later two"]);
});

scenario("queue/steer-between-tool-calls", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { text: "Two commands.", calls: [waitingCall("one"), { name: "bash", input: { command: "echo two" } }] },
    { calls: [{ name: "bash", input: { command: "echo three" } }] },
    { text: "Read what you wrote." },
    { text: "And the later one." },
  ]);
  await lab.send(id, { type: "prompt", message: "run things" });
  await started(lab, id, "one");
  await lab.send(id, { type: "follow_up", message: "after all that" });
  await lab.send(id, { type: "steer", message: "use the other folder" });
  const before = lab.seen(id, "agent_settled");
  release(lab, id, "one");
  await settled(lab, id, before);
  const second = JSON.stringify(lab.requests(id)[1]?.body.messages);
  assert.ok(second.includes("one finished") && second.includes("two") && second.includes("use the other folder"), "the steer went with the results");
  assert.ok(!second.includes("after all that"), "the follow-up waited");
});

scenario("queue/changed-by-the-person", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "begin");
  for (const message of ["alpha", "bravo", "charlie", "delta", "echo"]) await lab.send(id, { type: "follow_up", message });
  const ids = Object.fromEntries((dock(lab, id)?.queue ?? []).map((item) => [item.text, item.id]));
  lab.note("deleted", await lab.host.updateQueue(id, { action: "delete", itemId: ids.bravo! }));
  lab.note("edited", await lab.host.updateQueue(id, { action: "edit", itemId: ids.charlie!, text: "  charlie, but better  " }));
  lab.note("reordered", await lab.host.updateQueue(id, { action: "reorder", itemIds: [ids.echo!, "q-unknown", ids.alpha!] }));
  lab.note("sent now", await lab.host.updateQueue(id, { action: "steer_now", itemId: ids.delta! }));
  lab.note("sent now twice", await lab.host.updateQueue(id, { action: "steer_now", itemId: ids.delta! }));
  lab.note("deleted twice", await lab.host.updateQueue(id, { action: "delete", itemId: ids.bravo! }));
  assert.deepEqual(waiting(lab, id), ["steer: delta", "follow_up: echo", "follow_up: alpha", "follow_up: charlie, but better"]);
  // The ones left keep their ids, so an app's row stays the row it was.
  for (const text of ["delta", "echo", "alpha"]) assert.equal(queued(lab, id, text), ids[text]);
  assert.equal(queued(lab, id, "charlie"), ids.charlie);
  // Emptied, it is deleted.
  lab.note("emptied", await lab.host.updateQueue(id, { action: "edit", itemId: ids.alpha!, text: "   " }));
  const before = lab.seen(id, "agent_settled");
  held.open();
  await settled(lab, id, before);
  assert.deepEqual(said(lab, id), ["begin", "delta", "echo", "charlie, but better"]);
});

scenario("queue/cleared", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "begin");
  await lab.send(id, { type: "steer", message: "on its way" });
  await lab.send(id, { type: "follow_up", message: "not this" });
  await lab.send(id, { type: "follow_up", message: "nor this" });
  const kept = await lab.host.updateQueue(id, { action: "clear_all", keepSteer: true });
  lab.note("cleared but the steer", kept);
  assert.deepEqual(waiting(lab, id), ["steer: on its way"]);
  assert.deepEqual(
    kept.removed?.map((item) => item.text),
    ["not this", "nor this"],
  );
  await lab.send(id, { type: "follow_up", message: "one more" });
  lab.note("cleared all", await lab.host.updateQueue(id, { action: "clear_all" }));
  lab.note("cleared again", await lab.host.updateQueue(id, { action: "clear_all" }));
  const before = lab.seen(id, "agent_settled");
  held.open();
  await settled(lab, id, before);
  assert.deepEqual(said(lab, id), ["begin"]);
  // Nothing runs: there is no queue to change.
  lab.note("cleared while idle", await lab.host.updateQueue(id, { action: "clear_all" }));
  lab.note("deleted while idle", await lab.host.updateQueue(id, { action: "delete", itemId: "q-gone" }));
});

scenario("queue/changed-after-it-was-delivered", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "begin");
  await lab.send(id, { type: "follow_up", message: "next" });
  await lab.send(id, { type: "follow_up", message: "last" });
  const [next, last] = [queued(lab, id, "next"), queued(lab, id, "last")];
  const second = gate();
  lab.plan(id, [{ text: ["Answering next", "."], hold: second.opened }]);
  held.open();
  await lab.until(() => streamed(lab, id).includes("Answering next"), "the first queued one to be answered");
  const late = await lab.host.updateQueue(id, { action: "edit", itemId: next, text: "too late" });
  lab.note("edited too late", late);
  assert.equal(late.alreadySent, true);
  assert.equal((await lab.host.updateQueue(id, { action: "edit", itemId: last, text: "last, changed" })).alreadySent, false);
  const before = lab.seen(id, "agent_settled");
  second.open();
  await settled(lab, id, before);
  assert.deepEqual(said(lab, id), ["begin", "next", "last, changed"]);
});

// Which of the two comes first is the machine's: either way the message is answered once, as it was or as changed.
scenario("queue/changed-while-it-is-delivered", { without: ["live", "requests", "entries"] }, async (lab) => {
  const id = await lab.session();
  const outcomes = new Set<string>();
  for (let round = 0; round < 6; round += 1) {
    const held = await midAnswer(lab, id, `round ${round}`);
    await lab.send(id, { type: "follow_up", message: `old ${round}` });
    await lab.send(id, { type: "follow_up", message: `other ${round}` });
    const itemId = queued(lab, id, `old ${round}`);
    const before = lab.seen(id, "agent_settled");
    held.open();
    if (round % 2 === 1) await new Promise((resolve) => setTimeout(resolve, 15 * round));
    const changed = lab.host.updateQueue(id, { action: "edit", itemId, text: `new ${round}` });
    await settled(lab, id, before);
    const { alreadySent } = await changed;
    await idle(lab, id);
    const mine = said(lab, id).filter((text) => text.endsWith(` ${round}`));
    assert.deepEqual([...mine].sort(), [alreadySent ? `old ${round}` : `new ${round}`, `other ${round}`, `round ${round}`].sort());
    outcomes.add(alreadySent ? "old" : "new");
  }
  lab.note("each was answered once, as the answer to the change said", outcomes.size > 0);
});

scenario("queue/a-skill-command", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "begin");
  lab.note("ack", await lab.send(id, { type: "follow_up", message: "/skill:lab-repo-skill on the parser" }));
  await lab.send(id, { type: "follow_up", message: "plain after it" });
  assert.deepEqual(waiting(lab, id), ["follow_up: /skill:lab-repo-skill on the parser", "follow_up: plain after it"]);
  // Changing another one puts the queue back: the command is still one message, in the person's words.
  await lab.host.updateQueue(id, { action: "edit", itemId: queued(lab, id, "plain"), text: "plain, changed" });
  assert.deepEqual(waiting(lab, id), ["follow_up: /skill:lab-repo-skill on the parser", "follow_up: plain, changed"]);
  lab.plan(id, ["The parser it is.", "Plain.", "Now."]);
  const before = lab.seen(id, "agent_settled");
  held.open();
  await settled(lab, id, before);
  assert.ok(JSON.stringify(lab.requests(id)[1]?.body.messages).includes("LAB-SKILL-BODY lab-repo-skill"), "the model got the skill itself");
  // Sent to an idle conversation, and given back by Stop.
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "/skill:lab-repo-skill now" }));
  await midAnswer(lab, id, "again");
  await lab.send(id, { type: "follow_up", message: "/skill:lab-shared-skill later" });
  lab.note("stopped", await lab.send(id, { type: "abort" }));
  await idle(lab, id);
});

scenario("queue/an-unknown-command", {}, async (lab) => {
  const id = await lab.session();
  lab.note("ack", await lab.send(id, { type: "prompt", message: "/no-such-command here" }));
  await idle(lab, id);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "/skill:no-such-skill here" }));
});

scenario("queue/files-and-a-quote", {}, async (lab) => {
  const id = await lab.session();
  const notes = await attach(lab, id, "notes.txt", "some notes\n");
  const picture = await attach(lab, id, "picture.png", PNG);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "look at this", fileIds: [notes] }));
  const held = await midAnswer(lab, id, "begin");
  await lab.send(id, { type: "follow_up", message: "what is on it?", fileIds: [picture] });
  await lab.send(id, { type: "follow_up", message: "why?", quote: { text: "echo: look\nat this", seq: 2 } });
  await lab.send(id, { type: "steer", message: "", fileIds: [notes, picture] });
  lab.note("waiting", dock(lab, id)?.queue);
  // An edit of the words keeps the quote; one of the files replaces them.
  await lab.host.updateQueue(id, { action: "edit", itemId: queued(lab, id, "why?"), text: "why, really?" });
  lab.note("edited", await lab.host.updateQueue(id, { action: "edit", itemId: queued(lab, id, "what is"), text: "what is in them?", fileIds: [notes] }));
  const before = lab.seen(id, "agent_settled");
  held.open();
  await settled(lab, id, before);
  lab.note("a file nobody uploaded", await lab.send(id, { type: "prompt", message: "this one", fileIds: [{ id: "0".repeat(64), name: "nothing.txt" }] }));
});

scenario("queue/the-same-key-twice", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "begin");
  const once: Command = { type: "follow_up", message: "only once" };
  const both = await Promise.all([lab.send(id, once, "same-key"), lab.send(id, once, "same-key")]);
  lab.note("sent twice at once", both);
  const before = lab.seen(id, "agent_settled");
  held.open();
  await settled(lab, id, before);
  lab.note("sent again once it is answered", await lab.send(id, once, "same-key"));
  await idle(lab, id);
  assert.deepEqual(said(lab, id), ["begin", "only once"]);
});

scenario("queue/follow-up-and-steer-while-idle", {}, async (lab) => {
  const id = await lab.session();
  // Nothing has run yet, then nothing runs now: both start a turn.
  await lab.settles(id, async () => lab.note("follow-up", await lab.send(id, { type: "follow_up", message: "a follow-up first" })));
  await lab.settles(id, async () => lab.note("steer", await lab.send(id, { type: "steer", message: "a steer into nothing" })));
  assert.deepEqual(said(lab, id), ["a follow-up first", "a steer into nothing"]);
});

scenario("queue/only-while-running", {}, async (lab) => {
  const id = await lab.session();
  const meta: CommandInputMeta = { onlyIfRunning: true };
  // How another assistant sends one that is only worth something now (`send_to_session` with only_if_running).
  const send = (key: string, message: string) =>
    lab.host.command(key, id, { type: "steer", message }, undefined, { kind: "assistant", conversationId: lab.main }, false, meta);
  lab.note("before anything ran", await send("only-1", "nobody home"));
  const held = await midAnswer(lab, id, "begin");
  lab.note("while it runs", await send("only-2", "in time"));
  const before = lab.seen(id, "agent_settled");
  held.open();
  await settled(lab, id, before);
  lab.note("afterwards", await send("only-3", "too late"));
  assert.equal(shown(lab, id).filter((line) => /nobody home|in time|too late/.test(line)).length, 1);
});

scenario("queue/after-the-provider-refuses", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [waitingCall("one")] }, { status: 400, error: { type: "invalid_request_error", message: "mock: not like this" } }]);
  await lab.send(id, { type: "prompt", message: "run it" });
  await started(lab, id, "one");
  await lab.send(id, { type: "steer", message: "a steer" });
  await lab.send(id, { type: "follow_up", message: "a follow-up" });
  await lab.send(id, { type: "follow_up", message: "another follow-up" });
  const before = lab.seen(id, "agent_settled");
  release(lab, id, "one");
  await settled(lab, id, before);
  lab.note("still waiting after the failure", waiting(lab, id));
  lab.note("turns settled", lab.seen(id, "agent_settled") - before);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "go on" }));
  lab.note("what the person sees", shown(lab, id));
});

scenario("queue/after-stop", {}, async (lab) => {
  const id = await lab.session();
  await midAnswer(lab, id, "begin");
  await lab.send(id, { type: "follow_up", message: "mine, later" });
  await lab.send(id, { type: "steer", message: "mine, now" });
  // Another assistant's message is not the person's to get back.
  lab.note(
    "from an assistant",
    await lab.host.command("peer-1", id, { type: "follow_up", message: "from Gooko" }, undefined, { kind: "assistant", conversationId: lab.main }),
  );
  const ack = await lab.send(id, { type: "abort" });
  lab.note("stopped", ack);
  assert.deepEqual(ack.t === "ack" ? ack.dropped?.map((item) => item.text) : [], ["mine, now", "mine, later"]);
  await idle(lab, id);
  assert.deepEqual(waiting(lab, id), []);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "something new" }));
  assert.deepEqual(said(lab, id), ["begin", "something new"]);
  lab.note("a stopped message's key again", await lab.send(id, { type: "follow_up", message: "mine, later" }, "parity-2"));
});

scenario("queue/an-assistants-message", {}, async (lab) => {
  const id = await lab.session();
  const held = await midAnswer(lab, id, "begin");
  await lab.host.command("peer-1", id, { type: "follow_up", message: "from Gooko" }, undefined, { kind: "assistant", conversationId: lab.main });
  await lab.send(id, { type: "follow_up", message: "mine" });
  const theirs = queued(lab, id, "from Gooko");
  // Not the person's to change, whatever an app sends.
  lab.note("deleted", await lab.host.updateQueue(id, { action: "delete", itemId: theirs }));
  lab.note("edited", await lab.host.updateQueue(id, { action: "edit", itemId: theirs, text: "changed" }));
  lab.note("sent now", await lab.host.updateQueue(id, { action: "steer_now", itemId: theirs }));
  lab.note("reordered", await lab.host.updateQueue(id, { action: "reorder", itemIds: [queued(lab, id, "mine"), theirs] }));
  lab.note("cleared", await lab.host.updateQueue(id, { action: "clear_all" }));
  assert.equal(waiting(lab, id).length, 1);
  const before = lab.seen(id, "agent_settled");
  held.open();
  await settled(lab, id, before);
});

scenario("queue/sent-at-once-to-a-cold-conversation", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  const first = gate();
  lab.plan(id, [{ text: ["First", "."], hold: first.opened }]);
  const acks = Promise.all(["one", "two", "three"].map((message) => lab.send(id, { type: "prompt", message })));
  lab.note(
    "acks",
    (await acks).map((ack) => [status(ack), ack.t === "ack" ? ack.disposition : undefined]),
  );
  assert.deepEqual(waiting(lab, id), ["follow_up: two", "follow_up: three"]);
  const before = lab.seen(id, "agent_settled");
  first.open();
  await settled(lab, id, before);
  assert.deepEqual(said(lab, id), ["one", "two", "three"]);
});

scenario("queue/in-gookos-own-conversation", {}, async (lab) => {
  const held = await midAnswer(lab, lab.main, "begin");
  await lab.send(lab.main, { type: "follow_up", message: "and this" });
  await lab.send(lab.main, { type: "steer", message: "quickly" });
  const before = lab.seen(lab.main, "agent_settled");
  held.open();
  await settled(lab, lab.main, before);
  assert.ok(lastSaid(lab, lab.main).includes("and this"));
});

scenario("queue/waiting-for-a-free-slot", { host: { maxRunningSessions: 1 } }, async (lab) => {
  const first = await lab.session("First session");
  const second = await lab.session("Second session");
  const held = await midAnswer(lab, first, "begin");
  // As a device sends it: answered at once, it waits for its turn on the server.
  const send = (key: string, message: string) => lab.host.command(key, second, { type: "prompt", message }, lab.client, { kind: "owner" }, true);
  lab.note("ack while every slot is taken", await send("slot-1", "my turn?"));
  lab.note("another behind it", await send("slot-2", "and me"));
  assert.equal(lab.requests(second).length, 0);
  assert.equal(lab.host.isRunning(second), false);
  const before = lab.seen(second, "agent_settled");
  held.open();
  await settled(lab, second, before);
  await idle(lab, first);
  assert.deepEqual(said(lab, second), ["my turn?", "and me"]);
  // Stopped while it waits, it never runs.
  const again = await midAnswer(lab, first, "busy again");
  await send("slot-3", "forget me");
  lab.note("stopped while it waited", await lab.send(second, { type: "abort" }));
  await lab.until(() => lab.seen(second, "gooko_interrupted") > 0, "the message to be given back");
  again.open();
  await idle(lab, first);
  await idle(lab, second);
  assert.deepEqual(said(lab, second), ["my turn?", "and me"]);
});

scenario("queue/refused", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.note("no such conversation", await lab.host.command("r-1", "session-nowhere", { type: "prompt", message: "hello" }, lab.client));
  lab.note(
    "no such conversation, in Chinese",
    await lab.host.command("r-2", "session-nowhere", { type: "prompt", message: "你好" }, { ...lab.client, language: "zh-CN" }),
  );
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "hello" }));
  lab.host.beginDrain();
  lab.note("while restarting", await lab.send(id, { type: "prompt", message: "in between" }, "r-3"));
  lab.note("the queue while restarting", await lab.host.updateQueue(id, { action: "clear_all" }).catch(String));
  lab.host.beginDrain(false);
  // Refused, it was not taken: the same key goes through once it can.
  await lab.settles(id, async () => lab.note("the same key afterwards", await lab.send(id, { type: "prompt", message: "in between" }, "r-3")));
});
