// A turn whose agent or server died goes on by itself (src/conversation-resume.ts), against a scripted agent
// (test/fixtures/fake-agent.mjs): when it does, when it must not, and what whoever waits for the turn hears of it.
import assert from "node:assert/strict";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_RESUMES } from "../src/conversation-resume.ts";
import { ConversationHost, type SettledRun } from "../src/conversations.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import type { QueuedMessage } from "../src/protocol.ts";
import { scratch, TEST_USER, testStore } from "./helpers.ts";

const FAKE_AGENT = fileURLToPath(new URL("./fixtures/fake-agent.mjs", import.meta.url));

/** The person's own device: what it sends is theirs to get back. */
const PHONE = {
  ...{ deviceId: "d1", userId: TEST_USER, role: "owner" as const, deviceName: "Phone", isLocal: true, platform: "ios" as const },
  ...{ remoteAddress: "", connectedAt: 0, lastActiveAt: 0 },
};

/** `goOn`: what an agent does with a turn it takes up. */
function lab(
  t: TestContext,
  goOn: "answer" | "hold" | "crash" | "nothing left" | "late start" = "answer",
  kind: "assistant" | "session" | "run" = "session",
  maxProcesses = 8,
) {
  const dir = scratch("resume");
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  const settled: SettledRun[] = [];
  const running: boolean[] = [];
  const queues: (readonly QueuedMessage[])[] = [];
  const hosts: ConversationHost[] = [];
  const server = () => {
    const host = new ConversationHost(home, store, {
      model: "test/mock",
      stopTimeoutMs: 300,
      maxProcesses,
      prepare: async (_argv, env) => ({
        argv: [process.execPath, FAKE_AGENT],
        env: { ...env, FAKE_AGENT_GO_ON: goOn, FAKE_AGENT_QUEUE_FILE: join(dir, "queue.json") },
      }),
    });
    host.setHooks({ settled: (_row, run) => settled.push(run), runningChanged: (id) => running.push(host.isRunning(id)) });
    host.watchConversation("c1", (frame) => {
      if (frame.t === "live" && frame.event.type === "gooko_dock") queues.push(frame.event.dock.queue);
    });
    hosts.push(host);
    return host;
  };
  const host = server();
  host.create("c1", kind, dir, "", TEST_USER);
  t.after(async () => {
    for (const each of hosts) await each.drainAll(1000);
    store.close();
  });
  let sent = 0;
  return {
    store,
    settled,
    running,
    /** What waits, each time the apps heard of it. */
    queues,
    host,
    /** The next server, on the same data. */
    server,
    send: (to: ConversationHost, message: string, type: "prompt" | "follow_up" | "steer" = "prompt") =>
      to.command(`k${++sent}`, "c1", { type, message }, PHONE),
    /** Sends a message whose turn does not end by itself, until it is stored. */
    async begins(message = "hold") {
      assert.equal((await host.command(`k${++sent}`, "c1", { type: "prompt", message })).t, "ack");
      await until(() => said().includes(message), "the message to be stored");
    },
    said,
    open: () => store.openTurns.all().map(({ conversationId }) => conversationId),
  };

  function said(): string[] {
    return store.entries("c1", 200).flatMap(({ entry }) => {
      const { message } = entry as { message?: { content: { text: string }[] } };
      return message ? [message.content[0]!.text] : [];
    });
  }
}

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("a turn whose agent dies goes on in the same run, and is reported once, as done", async (t) => {
  const { host, store, settled, running, begins, said, open } = lab(t);
  await begins();
  const from = store.openTurns.all()[0]!.fromSeq;
  host.kill("c1");
  await until(() => settled.length > 0, "the turn to end");
  assert.deepEqual(said(), ["hold", "go on 1: answer", "echo go on 1: answer"]);
  assert.equal(settled.length, 1);
  assert.ok(!settled[0]!.exited);
  assert.equal(settled[0]!.fromSeq, from, "its beginning is where it was");
  assert.equal(settled[0]!.actors.length, 1, "whoever began it is still known");
  assert.ok(!running.slice(0, -1).includes(false), "nobody took it for over meanwhile");
  assert.deepEqual(open(), []);
});

test("a turn goes on though the last its dead agent wrote, that it begins, is read after its exit", async (t) => {
  const { host, settled, begins, said } = lab(t, "late start");
  await begins();
  host.kill("c1");
  await until(() => settled.length > 0, "the turn to end");
  assert.deepEqual(said(), ["hold", "go on 2: late start", "echo go on 2: late start"]);
  assert.equal(host.isRunning("c1"), false);
});

