// What a conversation of an agent keeps for the process after this one (src/agent/session.ts): the messages that wait
// for the running turn, and a turn that rests on a question to the person.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { agentLab, copyStore, until } from "./fixtures/agent-lab.ts";
import { scratch } from "./temp.ts";

const ASK = { calls: [{ id: "ask", name: "ask_user", arguments: {} }] };
const HANGS = { calls: [{ id: "slow", name: "bash", arguments: { command: "sleep 30" } }] };
const waits = (text: string) => ({ content: [{ type: "text" as const, text }], details: {}, terminate: true, waits: true });

/** The question tool; what it does when called is the test's. */
const askTool = (execute: ToolDefinition["execute"]) => (pi: ExtensionAPI) =>
  pi.registerTool({
    name: "ask_user",
    label: "Ask",
    description: "Asks",
    parameters: { type: "object", properties: {} } as never,
    execute,
  });

/** A question that nobody answers in time (`late`), until `answers` has something. */
function asking(answers: string[] = [], late?: Promise<void>) {
  const asked = Promise.withResolvers<void>();
  const extension = askTool(async () => {
    asked.resolve();
    await late;
    return answers.length > 0 ? { content: [{ type: "text", text: answers.join() }], details: {} } : waits("no answer yet");
  });
  return { answers, asked: asked.promise, extension };
}

/** The store as a process that died at this moment would leave it. */
function died({ file }: { readonly file: string }): { file: string } {
  const copy = join(scratch("died"), "conversation.sqlite");
  copyStore(file, copy);
  return { file: copy };
}

const settled = (lab: Awaited<ReturnType<typeof agentLab>>) => lab.events.filter(({ type }) => type === "agent_settled").length;
/** The person answers the question: what becomes of that. */
const answer = (lab: Awaited<ReturnType<typeof agentLab>>) => lab.send("Replied: dev", { answers: "ask" }).became;

test("a turn rests on a question and goes on with the answer", async () => {
  const { answers, extension } = asking();
  const lab = await agentLab({ replies: [ASK, { text: "dev it is" }], extension });
  void lab.send("which branch?");
  await until(() => settled(lab) === 1);
  assert.equal(lab.session.restsOn, "ask");
  assert.equal(lab.session.isStreaming, false);
  answers.push("dev");
  assert.equal(await answer(lab), "resumed");
  await until(() => settled(lab) === 2);
  assert.deepEqual(lab.said(), ["user: which branch?", "assistant: [toolCall]", "toolResult: dev", "assistant: dev it is"]);
  assert.equal(settled(lab), 2);
});

for (const how of ["ended", "died"])
  test(`a turn whose process ${how} while it rested goes on in the next one`, async () => {
    const before = await agentLab({ replies: [ASK], extension: asking().extension });
    void before.send("which branch?");
    await until(() => settled(before) === 1);
    if (how === "ended") await before.session.close();
    const lab = await agentLab({ replies: [{ text: "dev it is" }], extension: asking(["dev"]).extension, after: before });
    assert.equal(lab.session.restsOn, "ask");
    assert.deepEqual(lab.said(), ["user: which branch?", "assistant: [toolCall]"]);
    assert.equal(await answer(lab), "resumed");
    await until(() => settled(lab) === 1);
    assert.deepEqual(lab.said().slice(2), ["toolResult: dev", "assistant: dev it is"]);
    assert.equal(lab.requests.length, 1);
  });

test("a question asked when the process died waits in the next one, and is not answered by it", async () => {
  const { asked, extension } = asking([], new Promise(() => {}));
  const before = await agentLab({ replies: [ASK], extension });
  void before.send("which branch?");
  await asked;
  const lab = await agentLab({ replies: [{ text: "dev it is" }], extension: asking(["dev"]).extension, after: before });
  assert.equal(lab.session.restsOn, "ask");
  assert.equal(lab.requests.length, 0);
  assert.equal(await answer(lab), "resumed");
  await until(() => settled(lab) === 1);
  assert.deepEqual(lab.said().slice(2), ["toolResult: dev", "assistant: dev it is"]);
});

for (const reopened of [false, true])
  test(`a message sent past a question ${reopened ? "of an earlier process " : ""}ends its turn and starts the next`, async () => {
    const { extension } = asking();
    let lab = await agentLab({ replies: [ASK, { text: "main then" }], extension });
    void lab.send("which branch?");
    await until(() => settled(lab) === 1);
    if (reopened) lab = await agentLab({ replies: [{ text: "main then" }], extension, after: lab });
    const { became, over } = lab.send("just use main");
    assert.equal(await became, "started");
    await over;
    assert.deepEqual(lab.said().slice(1), ["assistant: [toolCall]", "toolResult: no answer yet", "user: just use main", "assistant: main then"]);
    assert.equal(lab.session.restsOn, undefined);
    assert.equal(settled(lab), reopened ? 1 : 2);
  });

