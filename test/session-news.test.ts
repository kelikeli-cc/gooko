// What an assistant hears about the sessions it hands work to: the person's own messages to them, notes the person has
// overtaken, what a session sends it, and which delegated results wait for each other.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type CommandActor, ConversationHost, type HostHooks, type SettledRun } from "../src/conversations.ts";
import { formatCommandKeyMarker } from "../src/gooko/input-format.ts";
import { type CreateSession, Gooko } from "../src/gooko.ts";
import type { FileInputSpec } from "../src/protocol.ts";
import { DelegationBatches } from "../src/sessions/delegation-batches.ts";
import { briefWithPersonWords, ownerMessages, personSaidThisTurn, personWords, refreshNotes, unseenOwnerMessages } from "../src/sessions/news.ts";
import type { NoteRow, Store } from "../src/store.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const SCOUT = `assistant_${TEST_USER}_scout`;
let cmdSeq = 0;
function fromScout(store: Store, convId: string, text: string): string {
  const key = `k-scout-${++cmdSeq}`;
  store.recordCommand(key, convId, { type: "prompt", message: text }, { origin: `assistant:${SCOUT}`, intent: "peer" });
  return formatCommandKeyMarker(key, text);
}
function fromSystem(store: Store, convId: string, text: string, intent: "pr_follow" | "job" = "pr_follow"): string {
  const key = `k-sys-${++cmdSeq}`;
  store.recordCommand(key, convId, { type: "prompt", message: text }, { origin: "system", intent });
  return formatCommandKeyMarker(key, text);
}
let n = 0;
const user = (text: string, at: number) => ({
  id: `u${++n}`,
  type: "message",
  timestamp: new Date(at).toISOString(),
  message: { role: "user", content: [{ type: "text", text }] },
});
const reply = (text: string, at = Date.now()) => ({
  id: `a${++n}`,
  type: "message",
  timestamp: new Date(at).toISOString(),
  message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" },
});

function session(store: Store, id: string, options: { followUp?: boolean; origin?: "owner" | "gooko"; owner?: string } = {}) {
  store.upsertConversation({
    id,
    kind: "session",
    cwd: "/tmp",
    title: id,
    userId: TEST_USER,
    ownerConversation: options.owner ?? TEST_MAIN,
    origin: options.origin ?? "gooko",
    followUp: options.followUp ?? false,
  });
}

test("the person's own messages to a session: untagged ones only, and only those its assistant has not seen", (t) => {
  const root = scratch("session-news-owner");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = testStore(join(root, "app.sqlite"));
  session(store, "s1", { owner: SCOUT });
  const t0 = Date.parse("2026-12-07T06:00:00Z");
  store.appendEntries("s1", [
    user(fromScout(store, "s1", "Draft a plan, then wait."), t0),
    reply("Here is the plan.", t0 + 1000),
    user("Looks good, go ahead.", t0 + 2000),
    user(fromSystem(store, "s1", "New review", "pr_follow"), t0 + 3000),
  ]);
  assert.deepEqual(
    ownerMessages(store.latestUserMessages("s1", 200)).map((m) => m.text),
    ["Looks good, go ahead."],
    "an assistant's and Gooko's own prompts are not the person's; hidden markers go",
  );
  const first = unseenOwnerMessages(store, "s1", SCOUT);
  assert.deepEqual(
    first.messages.map((m) => m.text),
    ["Looks good, go ahead."],
  );
  first.markSeen();
  assert.equal(unseenOwnerMessages(store, "s1", SCOUT).messages.length, 0, "shown once, then seen");
  assert.equal(unseenOwnerMessages(store, "s1", TEST_MAIN).messages.length, 1, "seen per assistant");
  store.appendEntries("s1", [user("One more thing", t0 + 4000), user(fromScout(store, "s1", "Also do X"), t0 + 5000)]);
  assert.equal(unseenOwnerMessages(store, "s1", SCOUT).messages.length, 0, "what came before its own message it had in front of it");
  assert.deepEqual(
    ownerMessages(store.latestUserMessages("s1", 200, 0, t0 + 2500)).map((m) => m.text),
    ["One more thing"],
    "by time: after a note was written",
  );
  store.close();
});