test("a turn that keeps losing its agent is given up after a few, reported and unread, and the next message works", async (t) => {
  const { host, store, settled, begins, said, send, open } = lab(t, "crash");
  await begins();
  host.markRead("c1");
  host.kill("c1");
  await until(() => settled.length > 0, "the turn to be given up");
  assert.deepEqual(said(), ["hold", ...Array.from({ length: MAX_RESUMES }, (_, i) => `go on ${i + 1}: crash`)]);
  assert.equal(settled[0]!.exited, true);
  assert.equal(store.conversation("c1")!.unread, true);
  assert.equal(host.isRunning("c1"), false);
  assert.deepEqual(open(), []);
  assert.equal((await send(host, "still there?")).t, "ack");
  await until(() => settled.length === 2, "the next turn");
  assert.ok(!settled[1]!.exited);
});

for (const how of ["hang", "die on stop"]) {
  test(`a turn its person stopped does not go on, though its agent dies of it (${how})`, async (t) => {
    const { host, settled, begins, said, server, open } = lab(t);
    await begins(how);
    await host.command("stop", "c1", { type: "abort" });
    await until(() => settled.length > 0, "the turn to end");
    assert.equal(settled[0]!.aborted, true);
    assert.deepEqual(open(), []);
    server().resumeOpenTurns();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(said(), [how]);
  });
}

test("a turn stopped while it waits for its next agent is over", async (t) => {
  const { host, store, settled, begins, said, open } = lab(t, "crash");
  await begins();
  host.kill("c1");
  await until(() => store.openTurns.all()[0]?.resumes === 2, "the second try");
  assert.equal((await host.command("stop", "c1", { type: "abort" })).t, "ack");
  await until(() => settled.length > 0, "the turn to end");
  assert.equal(settled[0]!.aborted, true);
  assert.deepEqual(said(), ["hold", "go on 1: crash"]);
  assert.deepEqual([host.isRunning("c1"), open()], [false, []]);
});

test("a turn that asked its person something does not go on without the answer, and has not failed", async (t) => {
  const { host, store, settled, begins, said } = lab(t);
  await begins();
  const question = { id: "ask-1:0", callId: "ask-1", index: 0, question: "Roll back?", kind: "decision" as const, multiSelect: false, options: [] };
  store.attention.open({ id: "ask-1", conversationId: "c1", kind: "question", payload: { callId: "ask-1", questions: [question] } });
  host.kill("c1");
  await until(() => settled.length > 0, "the turn to end");
  assert.equal(settled[0]!.exited, false);
  assert.deepEqual(said(), ["hold"]);
});

test("a routine's run that loses its agent has failed: its schedule says what comes next", async (t) => {
  const { host, settled, begins, said } = lab(t, "answer", "run");
  await begins();
  host.kill("c1");
  await until(() => settled.length > 0, "the run to end");
  assert.equal(settled[0]!.exited, true);
  assert.deepEqual(said(), ["hold"]);
});

test("the next server goes on with a turn that was running when the last one ended", async (t) => {
  const { host, settled, begins, said, server, open } = lab(t);
  await begins();
  host.beginDrain();
  host.kill("c1");
  await until(() => !host.isRunning("c1"), "the agent to be gone");
  assert.equal(settled.length, 0, "nobody is told that it failed");
  assert.deepEqual(open(), ["c1"]);
  const next = server();
  next.resumeOpenTurns();
  assert.equal(next.isRunning("c1"), true, "at once, so nothing else starts there");
  await until(() => settled.length > 0, "the turn to end");
  assert.deepEqual(said(), ["hold", "go on 1: answer", "echo go on 1: answer"]);
  assert.deepEqual(open(), []);
});

test("a turn whose agent died while an update held the server goes on once the update is called off", async (t) => {
  const { host, settled, begins, said } = lab(t);
  await begins();
  host.beginDrain();
  host.kill("c1");
  await until(() => !host.isRunning("c1"), "the agent to be gone");
  host.beginDrain(false);
  await until(() => settled.length > 0, "the turn to end");
  assert.equal(said().at(-1), "echo go on 1: answer");
});

test("a message sent while a turn waits for its next agent joins that turn", async (t) => {
  const { host, store, settled, begins, said, send } = lab(t, "hold");
  await begins();
  host.kill("c1");
  await until(() => store.openTurns.all()[0]?.resumes === 1, "the death to be noticed");
  const ack = await send(host, "and this", "follow_up");
  assert.deepEqual(ack.t === "ack" && [ack.status, ack.disposition], ["accepted", "queued"]);
  assert.deepEqual([said(), settled.length], [["hold", "go on 1: hold"], 0]);
});