test("an answer to another question than the one a turn rests on is a message", async () => {
  const lab = await agentLab({ replies: [ASK, { text: "noted" }], extension: asking().extension });
  void lab.send("which branch?");
  await until(() => settled(lab) === 1);
  const { became, over } = lab.send("Replied: yes", { answers: "an earlier one" });
  assert.equal(await became, "started");
  await over;
  assert.deepEqual(lab.said().slice(2), ["toolResult: no answer yet", "user: Replied: yes", "assistant: noted"]);
});

test("a note for a turn that rests comes after the answer, not between the question and it", async () => {
  const { answers, extension } = asking();
  let api: ExtensionAPI | undefined;
  const lab = await agentLab({
    replies: [ASK],
    extension: (pi) => {
      api = pi;
      extension(pi);
    },
  });
  void lab.send("which branch?");
  await until(() => settled(lab) === 1);
  api!.sendMessage({ customType: "note", content: "by the way", display: false }, { triggerTurn: false });
  answers.push("dev");
  await answer(lab);
  await until(() => settled(lab) === 2);
  assert.deepEqual(
    lab.requests[1]!.slice(-3).map(({ role }) => role),
    ["assistant", "toolResult", "user"],
  );
});

test("a note sent while a question was still open outlives the process its turn rested in", async () => {
  const late = Promise.withResolvers<void>();
  const { asked, extension } = asking([], late.promise);
  let api: ExtensionAPI | undefined;
  const before = await agentLab({
    replies: [ASK],
    extension: (pi) => {
      api = pi;
      extension(pi);
    },
  });
  void before.send("which branch?");
  await asked;
  api!.sendMessage({ customType: "note", content: "by the way", display: false }, { triggerTurn: false });
  late.resolve();
  await until(() => settled(before) === 1);
  await before.session.close();
  const lab = await agentLab({ replies: [], extension: asking(["dev"]).extension, after: before });
  await answer(lab);
  await until(() => settled(lab) === 1);
  assert.match(JSON.stringify(lab.requests[0]), /by the way/);
});

test("a message of an extension that comes while /compact ends a question's turn starts one of its own", async () => {
  const { extension } = asking();
  let api: ExtensionAPI | undefined;
  const lab = await agentLab({
    replies: [ASK, { text: "noted" }],
    extension: (pi) => {
      api = pi;
      extension(pi);
    },
  });
  void lab.send("which branch?");
  await until(() => settled(lab) === 1);
  void lab.send("/compact");
  api!.sendMessage({ customType: "note", content: "a command ended", display: false }, { triggerTurn: true });
  await until(() => settled(lab) === 2);
  assert.equal(lab.said().at(-1), "assistant: noted");
});

test("Stop ends a turn that went on with an answer", async () => {
  const { answers, extension } = asking();
  const lab = await agentLab({ replies: [ASK, { hangs: true }], extension });
  void lab.send("which branch?");
  await until(() => settled(lab) === 1);
  answers.push("dev");
  await answer(lab);
  await until(() => lab.requests.length === 2);
  await lab.session.stop();
  assert.equal(lab.said().at(-1), "assistant: Request was aborted");
  assert.equal(lab.session.restsOn, undefined);
});

for (const [sent, what] of [
  ["just use main", "a message"],
  ["/compact", "/compact"],
  [undefined, "an extension's compaction"],
] as const)
  test(`Stop while ${what} still ends a question's turn stops that too`, async () => {
    const late = Promise.withResolvers<void>();
    let calls = 0;
    const lab = await agentLab({
      replies: [ASK],
      // Called again to say what the question ends with.
      extension: askTool(async () => {
        calls += 1;
        if (calls > 1) await late.promise;
        return waits("no answer yet");
      }),
    });
    void lab.send("which branch?");
    await until(() => settled(lab) === 1);
    const over = sent === undefined ? assert.rejects(lab.session.compact(), /cancelled/) : lab.send(sent).over;
    await until(() => calls === 2);
    const stopped = lab.session.stop();
    late.resolve();
    await Promise.all([over, stopped]);
    assert.equal(lab.requests.length, 1);
    assert.equal(lab.events.filter(({ type }) => type === "compaction_start").length, 0);
    assert.equal(lab.session.isStreaming, false);
  });