test("notes the person overtook in the session become a line saying so", () => {
  const at = Date.parse("2026-12-07T06:01:00Z");
  const note = (id: number, subject: string, text: string, priority: "action" | "info" = "action", details?: NoteRow["details"]): NoteRow => ({
    id,
    conversationId: SCOUT,
    subject,
    text,
    priority,
    createdAt: at,
    ...(details ? { details } : {}),
  });
  const said = [{ seq: 9, at: at + 120_000, text: "Confirmed, start coding." }];
  const notes = refreshNotes(
    [
      note(1, "s-taken", 'Session "Invite" (s-taken) stopped. Last reply:\nPlan first, waiting for confirmation.'),
      note(2, "s-running", 'Session "Other" (s-running) stopped. Last reply:\nDone.'),
      note(4, "routine", "[routine] report"),
      note(5, "s-quiet", 'Session "Quiet" (s-quiet) stopped.'),
    ],
    (subject) =>
      subject === "s-taken"
        ? { title: "Invite", running: true, ownerSince: said }
        : subject === "s-running"
          ? { title: "Other", running: true, ownerSince: [] }
          : subject === "s-quiet"
            ? { title: "Quiet", running: false, ownerSince: [] }
            : undefined,
  );
  assert.equal(notes[0]!.priority, "info");
  assert.match(notes[0]!.text, /out of date.*talked to it directly since \(1 message; the latest.*"Confirmed, start coding\."\), and it is running again now/s);
  assert.doesNotMatch(notes[0]!.text, /waiting for confirmation/);
  assert.equal(notes[1]!.priority, "action");
  assert.match(notes[1]!.text, /Done\.\n\(It has been running again since/);
  assert.deepEqual(notes.slice(2), [note(4, "routine", "[routine] report"), note(5, "s-quiet", 'Session "Quiet" (s-quiet) stopped.')]);
});

/** Gooko on a host that runs nothing: settles are fed by hand, wake-ups and commands recorded. */
function harness(root: string) {
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const host = new ConversationHost(home, store, { model: "test/mock" });
  let hooks: HostHooks | undefined;
  const setHooks = host.setHooks.bind(host);
  host.setHooks = (h: HostHooks) => {
    hooks = h;
    setHooks(h);
  };
  const running = new Set<string>();
  const wakes: string[] = [];
  const sent: { id: string; message: string; files?: string[] }[] = [];
  const sentFiles: (readonly FileInputSpec[] | undefined)[] = [];
  host.isRunning = (id: string) => running.has(id);
  host.internal = async (id: string, command: string) => {
    if (command === "/gooko-wake") wakes.push(id);
    return true;
  };
  // Sends nothing, but asks Gooko first as the host does.
  (host as { command: ConversationHost["command"] }).command = async (key, id, command, _client, actor = { kind: "owner" }) => {
    hooks!.beforeCommand?.(id, command, actor);
    const files = "fileIds" in command ? command.fileIds?.map((ref) => ref.name ?? ref.id) : undefined;
    sentFiles.push("fileIds" in command ? command.fileIds : undefined);
    sent.push({ id, message: "message" in command ? String(command.message) : "", ...(files ? { files } : {}) });
    return { t: "ack", key, status: "accepted" } as Awaited<ReturnType<ConversationHost["command"]>>;
  };
  const gooko = new Gooko(home, store, host, { scheduler: false, autoGreet: false, wakeDebounceMs: 0 });
  assert.ok(hooks);
  const settle = (id: string, run: Partial<SettledRun> & { actors: readonly CommandActor[] }) =>
    hooks!.settled!(store.conversation(id)!, { fromSeq: 0, aborted: false, ...run });
  const dialog = (id: string, method: string, payload: unknown) => hooks!.dialog!(store.conversation(id)!, method, payload, new AbortController().signal);
  return { store, host, gooko, running, wakes, sent, sentFiles, settle, dialog };
}

const GOOKO: CommandActor = { kind: "assistant", conversationId: TEST_MAIN };

test("delegated results wait only for the work handed out in the same turn", async (t) => {
  const root = scratch("session-news-batch");
  const h = harness(root);
  t.after(async () => {
    await h.gooko.stop();
    await h.gooko.dispose();
    h.store.close();
    rmSync(root, { recursive: true, force: true });
  });
  for (const id of ["a", "b", "c"]) session(h.store, id);
  // One turn hands out a and b.
  await h.dialog(TEST_MAIN, "send_to_session", { session: "a", message: "do a" });
  await h.dialog(TEST_MAIN, "send_to_session", { session: "b", message: "do b" });
  h.settle(TEST_MAIN, { actors: [{ kind: "owner" }] });
  // The next turn hands out c.
  await h.dialog(TEST_MAIN, "send_to_session", { session: "c", message: "do c" });
  h.running.add("b").add("c");

  h.store.appendEntries("a", [reply("a done")]);
  h.settle("a", { actors: [GOOKO] });
  assert.deepEqual(h.wakes, [], "a waits for b, handed out with it");
  h.running.delete("c");
  h.store.appendEntries("c", [reply("c done")]);
  h.settle("c", { actors: [GOOKO] });
  assert.deepEqual(h.wakes, [TEST_MAIN], "c is from another turn: it waits for nobody");
  h.wakes.length = 0;
  h.store.markNotesDelivered(((await h.dialog(TEST_MAIN, "notes", {})) as { ids: number[] }).ids); // the wake-up's turn

  h.store.appendEntries("a", [reply("a again")]);
  await h.dialog(TEST_MAIN, "send_to_session", { session: "a", message: "and again" });
  h.settle(TEST_MAIN, { actors: [{ kind: "owner" }] });
  await h.dialog(TEST_MAIN, "send_to_session", { session: "b", message: "steer b" });
  h.running.add("a");
  h.running.delete("b");
  h.store.appendEntries("b", [reply("b done")]);
  h.settle("b", { actors: [GOOKO] });
  assert.deepEqual(h.wakes, [TEST_MAIN], "b was handed out again in a turn of its own");
  h.wakes.length = 0;
  h.store.markNotesDelivered(((await h.dialog(TEST_MAIN, "notes", {})) as { ids: number[] }).ids); // the wake-up's turn

  // b and c in one turn, a in the next; stopping a does not wake for b while c still runs.
  await h.dialog(TEST_MAIN, "send_to_session", { session: "b", message: "b3" });
  await h.dialog(TEST_MAIN, "send_to_session", { session: "c", message: "c3" });
  h.settle(TEST_MAIN, { actors: [{ kind: "owner" }] });
  h.running.add("b").add("c");
  h.running.delete("b");
  h.store.appendEntries("b", [reply("b3 done")]);
  h.settle("b", { actors: [GOOKO] });
  h.running.delete("a");
  h.settle("a", { aborted: true, abortedBy: { kind: "owner" }, actors: [GOOKO] });
  assert.deepEqual(h.wakes, [], "a was not what b waits for");
});

test("a word steered into running work leaves it in the batch it was handed out in", async (t) => {
  const root = scratch("session-news-steer");
  const h = harness(root);
  t.after(async () => {
    await h.gooko.stop();
    await h.gooko.dispose();
    h.store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const steer = (id: string) => h.dialog(TEST_MAIN, "send_to_session", { session: id, message: `note for ${id}`, mode: "steer" });
  for (const id of ["long", "idle", "new"]) session(h.store, id);
  await h.dialog(TEST_MAIN, "send_to_session", { session: "long", message: "do long" });
  h.running.add("long");
  h.settle(TEST_MAIN, { actors: [{ kind: "owner" }] });

  // The next turn hands out new, and tells long about it.
  await steer("long");
  await h.dialog(TEST_MAIN, "send_to_session", { session: "new", message: "do new" });
  h.settle(TEST_MAIN, { actors: [{ kind: "owner" }] });
  h.store.appendEntries("new", [reply("new done")]);
  h.settle("new", { actors: [GOOKO] });
  assert.deepEqual(h.wakes, [TEST_MAIN], "new does not wait for long");
  h.wakes.length = 0;
  h.store.markNotesDelivered(((await h.dialog(TEST_MAIN, "notes", {})) as { ids: number[] }).ids); // the wake-up's turn

  // Steering one that does not run starts a turn of it: work of this batch.
  h.store.appendEntries("new", [reply("new again")]);
  await steer("idle");
  await h.dialog(TEST_MAIN, "send_to_session", { session: "new", message: "do more" });
  h.running.add("idle");
  h.settle("new", { actors: [GOOKO] });
  assert.deepEqual(h.wakes, [], "new waits for idle");
});

test("delegated work that waits for a background command reports once that command's turn is done", async (t) => {
  const root = scratch("session-news-job");
  const h = harness(root);
  h.host.launchEnv = () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" });
  t.after(async () => {
    await h.gooko.stop();
    await h.gooko.dispose();
    h.store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const SYSTEM: CommandActor = { kind: "system" };
  const start = async (id: string, command: string, notify?: string) =>
    ((await h.dialog(id, "start_job", { command, description: `Run ${id}`, ...(notify ? { notify } : {}) })) as { id: string }).id;
  const notes = () => h.store.pendingNotes(TEST_MAIN).map((note) => [note.priority, note.text] as const);
  for (const id of ["a", "b"]) {
    session(h.store, id);
    await h.dialog(TEST_MAIN, "send_to_session", { session: id, message: `do ${id}` });
  }
  h.settle(TEST_MAIN, { actors: [{ kind: "owner" }] });

  // a ends its turn while its tests run; b, handed out with it, waits for a.
  const tests = await start("a", "sleep 0.2");
  h.store.appendEntries("a", [reply("waiting for the tests")]);
  h.settle("a", { actors: [GOOKO] });
  assert.equal(h.store.conversation("a")?.followUp, true);
  assert.equal(notes().length, 1);
  assert.equal(notes()[0]![0], "info");
  assert.match(notes()[0]![1], /is not done: it waits for a background command[\s\S]*waiting for the tests/);
  h.store.appendEntries("b", [reply("b done")]);
  h.settle("b", { actors: [GOOKO] });
  assert.deepEqual(h.wakes, []);

  // The command ends and a's next turn, started by Gooko, has the result.
  for (let state = "running"; state === "running"; await new Promise((resolve) => setTimeout(resolve, 50)))
    state = ((await h.dialog("a", "job_status", { id: tests })) as { state: string }).state;
  h.store.appendEntries("a", [reply("a done")]);
  h.settle("a", { actors: [SYSTEM] });
  assert.equal(h.store.conversation("a")?.followUp, false);
  assert.deepEqual(h.wakes, [TEST_MAIN]);
  assert.equal(notes().filter(([priority, text]) => priority === "action" && text.includes("a done")).length, 1);

  // A server it keeps running is not waited for; one its person stops is reported, as no turn comes.
  h.wakes.length = 0;
  h.store.markNotesDelivered(((await h.dialog(TEST_MAIN, "notes", {})) as { ids: number[] }).ids);
  await h.dialog(TEST_MAIN, "send_to_session", { session: "b", message: "serve" });
  const server = await start("b", "sleep 30", "on_failure");
  h.settle("b", { actors: [GOOKO] });
  assert.deepEqual(h.wakes, [TEST_MAIN]);
  h.wakes.length = 0;
  h.store.markNotesDelivered(((await h.dialog(TEST_MAIN, "notes", {})) as { ids: number[] }).ids);
  await h.dialog(TEST_MAIN, "send_to_session", { session: "a", message: "again" });
  const long = await start("a", "sleep 30");
  h.settle("a", { actors: [GOOKO] });
  assert.deepEqual(h.wakes, []);
  const client = { userId: TEST_USER } as Parameters<Gooko["handle"]>[3];
  await h.gooko.handle("jobs.stop", { conversationId: "b", id: server }, "k-stop-b", client);
  assert.deepEqual(h.wakes, []);
  await h.gooko.handle("jobs.stop", { conversationId: "a", id: long }, "k-stop-a", client);
  assert.deepEqual(h.wakes, [TEST_MAIN]);
  assert.equal(h.store.conversation("a")?.followUp, false);
  assert.match(notes().at(-1)![1], /stands still: your person stopped the background command it waited for \("Run a"\)/);
});

test("a session's settled turn writes the to-do line it ended on as its task's mark, saying whose turn it was", async (t) => {
  const root = scratch("session-news-todo");
  const h = harness(root);
  t.after(async () => {
    await h.gooko.stop();
    await h.gooko.dispose();
    h.store.close();
    rmSync(root, { recursive: true, force: true });
  });
  session(h.store, "fix");
  h.store.appendEntries("fix", [reply("修好了，PR 开了。\n<!--gooko:todo 合并 PR-->")]);
  h.settle("fix", { actors: [GOOKO] });
  let now = h.gooko.tasks.tasks.get("fix")!;
  assert.deepEqual([now.status.reason, now.status.line, now.markedBy], ["todo", "合并 PR", "session"]);
  // Its person talks to it directly; the reply ends on another line.
  h.gooko.tasks.tasks.turnStarted("fix");
  h.store.appendEntries("fix", [user("再改一下", Date.now()), reply("改了。\n<!--gooko:todo 看看截图-->")]);
  h.settle("fix", { actors: [{ kind: "owner" }] });
  now = h.gooko.tasks.tasks.get("fix")!;
  assert.deepEqual([now.status.line, now.markedBy], ["看看截图", "session_person"]);
  // A turn stopped before it said anything does not bring back the line of the one before.
  h.gooko.tasks.tasks.turnStarted("fix");
  const fromSeq = h.store.entries("fix", 1).at(-1)!.seq;
  h.settle("fix", { fromSeq, aborted: true, abortedBy: { kind: "owner" }, actors: [{ kind: "owner" }] });
  assert.deepEqual([h.gooko.tasks.tasks.get("fix")?.status.attention, h.gooko.tasks.tasks.get("fix")?.needsKind], ["quiet", null]);
});

test("a result waits for its batch at most the longest wait, and not once the assistant was woken", async () => {
  const batches = new DelegationBatches(30);
  batches.delegated("a", "g");
  batches.delegated("b", "g");
  batches.turnEnded("g");
  batches.delegated("c", "g");
  assert.deepEqual(batches.siblings("a"), ["b"]);
  assert.deepEqual(batches.siblings("c"), []);
  batches.forget("b");
  assert.deepEqual(batches.siblings("a"), []);
  const woken: string[] = [];
  batches.wait("g", () => woken.push("g"));
  batches.wait("g", () => woken.push("again"));
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(woken, ["g"], "once, however many results wait");
  batches.wait("g", () => woken.push("late"));
  batches.woken("g");
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(woken, ["g"]);
});

test("a wake-up the person overtook starts no turn; the notes wait, brought up to date", async (t) => {
  const root = scratch("session-news-wake");
  const h = harness(root);
  t.after(async () => {
    await h.gooko.stop();
    await h.gooko.dispose();
    h.store.close();
    rmSync(root, { recursive: true, force: true });
  });
  session(h.store, "s1", { followUp: true });
  h.store.appendEntries("s1", [user(fromScout(h.store, "s1", "plan first"), Date.now() - 60_000), reply("Plan: …, waiting for confirmation.")]);
  h.store.addNote(TEST_MAIN, 'Session "s1" (s1) stopped. Last reply:\nPlan: …, waiting for confirmation.', "s1", "action");
  h.store.appendEntries("s1", [user("Confirmed, go.", Date.now() + 1000)]);
  h.running.add("s1");
  assert.deepEqual(await h.dialog(TEST_MAIN, "wake_claim", { idle: true }), { messages: [] });
  assert.equal(h.store.pendingNotes(TEST_MAIN).length, 1, "left for the next message");
  const idle = (await h.dialog(TEST_MAIN, "notes", {})) as { text: string; ids: number[] };
  assert.equal(idle.ids.length, 1);
  assert.match(idle.text, /out of date\. Your person has talked to it directly since \(1 message.*"Confirmed, go\."\), and it is running again now/s);
  assert.doesNotMatch(idle.text, /\[action needed\]/);
});

test("send_to_session holds a message once when the person has talked to the session since; session_digest shows it", async (t) => {
  const root = scratch("session-news-send");
  const h = harness(root);
  t.after(async () => {
    await h.gooko.stop();
    await h.gooko.dispose();
    h.store.close();
    rmSync(root, { recursive: true, force: true });
  });
  session(h.store, "s1");
  const t0 = Date.now() - 60_000;
  h.store.recordCommand("k-plan", "s1", { type: "prompt", message: "plan" }, { origin: `assistant:${TEST_MAIN}`, intent: "peer" });
  h.store.appendEntries("s1", [user(formatCommandKeyMarker("k-plan", "plan"), t0)]);
  h.store.appendEntries("s1", [user("Use a dialog, not a page.", t0 + 1000)]);
  const held = (await h.dialog(TEST_MAIN, "send_to_session", { session: "s1", message: "stop, wait for confirmation", mode: "steer" })) as {
    sent: boolean;
    your_person_said: { said: { text: string }[] };
  };
  assert.equal(held.sent, false);
  assert.deepEqual(
    held.your_person_said.said.map((m) => m.text),
    ["Use a dialog, not a page."],
  );
  assert.equal(h.sent.length, 0);
  assert.deepEqual(
    await h.dialog(TEST_MAIN, "send_to_session", { session: "s1", message: "go on" }),
    { sent: true, disposition: "queued" },
    "sent again, it goes through",
  );
  h.store.appendEntries("s1", [user("And make it green.", Date.now())]);
  const digest = (await h.dialog(TEST_MAIN, "session_digest", { session: "s1" })) as { your_person_said_since_you?: { said: { text: string }[] } };
  assert.deepEqual(
    digest.your_person_said_since_you?.said.map((m) => m.text),
    ["And make it green."],
  );
  assert.equal("your_person_said_since_you" in ((await h.dialog(TEST_MAIN, "session_digest", { session: "s1" })) as object), false);
  assert.deepEqual(await h.dialog(TEST_MAIN, "send_to_session", { session: "s1", message: "ok" }), { sent: true, disposition: "queued" });
});

test("an @ in a session's reply tells nobody; what the session sends an assistant reaches it, whoever opened the session", async (t) => {
  const root = scratch("session-news-request");
  const h = harness(root);
  t.after(async () => {
    await h.gooko.stop();
    await h.gooko.dispose();
    h.store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const { assistant: biscuit } = (await h.dialog(TEST_MAIN, "save_assistant", { name: "Biscuit", description: "Ops" })) as {
    assistant: { id: string; conversationId: string };
  };
  session(h.store, "s1");
  session(h.store, "mine", { origin: "owner" });
  for (const id of ["s1", "mine"]) {
    h.store.appendEntries(id, [reply("That was @Gooko's change. @Biscuit please open a ticket.")]);
    h.settle(id, { actors: [{ kind: "owner" }] });
  }
  assert.deepEqual(h.wakes, []);
  assert.equal(h.store.pendingNotes(TEST_MAIN).length + h.store.pendingNotes(biscuit.conversationId).length, 0);

  const sent = (await h.dialog("mine", "notify_assistant", { assistant: "@biscuit", message: "Open a ticket for the export bug." })) as { sent: boolean };
  assert.equal(sent.sent, true);
  assert.deepEqual(h.wakes, [biscuit.conversationId]);
  await assert.rejects(async () => h.dialog("mine", "notify_assistant", { assistant: "Nobody", message: "Hi" }), /No such assistant/);
});

test("what a session sends its assistant waits for no batch, and nothing after it takes its place", async (t) => {
  const root = scratch("session-news-request-batch");
  const h = harness(root);
  t.after(async () => {
    await h.gooko.stop();
    await h.gooko.dispose();
    h.store.close();
    rmSync(root, { recursive: true, force: true });
  });
  for (const id of ["a", "b"]) {
    session(h.store, id);
    await h.dialog(TEST_MAIN, "send_to_session", { session: id, message: `do ${id}` });
  }
  h.settle(TEST_MAIN, { actors: [{ kind: "owner" }] });
  h.running.add("b");
  h.store.appendEntries("a", [reply("a done")]);
  h.settle("a", { actors: [GOOKO] });
  assert.deepEqual(h.wakes, [], "the result of a waits for b");
  await h.dialog("a", "notify_assistant", { assistant: "main", message: "Fix the German text." });
  assert.deepEqual(h.wakes, [TEST_MAIN], "what a asks for does not");
  await h.dialog("a", "notify_assistant", { assistant: "main", message: "Tell the team." });
  h.store.appendEntries("a", [user("Thanks, that is all.", Date.now() + 1000)]);

  const handed = (await h.dialog(TEST_MAIN, "notes", {})) as { text: string; cards?: { conversationId: string; reply: string }[] };
  assert.match(handed.text, /Fix the German text\.[\s\S]*Tell the team\./);
  assert.deepEqual(
    handed.cards?.map((card) => [card.conversationId, card.reply]),
    [
      ["a", "Fix the German text."],
      ["a", "Tell the team."],
    ],
    "their person reads each where the assistant was told",
  );
});

test("work handed out without asking to hear back reports nothing; the first message to the person's own session is not held", async (t) => {
  const root = scratch("session-news-at-own");
  const h = harness(root);
  t.after(async () => {
    await h.gooko.stop();
    await h.gooko.dispose();
    h.store.close();
    rmSync(root, { recursive: true, force: true });
  });
  session(h.store, "s1");
  h.store.appendEntries("s1", [reply("@Gooko done, nothing else needed.")]);
  h.settle("s1", { actors: [GOOKO] }); // handed out with follow_up_on_complete off: no_delegation
  assert.deepEqual(h.wakes, []);
  assert.equal(h.store.pendingNotes(TEST_MAIN).length, 0, "nothing to report: Gooko did not ask to hear back");

  session(h.store, "mine", { origin: "owner" });
  h.store.appendEntries("mine", [user("Build the settings page.", Date.now() - 1000)]);
  assert.deepEqual(await h.dialog(TEST_MAIN, "send_to_session", { session: "mine", message: "also add a toggle" }), {
    sent: true,
    disposition: "queued",
  });
});

test("work handed out during the person's turn carries their own words; work begun any other way does not", (t) => {
  const root = scratch("session-news-words");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = testStore(join(root, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/tmp", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const working = (at: number) => ({
    id: `w${++n}`,
    type: "message",
    timestamp: new Date(at).toISOString(),
    message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "get_project", arguments: {} }], stopReason: "toolUse" },
  });
  const t0 = Date.now() - 60_000;
  const asked = "设置页的保存按钮点了没反应，\n只在 Safari 上。先别动样式。";

  assert.equal(personSaidThisTurn(store, TEST_MAIN), undefined, "nothing said yet");
  store.appendEntries(TEST_MAIN, [user(asked, t0), working(t0 + 1000)]);
  assert.equal(personSaidThisTurn(store, TEST_MAIN), asked, "the turn they began is still running");
  assert.equal(
    briefWithPersonWords("Fix the save button on the settings page in Safari. Do not touch styles.", personSaidThisTurn(store, TEST_MAIN)),
    [
      "Fix the save button on the settings page in Safari. Do not touch styles.",
      "",
      "---",
      "Your person's own words that led to this, word for word. The brief above is your task; this is for their wording and the details a retelling loses, not for taking on parts of it the brief did not give you.",
      "",
      "> 设置页的保存按钮点了没反应，",
      "> 只在 Safari 上。先别动样式。",
    ].join("\n"),
  );
  assert.equal(briefWithPersonWords(`Do this: ${asked}`, asked), `Do this: ${asked}`, "already quoted in the brief");

  // The assistant answered: that turn is over, and what wakes it next (a note) is not the person asking.
  store.appendEntries(TEST_MAIN, [
    reply("On it.", t0 + 2000),
    { id: `n${++n}`, type: "custom_message", customType: "gooko-notes", display: true, content: "[Gooko notes]" } as { id: string },
  ]);
  assert.equal(personSaidThisTurn(store, TEST_MAIN), undefined);
  // Another assistant's message is not the person's, and attachments alone are not words.
  store.appendEntries(TEST_MAIN, [user(fromScout(store, TEST_MAIN, "Please open a session for the crash."), t0 + 3000)]);
  assert.equal(personSaidThisTurn(store, TEST_MAIN), undefined);
  store.appendEntries(TEST_MAIN, [reply("Done.", t0 + 4000), user("See the attached images.", t0 + 5000)]);
  assert.equal(personSaidThisTurn(store, TEST_MAIN), undefined);
  // Their turn broke off with no reply; notes that woke the assistant after it begin a turn that is not theirs.
  store.appendEntries(TEST_MAIN, [reply("Done.", t0 + 6000), user("Check the build.", t0 + 7000)]);
  assert.equal(personSaidThisTurn(store, TEST_MAIN), "Check the build.");
  // Notes that came along with their message are part of the turn it began.
  store.appendEntries(TEST_MAIN, [
    { id: `n${++n}`, type: "custom_message", customType: "gooko-notes", display: true, content: "[Gooko notes]", details: { mode: "idle" } } as {
      id: string;
    },
  ]);
  assert.equal(personSaidThisTurn(store, TEST_MAIN), "Check the build.");
  store.appendEntries(TEST_MAIN, [
    { id: `n${++n}`, type: "custom_message", customType: "gooko-notes", display: true, content: "[Gooko notes]" } as { id: string },
  ]);
  assert.equal(personSaidThisTurn(store, TEST_MAIN), undefined);
  assert.equal(briefWithPersonWords("Brief.", undefined), "Brief.");
});

test("work handed out can carry the person's last messages and the files they uploaded here, nothing of anyone else's", async (t) => {
  const root = scratch("session-news-files");
  const h = harness(root);
  t.after(async () => {
    await h.gooko.stop();
    await h.gooko.dispose();
    h.store.close();
    rmSync(root, { recursive: true, force: true });
  });
  session(h.store, "s1");
  const makeFile = (idChar: string, name: string, mediaType = "image/png", frames?: number[]) => {
    const id = idChar.repeat(64);
    h.store.files.upsertFile({ id, sniffedType: mediaType, size: 10, ...(frames ? { frames } : {}) });
    return { id, name, mediaType, size: 10, ...(frames ? { frames } : {}) };
  };
  const shot = makeFile("1", "shot.png");
  const clipped = makeFile("2", "clip.mp4", "video/mp4", [100]);
  const pasted = makeFile("3", "pasted.png");
  const t0 = Date.now() - 60_000;
  h.store.recordCommand("k-shot", TEST_MAIN, { type: "prompt", message: "The crash looks like this." }, { origin: "owner", intent: "chat", files: [shot] });
  h.store.recordCommand("k-clip", TEST_MAIN, { type: "prompt", message: "" }, { origin: "owner", intent: "chat", files: [clipped] });
  h.store.appendEntries(TEST_MAIN, [
    user(formatCommandKeyMarker("k-shot", "The crash looks like this.\n\nAttached images saved on host:\n- shot.png: /tmp/shot.png"), t0),
    reply("Looking.", t0 + 1000),
    user("And it only happens on iPhone.", t0 + 2000),
    reply("Noted.", t0 + 3000),
    user(formatCommandKeyMarker("k-clip", "See the attached video.\n\nAttached files saved on host:\n- clip.mp4: /tmp/clip.mp4"), t0 + 4000),
    user(fromScout(h.store, TEST_MAIN, "Scout's words are not theirs."), t0 + 5000),
  ]);

  // Another assistant's message began this turn: what the person said before it is not about this work.
  await h.dialog(TEST_MAIN, "send_to_session", { session: "s1", message: "Fix the crash." });
  assert.equal(h.sent.at(-1)?.files, undefined);
  assert.doesNotMatch(h.sent.at(-1)!.message, /own words/);

  await h.dialog(TEST_MAIN, "send_to_session", { session: "s1", message: "Fix the crash.", include_recent_messages: 99 });
  const handed = h.sent.at(-1)!;
  // Two messages, told apart from a paragraph break inside one.
  assert.match(handed.message, /> The crash looks like this\.\n> \n> ---\n> \n> And it only happens on iPhone\./);
  assert.doesNotMatch(handed.message, /Scout's words|See the attached/);
  // Only files authoritatively bound in file_refs for this conversation go along.
  assert.deepEqual(handed.files, ["clip.mp4", "shot.png"]);
  assert.deepEqual(personWords(h.store, TEST_MAIN, 8).files.find((ref) => ref.name === "clip.mp4")?.frames, [100]);

  // Their message this turn goes with a new session by default, even when it is only a picture.
  h.store.recordCommand("k-pasted", TEST_MAIN, { type: "prompt", message: "" }, { origin: "owner", intent: "chat", files: [pasted] });
  h.store.appendEntries(TEST_MAIN, [
    reply("Done.", t0 + 6000),
    user(formatCommandKeyMarker("k-pasted", "See the attached images.\n\nAttached images saved on host:\n- pasted.png: /tmp/pasted.png"), t0 + 7000),
  ]);
  // ... and with a message to work already under way.
  await h.dialog(TEST_MAIN, "send_to_session", { session: "s1", message: "Another picture of it." });
  assert.deepEqual(h.sent.at(-1)?.files, ["pasted.png"]);
  await h.dialog(TEST_MAIN, "send_to_session", { session: "s1", message: "Carry on.", include_recent_messages: 0 });
  assert.equal(h.sent.at(-1)?.files, undefined);
  const created: CreateSession[] = [];
  h.gooko.createSession = (request: CreateSession) => {
    created.push(request);
    return "s1";
  };
  await h.dialog(TEST_MAIN, "create_session", { title: "Crash", message: "Fix the crash in the picture." });
  assert.equal(created[0]?.message, "Fix the crash in the picture.");
  assert.deepEqual(created[0]?.files, [pasted]);
  await h.dialog(TEST_MAIN, "create_session", { title: "Crash", message: "Fix it.", include_recent_messages: 0 });
  assert.equal(created[1]?.files, undefined);
  assert.deepEqual(personWords(h.store, TEST_MAIN, 0), { files: [] });
});

test("the person's newest words always go along, cut to fit; older ones only whole, and none missing between", () => {
  const root = scratch("session-news-long");
  const store = testStore(join(root, "app.sqlite"));
  try {
    const t0 = Date.now() - 60_000;
    const log = `Here is the log:\n${"x".repeat(7000)}`;
    store.appendEntries(TEST_MAIN, [user("First.", t0), user("y".repeat(11_000), t0 + 1000), user("Third.", t0 + 2000), user(log, t0 + 3000)]);
    const turn = personWords(store, TEST_MAIN, undefined).said!;
    assert.ok(turn.startsWith("Here is the log:") && turn.length <= 6000, `${turn.length}`);
    // 11000 more does not fit after the newest two: it stops there, and "First." is not shown past the gap.
    assert.deepEqual(
      personWords(store, TEST_MAIN, 4)
        .said?.split("\n\n---\n\n")
        .map((said) => said.slice(0, 16)),
      ["Third.", "Here is the log:"],
    );
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("delegated assistant skips duplicate completion card when it already replied via send_to_assistant (#74)", async (t) => {
  const root = scratch("session-news-peer-dedupe");
  const h = harness(root);
  t.after(async () => {
    await h.gooko.stop();
    await h.gooko.dispose();
    h.store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const { assistant: biscuit } = (await h.dialog(TEST_MAIN, "save_assistant", { name: "Biscuit", description: "Ops" })) as {
    assistant: { id: string; conversationId: string };
  };
  const { assistant: nova } = (await h.dialog(TEST_MAIN, "save_assistant", { name: "Nova", description: "QA" })) as {
    assistant: { id: string; conversationId: string };
  };

  // 1. Gooko delegates to Biscuit and a sibling session in the same turn; Biscuit replies directly to Gooko via send_to_assistant.
  session(h.store, "sib");
  await h.dialog(TEST_MAIN, "send_to_assistant", { assistant: biscuit.id, message: "Clean up memory", follow_up_on_complete: true });
  await h.dialog(TEST_MAIN, "send_to_session", { session: "sib", message: "Run checks", follow_up_on_complete: true });
  h.settle(TEST_MAIN, { actors: [{ kind: "owner" }] });
  h.running.add(biscuit.conversationId);

  // Sibling finishes first and waits on Biscuit in the batch.
  h.store.appendEntries("sib", [reply("Checks green.")]);
  h.settle("sib", { actors: [GOOKO] });
  assert.deepEqual(h.wakes, [], "sibling waits on Biscuit");

  // Biscuit sends its result directly back to main, then settles cleanly -> no duplicate Biscuit receipt, followUp disarmed, sibling unblocked.
  await h.dialog(biscuit.conversationId, "send_to_assistant", { assistant: "main", message: "Done and committed (abc1234)." });
  h.running.delete(biscuit.conversationId);
  h.store.appendEntries(biscuit.conversationId, [reply("Done and committed (abc1234), also replied to @Gooko.")]);
  h.settle(biscuit.conversationId, { actors: [GOOKO] });
  assert.equal(h.store.conversation(biscuit.conversationId)?.followUp, false, "followUp disarmed on clean settle");
  assert.deepEqual(
    h.store.pendingNotes(TEST_MAIN).map((n) => n.subject),
    ["sib"],
    "no duplicate completion note for Biscuit; sibling note stays",
  );
  assert.deepEqual(h.wakes, [TEST_MAIN], "sibling unblocked once Biscuit finished");
  h.store.markNotesDelivered(h.store.pendingNotes(TEST_MAIN).map((n) => n.id));
  h.wakes.length = 0;

  // 2. Biscuit only messages a third assistant (Nova), NOT Gooko -> completion receipt to Gooko still arrives.
  await h.dialog(TEST_MAIN, "send_to_assistant", { assistant: biscuit.id, message: "Coordinate with Nova", follow_up_on_complete: true });
  await h.dialog(biscuit.conversationId, "send_to_assistant", { assistant: nova.id, message: "FYI" });
  h.store.appendEntries(biscuit.conversationId, [reply("Coordinated with Nova.")]);
  h.settle(biscuit.conversationId, { actors: [GOOKO] });
  assert.deepEqual(
    h.store.pendingNotes(TEST_MAIN).map((n) => n.subject),
    [biscuit.conversationId],
  );
  assert.deepEqual(h.wakes, [TEST_MAIN]);
  h.store.markNotesDelivered(h.store.pendingNotes(TEST_MAIN).map((n) => n.id));
  h.wakes.length = 0;

  // 3. Biscuit replies to Gooko mid-turn, then crashes (exited=true) -> urgent error wake still arrives.
  await h.dialog(TEST_MAIN, "send_to_assistant", { assistant: biscuit.id, message: "Run deploy", follow_up_on_complete: true });
  await h.dialog(biscuit.conversationId, "send_to_assistant", { assistant: "main", message: "Starting deploy..." });
  h.settle(biscuit.conversationId, { actors: [GOOKO], exited: true });
  assert.deepEqual(
    h.store.pendingNotes(TEST_MAIN).map((n) => n.subject),
    [biscuit.conversationId],
    "crash after reply must still notify delegator",
  );
  assert.deepEqual(h.wakes, [TEST_MAIN]);
  h.store.markNotesDelivered(h.store.pendingNotes(TEST_MAIN).map((n) => n.id));
  h.wakes.length = 0;

  // 4. Biscuit replies to Gooko mid-turn, then Gooko sends a NEW follow-up delegation before Biscuit settles -> receipt NOT suppressed.
  await h.dialog(TEST_MAIN, "send_to_assistant", { assistant: biscuit.id, message: "Task 1", follow_up_on_complete: true });
  await h.dialog(biscuit.conversationId, "send_to_assistant", { assistant: "main", message: "Task 1 done." });
  await h.dialog(TEST_MAIN, "send_to_assistant", { assistant: biscuit.id, message: "Task 2", follow_up_on_complete: true });
  h.store.appendEntries(biscuit.conversationId, [reply("Task 2 done.")]);
  h.settle(biscuit.conversationId, { actors: [GOOKO] });
  assert.deepEqual(
    h.store.pendingNotes(TEST_MAIN).map((n) => n.subject),
    [biscuit.conversationId],
    "fresh delegation clears earlier reply dedupe",
  );
  assert.deepEqual(h.wakes, [TEST_MAIN]);

  // 5. client_context advertises delegatedFollowUp only while a peer delegation with follow_up_on_complete is active.
  assert.equal(((await h.dialog(biscuit.conversationId, "client_context", {})) as { delegatedFollowUp?: string }).delegatedFollowUp, undefined);
  await h.dialog(TEST_MAIN, "send_to_assistant", { assistant: biscuit.id, message: "Handoff only", follow_up_on_complete: false });
  assert.equal(((await h.dialog(biscuit.conversationId, "client_context", {})) as { delegatedFollowUp?: string }).delegatedFollowUp, undefined);
  await h.dialog(TEST_MAIN, "send_to_assistant", { assistant: biscuit.id, message: "Check and return", follow_up_on_complete: true });
  assert.equal(((await h.dialog(biscuit.conversationId, "client_context", {})) as { delegatedFollowUp?: string }).delegatedFollowUp, "Gooko");
  // Coding sessions do not get delegatedFollowUp (they report with their final reply).
  h.store.setFollowUp("sib", true);
  assert.equal(((await h.dialog("sib", "client_context", {})) as { delegatedFollowUp?: string }).delegatedFollowUp, undefined);

  // 6. Background wake custom_messages (gooko-job, gooko-pr-follow) terminate the prior owner turn for personSaidThisTurn.
  h.store.appendEntries("sib", [
    user("Please run build", Date.now()),
    { id: "bg-job-1", type: "custom_message", customType: "gooko-job", content: "Background command finished", display: true } as { id: string },
  ]);
  assert.equal(personSaidThisTurn(h.store, "sib"), undefined, "gooko-job custom_message ends prior owner turn");
  h.store.appendEntries("sib", [
    user("Fix the PR", Date.now() + 1000),
    { id: "bg-pr-1", type: "custom_message", customType: "gooko-pr-follow", content: "CI failed", display: true } as { id: string },
  ]);
  assert.equal(personSaidThisTurn(h.store, "sib"), undefined, "gooko-pr-follow custom_message ends prior owner turn");
});