test("a turn that died before its message was stored is lost: the turn before it is not taken up in its place", async (t) => {
  const { host, store, settled, begins, said } = lab(t);
  await begins("over");
  await until(() => settled.length === 1, "the first turn");
  store.openTurns.save({ conversationId: "c1", runId: "lost", fromSeq: store.lastSeq("c1"), startedAt: Date.now(), resumes: 0 });
  host.resumeOpenTurns();
  await until(() => settled.length === 2, "the second to be reported");
  assert.equal(settled[1]!.exited, true);
  assert.deepEqual(said(), ["over", "echo over"]);
});

test("a turn that had its answer when its agent died is done, not failed", async (t) => {
  const { host, store, settled, begins } = lab(t, "nothing left");
  await begins("over");
  await until(() => settled.length === 1, "the first turn");
  store.openTurns.save({ conversationId: "c1", runId: "answered", fromSeq: 0, startedAt: Date.now(), resumes: 0 });
  host.resumeOpenTurns();
  await until(() => settled.length === 2, "it to be reported");
  assert.equal(settled[1]!.exited, false);
  assert.equal(host.isRunning("c1"), false);
});

for (const dies of ["agent", "server"]) {
  test(`messages that wait for a turn wait on when its ${dies} dies, and can still be changed`, async (t) => {
    const { host, store, settled, queues, begins, said, send, server } = lab(t, "hold");
    await begins();
    await send(host, "one", "follow_up");
    await send(host, "two", "steer");
    await until(() => queues.at(-1)?.length === 2, "both to wait");
    if (dies === "server") host.beginDrain();
    const before = queues.length;
    host.kill("c1");
    if (dies === "server") await until(() => !host.isRunning("c1"), "the agent to be gone");
    const now = dies === "server" ? server() : host;
    if (now !== host) now.resumeOpenTurns();
    await until(() => said().includes("go on 1: hold"), "the turn to go on");
    assert.deepEqual(
      queues
        .at(-1)
        ?.map(({ mode, text }) => `${mode}: ${text}`)
        .sort(),
      ["follow_up: one", "steer: two"],
    );
    if (now === host) assert.ok(!queues.slice(before).some((queue) => queue.length < 2), "nobody saw them gone meanwhile");
    assert.deepEqual([store.unsentMessages("c1"), settled], [[], []]);
    const item = queues.at(-1)!.find(({ text }) => text === "one")!;
    const { queue } = await now.updateQueue("c1", { action: "edit", itemId: item.id, text: "one, reworded" });
    assert.ok(queue.some(({ text }) => text === "one, reworded"));
  });
}

test("messages that wait for a turn that is given up are their person's again", async (t) => {
  const { host, store, settled, queues, begins, send } = lab(t, "crash");
  await begins();
  await send(host, "and then this", "follow_up");
  host.kill("c1");
  await until(() => settled.length > 0, "the turn to be given up");
  assert.deepEqual(
    store.unsentMessages("c1").map(({ text }) => text),
    ["and then this"],
  );
  await until(() => queues.at(-1)?.length === 0, "it to leave the queue");
  // Nor does the next agent send it by itself.
  await send(host, "hold again");
  assert.deepEqual(queues.at(-1), []);
});

test("a waiting message changed just before the server died comes back as it was changed", async (t) => {
  const { host, store, settled, queues, begins, send, server } = lab(t, "crash");
  await begins();
  await send(host, "one", "follow_up");
  await until(() => queues.at(-1)?.length === 1, "it to wait");
  const [item] = queues.at(-1)!;
  // The agent took the change, and the server got no further than that.
  t.mock.method(store, "updateQueuedCommand", () => {}, { times: 1 });
  await host.updateQueue("c1", { action: "edit", itemId: item!.id, text: "one, reworded" });
  host.beginDrain();
  host.kill("c1");
  await until(() => !host.isRunning("c1"), "the agent to be gone");
  server().resumeOpenTurns();
  await until(() => settled.length > 0, "the turn to be given up");
  assert.deepEqual(
    store.unsentMessages("c1").map(({ text }) => text),
    ["one, reworded"],
  );
});

test("Stop gives back what waits for a turn between two agents", async (t) => {
  const { host, store, settled, begins, send } = lab(t, "crash");
  await begins();
  await send(host, "and then this", "follow_up");
  host.kill("c1");
  await until(() => store.openTurns.all()[0]?.resumes === 2 && host.pgid("c1") === undefined, "the pause before the second try");
  const ack = await host.command("stop", "c1", { type: "abort" });
  assert.deepEqual(ack.t === "ack" && ack.dropped?.map(({ text }) => text), ["and then this"]);
  await until(() => settled.length > 0, "the turn to end");
});