test("Stop while a message ends a question's turn stops the /compact sent after it", async () => {
  const late = Promise.withResolvers<void>();
  let calls = 0;
  const lab = await agentLab({
    replies: [ASK],
    extension: askTool(async () => {
      calls += 1;
      if (calls > 1) await late.promise;
      return waits("no answer yet");
    }),
  });
  void lab.send("which branch?");
  await until(() => settled(lab) === 1);
  const message = lab.send("just use main").over;
  await until(() => calls === 2);
  const compaction = lab.send("/compact");
  const stopped = lab.session.stop();
  late.resolve();
  await Promise.all([message, stopped]);
  assert.equal(await compaction.became, "stopped");
  assert.equal(lab.events.filter(({ type }) => type === "compaction_start").length, 0);
});

test("a message is answered though an extension ends the question it came before", async () => {
  const { extension } = asking();
  const lab = await agentLab({
    replies: [ASK, { text: "main it is" }],
    extension: (pi) => {
      extension(pi);
      let results = 0;
      pi.on("tool_result", (_event, ctx) => {
        // The first is the question going to rest.
        if (++results > 1) ctx.abort();
      });
    },
  });
  void lab.send("which branch?");
  await until(() => settled(lab) === 1);
  await lab.send("just use main").over;
  assert.deepEqual(lab.said().slice(-2), ["user: just use main", "assistant: main it is"]);
});

test("Stop leaves a follow-up waiting when two steers in a row each ended a question", async () => {
  const open = new Map<string, () => void>();
  const question = (id: string) => ({ calls: [{ id, name: "ask_user", arguments: {} }] });
  const lab = await agentLab({
    replies: [question("first"), question("second"), { hangs: true }],
    // Called again to say what the question ends with.
    extension: askTool(async (id) => {
      if (!open.has(id)) await new Promise<void>((resolve) => open.set(id, resolve));
      return waits("no answer yet");
    }),
  });
  const { over } = lab.send("which branch?");
  await until(() => open.has("first"));
  await lab.send("then tell me").became;
  for (const [id, text] of [
    ["first", "use main"],
    ["second", "no, use dev"],
  ] as const) {
    await until(() => open.has(id));
    await lab.send(text, { queue: { id: text, mode: "steer" } }).became;
    open.get(id)!();
  }
  await until(() => lab.requests.length === 3);
  await new Promise((resolve) => setTimeout(resolve, 50));
  await lab.session.stop();
  await over;
  assert.deepEqual(await lab.session.clearQueue(), [{ id: "then tell me", mode: "followUp" }]);
});

test("a message that waits when a question runs out of time is answered at once", async () => {
  const late = Promise.withResolvers<void>();
  const { asked, extension } = asking([], late.promise);
  const lab = await agentLab({ replies: [ASK], extension });
  const { over } = lab.send("which branch?");
  await asked;
  await lab.send("and this?").became;
  late.resolve();
  await over;
  assert.deepEqual(lab.said().slice(2), ["toolResult: no answer yet", "user: and this?", "assistant: ok"]);
  assert.equal(lab.session.restsOn, undefined);
});

/** A question that ran out of time while a command of the same answer still runs. */
async function askedBesideACommand() {
  const late = Promise.withResolvers<void>();
  const { asked, extension } = asking([], late.promise);
  const command = { id: "slow", name: "bash", arguments: { command: "until [ -e go ]; do sleep 0.02; done; echo went" } };
  const lab = await agentLab({ replies: [{ calls: [...ASK.calls, command] }], extension });
  const { over } = lab.send("which branch?");
  await asked;
  late.resolve();
  await new Promise((resolve) => setTimeout(resolve, 100));
  return { lab, over, go: () => writeFileSync(join(dirname(lab.file), "work", "go"), "") };
}

test("a question beside a command is rested on once the command is done", async () => {
  const { lab, go } = await askedBesideACommand();
  assert.equal(settled(lab), 0);
  go();
  await until(() => settled(lab) === 1);
  assert.equal(lab.session.restsOn, "ask");
});

test("a message sent while a command beside a question runs is answered when the command is done", async () => {
  const { lab, over, go } = await askedBesideACommand();
  assert.equal(await lab.send("just use main").became, "queued");
  go();
  await over;
  assert.deepEqual(lab.said().slice(2, 4).toSorted(), ["toolResult: no answer yet", "toolResult: went\n"]);
  assert.deepEqual(lab.said().slice(4), ["assistant: ok", "user: just use main", "assistant: ok"]);
  assert.equal(lab.session.restsOn, undefined);
});