/** The server ends with a turn running. */
async function endsWithTurn({ host, begins }: ReturnType<typeof lab>): Promise<void> {
  await begins();
  host.beginDrain();
  host.kill("c1");
  await until(() => !host.isRunning("c1"), "the agent to be gone");
}

test("messages that wait are their person's again when the next agent finds nothing of the turn they waited for", async (t) => {
  const made = lab(t, "hold");
  const { store, settled, host, send, server, begins } = made;
  await begins();
  await send(host, "and then this", "follow_up");
  await until(() => made.queues.at(-1)?.length === 1, "it to wait");
  host.beginDrain();
  host.kill("c1");
  await until(() => !host.isRunning("c1"), "the agent to be gone");
  store.openTurns.save({ ...store.openTurns.all()[0]!, fromSeq: store.lastSeq("c1") });
  server().resumeOpenTurns();
  await until(() => settled.length > 0, "the turn to be given up");
  assert.deepEqual(
    store.unsentMessages("c1").map(({ text }) => text),
    ["and then this"],
  );
});

test("messages that wait for a turn that asked its person something are theirs again when its agent dies", async (t) => {
  const { host, store, settled, queues, begins, send } = lab(t);
  await begins();
  await send(host, "and then this", "follow_up");
  await until(() => queues.at(-1)?.length === 1, "it to wait");
  store.attention.open({ id: "ask-1", conversationId: "c1", kind: "question", payload: { callId: "ask-1", questions: [] } });
  host.kill("c1");
  await until(() => settled.length > 0, "the turn to end");
  assert.deepEqual(
    store.unsentMessages("c1").map(({ text }) => text),
    ["and then this"],
  );
});

test("a turn that waited for its person when the server died is reported, once", async (t) => {
  const made = lab(t);
  await endsWithTurn(made);
  made.store.attention.open({ id: "ask-1", conversationId: "c1", kind: "question", payload: { callId: "ask-1", questions: [] } });
  const next = made.server();
  next.resumeOpenTurns();
  next.resumeOpenTurns();
  assert.deepEqual(
    made.settled.map(({ exited }) => exited),
    [false],
  );
  assert.deepEqual(made.open(), []);
});

test("a turn left by a server that was rolled back does not run after the conversation went on without it", async (t) => {
  const { host, store, settled, begins, said, open } = lab(t);
  await begins("over");
  await until(() => settled.length === 1, "the turn after it");
  store.openTurns.save({ conversationId: "c1", runId: "rolled back", fromSeq: 0, startedAt: Date.now() - 60_000, resumes: 0 });
  host.resumeOpenTurns();
  assert.deepEqual([open(), settled.length, said()], [[], 1, ["over", "echo over"]]);
});

test("a turn cut off days ago is reported as lost, not taken up", async (t) => {
  const made = lab(t);
  await endsWithTurn(made);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 2 * 24 * 3600_000 });
  made.server().resumeOpenTurns();
  assert.equal(made.settled[0]?.exited, true);
  assert.deepEqual(made.open(), []);
});

test("servers that end on purpose do not use up a turn's tries", async (t) => {
  const { host, store, begins, server, settled } = lab(t, "hold");
  await begins();
  let now = host;
  for (let restart = 1; restart <= MAX_RESUMES + 1; restart++) {
    now.beginDrain();
    now.kill("c1");
    await until(() => !now.isRunning("c1"), "the agent to be gone");
    now = server();
    now.resumeOpenTurns();
    await until(() => now.pgid("c1") !== undefined, `the turn to go on after restart ${restart}`);
    assert.equal(store.openTurns.all()[0]?.resumes, 1);
  }
  assert.deepEqual([settled.length, store.openTurns.all().length], [0, 1]);
});

test("a turn waits for room to go on, however long that takes", async (t) => {
  const made = lab(t, "answer", "session", 1);
  await endsWithTurn(made);
  const next = made.server();
  next.create("c2", "session", scratch("resume"), "", TEST_USER);
  await next.command("other", "c2", { type: "prompt", message: "hold" }, PHONE);
  next.resumeOpenTurns();
  await new Promise((resolve) => setTimeout(resolve, 2500));
  assert.deepEqual([made.settled.length, made.store.openTurns.all().find(({ conversationId }) => conversationId === "c1")?.resumes], [0, 1]);
  await next.command("stop", "c2", { type: "abort" }, PHONE);
  await until(() => made.said().includes("echo go on 1: answer"), "it to go on");
});