test("Stop during a command beside a question ends the turn, which does not rest", async () => {
  const { lab, over } = await askedBesideACommand();
  await lab.session.stop();
  await over;
  assert.equal(lab.session.restsOn, undefined);
  assert.equal(lab.said().at(-1), "assistant: Request was aborted");
  const end = lab.events.find(({ type }) => type === "agent_settled");
  assert.deepEqual(end, { type: "agent_settled", aborted: true });
});

test("messages that waited when the process died are answered in the next one, as they were last arranged", async () => {
  const before = await agentLab({ replies: [HANGS] });
  void before.send("go");
  await until(() => before.said().includes("assistant: [toolCall]"));
  for (const text of ["one", "two", "three"]) await before.send(text, { queue: { id: text, mode: "followUp", shown: { of: text } } }).became;
  await before.session.arrangeQueue([
    { id: "three", mode: "followUp" },
    { id: "one", mode: "followUp", message: "one again", shown: { of: "one again" } },
  ]);
  const left = died(before);
  await before.session.stop();

  const lab = await agentLab({ replies: [], after: left });
  assert.deepEqual(lab.session.waiting, [
    { id: "three", mode: "followUp", shown: { of: "three" } },
    { id: "one", mode: "followUp", shown: { of: "one again" } },
  ]);
  const goesOn = Promise.withResolvers<boolean>();
  await lab.session.goOn(1, goesOn.resolve);
  assert.equal(await goesOn.promise, true);
  assert.deepEqual(
    lab.said().filter((line) => line.startsWith("user")),
    ["user: go", "user: three", "user: one again"],
  );
  const after = await agentLab({ replies: [], after: lab });
  assert.deepEqual(after.session.waiting, []);
});

test("a message that waited when the process died after the last answer starts a turn", async () => {
  let left: { file: string } | undefined;
  const before = await agentLab({
    replies: [{ calls: [{ id: "quick", name: "bash", arguments: { command: "sleep 0.2" } }] }, { text: "done" }],
    extension: (pi) =>
      pi.on("turn_end", ({ message }) => {
        if (message.role === "assistant" && message.stopReason === "stop") left ??= died(before);
      }),
  });
  const { over } = before.send("go");
  await until(() => before.said().includes("assistant: [toolCall]"));
  await before.send("next").became;
  await over;
  const lab = await agentLab({ replies: [], after: left! });
  assert.equal(lab.said().at(-1), "assistant: done");
  await lab.session.goOn(1, () => {});
  assert.deepEqual(lab.said().slice(-2), ["user: next", "assistant: ok"]);
});

test("an answer that was taken as its agent ended is what the next one goes on with", async () => {
  const first = asking();
  const before = await agentLab({ replies: [ASK], extension: first.extension });
  void before.send("which branch?");
  await until(() => settled(before) === 1);
  first.answers.push("dev");
  assert.equal(await answer(before), "resumed");
  await before.session.close();
  const lab = await agentLab({ replies: [{ text: "dev it is" }], extension: asking(["dev"]).extension, after: before });
  await lab.session.goOn(1, () => undefined);
  assert.deepEqual(lab.said().slice(2), ["toolResult: dev", "assistant: dev it is"]);
});

test("an answer that was taken as its agent died is read with the next message", async () => {
  const { extension } = asking();
  const before = await agentLab({ replies: [ASK], extension });
  void before.send("which branch?");
  await until(() => settled(before) === 1);
  const lab = await agentLab({ replies: [{ text: "dev it is" }], extension: asking(["dev"]).extension, after: before });
  await lab.send("hello?").over;
  assert.deepEqual(lab.said().slice(2), ["toolResult: dev", "user: hello?", "assistant: dev it is"]);
});

test("a question still asked when the server goes is open in the next process", async () => {
  const late = Promise.withResolvers<void>();
  const { asked, extension } = asking([], late.promise);
  const before = await agentLab({ replies: [ASK], extension });
  void before.send("which branch?").over.catch(() => undefined);
  await asked;
  await before.session.close(late.resolve);
  const lab = await agentLab({ replies: [{ text: "dev it is" }], extension: asking(["dev"]).extension, after: before });
  assert.equal(lab.session.restsOn, "ask");
});

test("of two questions in one answer the turn rests on one, and goes on with its answer", async () => {
  const { answers, extension } = asking();
  const two = { calls: ["ask", "other"].map((id) => ({ id, name: "ask_user", arguments: {} })) };
  const lab = await agentLab({ replies: [two, { text: "dev it is" }], extension });
  void lab.send("which branch, and when?");
  await until(() => settled(lab) === 1);
  assert.equal(lab.session.restsOn, "ask");
  answers.push("dev");
  assert.equal(await answer(lab), "resumed");
  await until(() => settled(lab) === 2);
  assert.equal(lab.said().at(-1), "assistant: dev it is");
});
