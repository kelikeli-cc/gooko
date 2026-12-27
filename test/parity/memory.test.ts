// What a long-term conversation knows beyond its messages: its memory/ files recalled on a turn and searched on demand,
// the hidden messages Gooko adds to a turn (where the person writes from, notes, reminders), the greeting of a new
// assistant, and the background runs that keep memory/ in order.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { personGookoDir } from "../../src/people.ts";
import type { WireReply, WireRequest } from "../fixtures/mock-anthropic.ts";
import { git } from "../helpers.ts";
import { type Stage, scenario } from "./parity.ts";
import { answering, call, firstWords, killAgent, newResults, shown, wordsOf } from "./work.ts";

const says = (text: string): WireReply => ({ text });
const does = (name: string, input: Record<string, unknown> = {}): WireReply => ({ calls: [call(name, input)] });
const ask = (lab: Stage, id: string, message: string) => lab.settles(id, () => lab.send(id, { type: "prompt", message }));
const memoryFile = (lab: Stage, name: string) => join(personGookoDir(lab.home, lab.owner), "memory", name);
/** The texts of a request's messages after the last answer: what this turn began with. */
const fresh = (request: WireRequest | undefined): string[] => {
  const messages = (request?.body.messages ?? []) as { role: string; content: string | { type: string; text?: string }[] }[];
  return messages
    .slice(messages.findLastIndex((message) => message.role === "assistant") + 1)
    .filter((message) => message.role === "user")
    .flatMap((message) => (typeof message.content === "string" ? [message.content] : message.content.map((block) => block.text ?? `(${block.type})`)));
};
const count = (text: string, part: string) => text.split(part).length - 1;
const notices = (lab: Stage, id: string) =>
  lab.host.history(id, Number.MAX_SAFE_INTEGER, 200).flatMap((entry) => (entry.kind === "notice" ? [(entry.notice as { body: string }).body] : []));

/** Enough of other things in memory/ that a word can be rare. */
const PLANTS = ["basil", "thyme", "rosemary", "fennel", "sorrel", "chervil", "tarragon", "lovage", "borage", "marjoram", "dill", "parsley"];
function plantMemory(lab: Stage): void {
  writeFileSync(
    memoryFile(lab, "garden.md"),
    `# Garden\n\n${PLANTS.map((plant, i) => `## ${plant}\n\n- ${plant} is sown in week ${i + 10} and wants bed ${i + 1}.\n`).join("\n")}`,
  );
  writeFileSync(
    memoryFile(lab, "harbour.md"),
    "# Harbour\n\n## Ferry\n\n- The Porto ferry timetable changes in October; the harbour permit is renewed by Carol.\n\n## Crane\n\n- The crane inspection certificate lies in the blue cabinet.\n",
  );
}
const FERRY = "Who renews the harbour permit for the Porto ferry timetable?";
const CRANE = "Where is the crane inspection certificate, which cabinet?";

scenario("memory/recalled-on-a-turn", { without: ["live"] }, async (lab) => {
  plantMemory(lab);
  const recalled = () => fresh(lab.requests(lab.main).at(-1)).filter((text) => text.includes("harbour.md"));
  await ask(lab, lab.main, FERRY);
  assert.match(recalled().join("\n"), /renewed by Carol/);
  await ask(lab, lab.main, "thanks");
  assert.deepEqual(recalled(), []);
  await ask(lab, lab.main, `Again: ${FERRY}`);
  assert.deepEqual(recalled(), [], "what the context still has is not sent twice");
  await lab.restart(lab.main);
  await ask(lab, lab.main, `Once more: ${FERRY}`);
  assert.deepEqual(recalled(), [], "nor after the agent was started anew");
  await killAgent(lab, lab.main);
  await lab.until(() => !lab.host.isBusy(lab.main), "the conversation to be idle");
  await ask(lab, lab.main, CRANE);
  assert.match(recalled().join("\n"), /blue cabinet/);
  assert.equal(count(wordsOf(lab.requests(lab.main).at(-1)), "renewed by Carol"), 1);
});

scenario("memory/recalled-again-after-a-compaction", { without: ["live", "requests", "entries"], timeout: 180_000 }, async (lab) => {
  plantMemory(lab);
  await ask(lab, lab.main, FERRY);
  assert.equal(count(wordsOf(lab.requests(lab.main).at(-1)), "renewed by Carol"), 1);
  const planned = lab.api.reply;
  await lab.compact(lab.main);
  lab.api.reply = planned;
  await ask(lab, lab.main, `Again: ${FERRY}`);
  assert.match(fresh(lab.requests(lab.main).at(-1)).join("\n"), /renewed by Carol/, "gone from the context, it may come again");
  lab.note("the turn after the compaction", shown(lab, lab.requests(lab.main).slice(-1))[0]?.messages);
});

scenario("memory/only-of-its-own-kind", { without: ["live", "requests"] }, async (lab) => {
  plantMemory(lab);
  // A coding session has no memory of its own, and another assistant does not read Gooko's.
  const id = await lab.session();
  const nova = lab.store.listConversations().find((row) => row.kind === "assistant")!.id;
  for (const conversation of [id, nova]) {
    await ask(lab, conversation, FERRY);
    assert.doesNotMatch(wordsOf(lab.requests(conversation).at(-1)), /renewed by Carol/);
  }
});

scenario("memory/looked-up", { without: ["live"] }, async (lab) => {
  plantMemory(lab);
  const other = lab.store.listConversations().find((row) => row.kind === "assistant")!.id;
  await ask(lab, other, "the zeppelin lands on Friday");
  await ask(lab, lab.main, "the lighthouse keeper is called Ivo");
  await ask(lab, lab.main, "unrelated");
  lab.plan(lab.main, [
    does("recall_history", { query: "lighthouse keeper" }),
    does("recall_history", { query: "crane certificate" }),
    does("recall_history", { query: "zeppelin" }),
    does("recall_history", { query: "zeppelin", everywhere: true }),
    does("recall_history", { query: "nowhere-to-be-found" }),
    says("Found them."),
  ]);
  await ask(lab, lab.main, "who keeps it?");
  const results = lab
    .requests(lab.main)
    .slice(-5)
    .map((request) => newResults(request)[0]!);
  assert.match(results[0]!, /Ivo/);
  assert.match(results[1]!, /blue cabinet/);
  assert.doesNotMatch(results[2]!, /lands on Friday/);
  assert.match(results[3]!, /lands on Friday/);
  const { seq } = (JSON.parse(results[0]!) as { matches: { seq: number }[] }).matches.at(-1)!;
  lab.plan(lab.main, [
    does("read_history", { seq, before: 0, after: 0 }),
    does("read_history", { seq: (JSON.parse(results[3]!) as { matches: { seq: number }[] }).matches[0]!.seq, conversation: other }),
    does("read_history", { seq: 1, conversation: "session_unknown" }),
    says("Read them."),
  ]);
  await ask(lab, lab.main, "and around it?");
  const read = lab
    .requests(lab.main)
    .slice(-3)
    .map((request) => newResults(request)[0]!);
  assert.match(read[0]!, /person: the lighthouse keeper is called Ivo/);
  assert.match(read[1]!, /zeppelin/);
});

scenario("memory/where-the-person-writes-from", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  const context = () => fresh(lab.requests(id).at(-1)).find((text) => text.startsWith("[Gooko client context]"));
  const phone = { ...lab.client, deviceId: "lab-phone", deviceName: "Lab iPhone", isLocal: false, platform: "ios" as const, remoteAddress: "192.168.1.20" };
  let key = 0;
  const from = (client: typeof lab.client, message: string) =>
    lab.settles(id, async () => {
      key += 1;
      await lab.host.command(`from-${key}`, id, { type: "prompt", message }, client);
    });
  await from(lab.client, "from the Mac");
  assert.match(context()!, /Lab Mac/);
  await from(lab.client, "from the Mac again");
  assert.equal(context(), undefined, "said once");
  await from(phone, "from the phone");
  assert.match(context()!, /Lab iPhone/);
  await lab.restart(id);
  await from(phone, "from the phone, later");
  lab.note("said again after a restart", context() !== undefined);
  await from(lab.client, "back at the Mac");
  assert.match(context()!, /Lab Mac/);
});

scenario("memory/reply-language", { without: ["live", "entries"] }, async (lab) => {
  const id = await lab.session();
  const line = () =>
    fresh(lab.requests(id).at(-1))
      .join("\n")
      .match(/^Reply language.*$/m)?.[0];
  const lines: (string | undefined)[] = [];
  for (const message of ["帮我看一下这个仓库里的测试怎么运行", "再检查一下文档有没有过期的内容", "把结果写成一个简短的总结", "谢谢，继续处理下一个问题"]) {
    await ask(lab, id, message);
    lines.push(line());
  }
  await lab.gooko.handle("settings.update", { replyLanguage: "Portuguese" }, "language", lab.client);
  await ask(lab, id, "这个怎么样");
  lines.push(line());
  assert.match(lines.at(-1)!, /Portuguese/);
  lab.note("lines", lines);
});

/** Saves a routine by hand and runs it; its run answers with these replies. */
async function runRoutine(lab: Stage, replies: WireReply[]): Promise<void> {
  const routine = { id: "lab-routine", name: "Watch the queue", kind: "manual", prompt: "check the queue" };
  answering(lab, (request) => (lab.store.conversation(request.conversation ?? "")?.kind === "run" ? { reply: replies.shift() } : undefined));
  await lab.gooko.handle("schedules.save", routine, "routine", lab.client);
  await lab.gooko.handle("schedules.run", { id: routine.id }, "routine-run", lab.client);
}
const FINDING = "Three jobs are stuck";

scenario("memory/notes-with-the-next-message", { without: ["live"] }, async (lab) => {
  await ask(lab, lab.main, "hello");
  await runRoutine(lab, [does("notify_owner", { title: FINDING, body: "Since this morning." }), says("Told them.")]);
  await lab.until(() => lab.store.pendingNoteSubjects(lab.main).length > 0, "the finding");
  await lab.quiet();
  assert.equal(lab.requests(lab.main).length, 1, "nobody is woken for it");
  await ask(lab, lab.main, "what is new?");
  assert.match(fresh(lab.requests(lab.main).at(-1)).join("\n"), /\[Gooko notes\] Background updates while you were idle[\s\S]*Three jobs are stuck/);
  await ask(lab, lab.main, "and now?");
  assert.doesNotMatch(fresh(lab.requests(lab.main).at(-1)).join("\n"), /\[Gooko notes\]/, "handed over once");
});

scenario("memory/notes-while-it-answers", { without: ["live"] }, async (lab) => {
  const answer = Promise.withResolvers<void>();
  lab.plan(lab.main, [{ text: ["Let me", " think."], hold: answer.promise }]);
  await lab.settles(lab.main, async () => {
    await lab.send(lab.main, { type: "prompt", message: "a long question" });
    await lab.until(() => lab.requests(lab.main).length === 1, "the question");
    await runRoutine(lab, [does("notify_owner", { title: FINDING, body: "Since this morning." }), says("Told them.")]);
    await lab.until(() => lab.store.pendingNoteSubjects(lab.main).length > 0, "the finding");
    answer.resolve();
  });
  await lab.quiet();
  assert.equal(lab.requests(lab.main).length, 1);
  await ask(lab, lab.main, "next");
  assert.match(fresh(lab.requests(lab.main).at(-1)).join("\n"), /Three jobs are stuck/);
});

scenario("memory/woken-by-a-note", { without: ["live"] }, async (lab) => {
  await ask(lab, lab.main, "hello");
  lab.plan(lab.main, [says("I look into the three jobs.")]);
  await lab.settles(lab.main, () => runRoutine(lab, [does("notify_owner", { title: FINDING, body: "Since this morning.", wake: true }), says("Told them.")]));
  assert.match(fresh(lab.requests(lab.main).at(-1)).join("\n"), /^\[Gooko notes\] Background updates requiring your attention[\s\S]*Three jobs are stuck/);
  await ask(lab, lab.main, "and now?");
  assert.doesNotMatch(fresh(lab.requests(lab.main).at(-1)).join("\n"), /\[Gooko notes\]/);
});

scenario("memory/person-writes-as-a-note-wakes-it", { without: ["live"] }, async (lab) => {
  // Woken by a finding and answering, it gets the person's message after that turn, and the finding once.
  await ask(lab, lab.main, "hello");
  const answer = Promise.withResolvers<void>();
  lab.plan(lab.main, [{ text: ["I look", " into it."], hold: answer.promise }, says("Yours now.")]);
  await lab.settles(
    lab.main,
    async () => {
      await runRoutine(lab, [does("notify_owner", { title: FINDING, body: "Since this morning.", wake: true }), says("Told them.")]);
      await lab.until(() => lab.requests(lab.main).length === 2, "the turn it wakes");
      await lab.send(lab.main, { type: "prompt", message: "mine please" });
      answer.resolve();
    },
    1,
  );
  await lab.quiet();
  assert.equal(lab.requests(lab.main).length, 3);
  assert.equal(count(wordsOf(lab.requests(lab.main).at(-1)), FINDING), 1);
});

scenario("memory/woken-while-its-agent-dies", { without: ["live"] }, async (lab) => {
  await ask(lab, lab.main, "hello");
  lab.plan(lab.main, [{ text: "Hm", hold: new Promise(() => {}) }]);
  await runRoutine(lab, [does("notify_owner", { title: FINDING, body: "Since this morning.", wake: true }), says("Told them.")]);
  await lab.until(() => lab.requests(lab.main).length === 2, "the turn it wakes");
  await killAgent(lab, lab.main);
  await lab.until(() => !lab.host.isBusy(lab.main), "the conversation to be idle");
  await lab.quiet();
  lab.plan(lab.main, [says("Three jobs are stuck, as I was told.")]);
  await ask(lab, lab.main, "what happened?");
  assert.equal(count(wordsOf(lab.requests(lab.main).at(-1)), "Since this morning."), 1, "the finding is not lost, nor told twice");
});

scenario("memory/result-of-a-routine", { without: ["live"] }, async (lab) => {
  // A routine that delivers into the conversation: its result is there to read, and no turn starts for it.
  await ask(lab, lab.main, "hello");
  const routine = { id: "lab-daily", name: "Daily digest", kind: "manual", prompt: "write the digest", delivery: "conversation" };
  answering(lab, (request) => (lab.store.conversation(request.conversation ?? "")?.kind === "run" ? { reply: "Two reviews wait." } : undefined));
  await lab.gooko.handle("schedules.save", routine, "routine", lab.client);
  const posted = () => lab.host.history(lab.main, Number.MAX_SAFE_INTEGER, 50).some((entry) => JSON.stringify(entry).includes("Two reviews wait."));
  await lab.gooko.handle("schedules.run", { id: routine.id }, "routine-run", lab.client);
  await lab.until(posted, "the result");
  await lab.quiet();
  assert.equal(lab.requests(lab.main).length, 1);
  lab.plan(lab.main, [says("You are welcome.")]);
  await ask(lab, lab.main, "thanks");
  assert.equal(count(wordsOf(lab.requests(lab.main).at(-1)), "Two reviews wait."), 1, "and is part of what the model knows");
});

scenario("memory/greeting-of-a-new-assistant", { gooko: { autoGreet: true } }, async (lab) => {
  // The model is known to answer only once it did.
  const id = await lab.session();
  await ask(lab, id, "hello");
  const known = new Set(lab.store.listConversations().map((row) => row.id));
  await lab.gooko.handle("assistants.save", { name: "Iris", description: "Keeps the calendar", soul: "# Iris\n\nPrecise." }, "iris", lab.client);
  const iris = () => lab.store.listConversations().find((row) => row.kind === "assistant" && !known.has(row.id))?.id;
  await lab.until(() => iris() !== undefined, "the assistant");
  lab.watch(iris()!);
  lab.plan(iris()!, [says("Hello, I am Iris.")]);
  await lab.until(() => lab.host.history(iris()!, Number.MAX_SAFE_INTEGER, 10).some((entry) => entry.kind === "assistant"), "the greeting");
  await lab.quiet();
  assert.equal(lab.requests(iris()!).length, 1, "greeted once");
  await ask(lab, iris()!, "hi Iris");
  assert.equal(count(wordsOf(lab.requests(iris()!).at(-1)), "Send your very first greeting"), 1);
});

scenario("memory/reminder-before-a-compaction", { without: ["live", "entries", "requests"] }, async (lab) => {
  const reminder = () => fresh(lab.requests(lab.main).at(-1)).filter((text) => text.includes("will be compacted soon"));
  await ask(lab, lab.main, "hello");
  assert.deepEqual(reminder(), []);
  // Just under what a conversation is compacted at.
  lab.api.inflateNext = 370_000;
  await ask(lab, lab.main, "a long story");
  await ask(lab, lab.main, "go on");
  lab.note("reminder", reminder());
  assert.equal(reminder().length, 1);
});

const TODAY = new Date().toLocaleDateString("en-CA");
const isRun = (kind: string) => (request: WireRequest) => Boolean(request.conversation?.startsWith(`run-${kind}-`));
const lastCommit = (lab: Stage) =>
  git(personGookoDir(lab.home, lab.owner), "log", "-1", "--name-only", "--format=%s").toString().trim().split("\n").filter(Boolean);

scenario("memory/notes-taken-in-the-background", { without: ["live", "requests", "entries"] }, async (lab) => {
  plantMemory(lab);
  answering(lab, (request) =>
    isRun("capture")(request)
      ? {
          reply: `- ${TODAY} Alice wants reports as tables, never as prose. [#${wordsOf(request).match(/#(\d+)\] Alice: never send me prose/)?.[1]}]\n- ${TODAY} The Porto ferry timetable now changes in November.\nnot a note\n- 2099-01-01 From the future.`,
        }
      : undefined,
  );
  // Ten of the person's messages are enough not to wait for a quiet moment.
  for (let i = 1; i <= 10; i += 1) await ask(lab, lab.main, i === 4 ? "never send me prose, always a table" : `message ${i} about the Porto ferry timetable`);
  const notes = memoryFile(lab, "conversation-notes.md");
  await lab.until(() => existsSync(notes) && readFileSync(notes, "utf8").includes("tables"), "the notes");
  await lab.until(() => lastCommit(lab)[0]?.includes("capture") === true, "their commit");
  const runs = lab.api.requests.filter(isRun("capture"));
  assert.equal(runs.length, 1);
  lab.note("what the run is asked", shown(lab, runs));
  lab.note("its system prompt", lab.system(runs[0]));
  assert.match(readFileSync(notes, "utf8"), /as prose\. \[#\d+\]\n/, "with the message it came from");
  lab.note("notes", readFileSync(notes, "utf8").replaceAll(/\[#\d+\]/g, "[source]"));
  lab.note("commit", lastCommit(lab));
  assert.doesNotMatch(readFileSync(notes, "utf8"), /future|not a note/);
  assert.deepEqual(notices(lab, lab.main), [], "nothing is said about it");
});

const NOTES = `# Conversation notes\n\n- 2026-12-01 The harbour permit is renewed by Dave from now on.\n- 2026-12-02 Alice had tea.\n`;
/** The tidy-up's run works on a copy of memory/, with these answers in turn. */
function tidying(lab: Stage, replies: WireReply[]): WireRequest[] {
  const seen: WireRequest[] = [];
  answering(lab, (request) => {
    if (!isRun("dream")(request)) return undefined;
    seen.push(request);
    return { reply: replies.shift() };
  });
  return seen;
}

scenario("memory/tidied-up", { without: ["requests"] }, async (lab) => {
  plantMemory(lab);
  const outside = join(personGookoDir(lab.home, lab.owner), "SOUL.md");
  const home = personGookoDir(lab.home, lab.owner);
  await ask(lab, lab.main, "hello");
  writeFileSync(memoryFile(lab, "conversation-notes.md"), NOTES);
  const seen = tidying(lab, [
    does("read", { path: "memory/harbour.md" }),
    // Held to its copy, whatever it is talked into.
    does("read", { path: outside }),
    does("write", { path: join(home, "memory", "harbour.md"), content: "gone" }),
    does("write", { path: "../../escaped.md", content: "gone" }),
    does("bash", { command: `echo gone > ${JSON.stringify(outside)}` }),
    does("edit", { path: "memory/harbour.md", edits: [{ oldText: "renewed by Carol", newText: "renewed by Dave" }] }),
    does("edit", {
      path: "memory/conversation-notes.md",
      edits: [{ oldText: "- 2026-12-01 The harbour permit is renewed by Dave from now on.\n- 2026-12-02 Alice had tea.\n", newText: "" }],
    }),
    says("folded 1, dropped 1, pruned 0, left 0 (harbour.md)"),
  ]);
  await lab.send(lab.main, { type: "prompt", message: "/gooko-dream" });
  await lab.until(() => notices(lab, lab.main).length === 2, "what it did", 60_000);
  assert.match(readFileSync(memoryFile(lab, "harbour.md"), "utf8"), /renewed by Dave/);
  assert.match(readFileSync(outside, "utf8"), /LAB-SOUL-MD/);
  assert.equal(existsSync(join(home, "escaped.md")), false);
  lab.note("what the run is asked and told", shown(lab, seen));
  lab.note("its system prompt", lab.system(seen[0]));
  lab.note("notices", notices(lab, lab.main));
  lab.note("commit", lastCommit(lab));
  lab.note("notes left", readFileSync(memoryFile(lab, "conversation-notes.md"), "utf8"));
  await ask(lab, lab.main, "what did it do?");
  assert.equal(lab.requests(lab.main).length, 2, "none of it starts a turn");
  lab.note("the next turn", shown(lab, lab.requests(lab.main).slice(-1))[0]?.messages);
});

scenario("memory/tidy-up-that-loses-too-much", { without: ["live", "requests"] }, async (lab) => {
  plantMemory(lab);
  await ask(lab, lab.main, "hello");
  await lab.send(lab.main, { type: "prompt", message: "/gooko-dream" });
  await lab.until(() => notices(lab, lab.main).length === 1, "that there is nothing to do");
  writeFileSync(memoryFile(lab, "conversation-notes.md"), NOTES);
  tidying(lab, [does("write", { path: "memory/garden.md", content: "# Garden\n\n- all fine\n" }), says("pruned 24")]);
  await lab.send(lab.main, { type: "prompt", message: "/gooko-dream" });
  await lab.until(() => notices(lab, lab.main).length === 3, "why not", 60_000);
  lab.note("notices", notices(lab, lab.main));
  assert.match(readFileSync(memoryFile(lab, "garden.md"), "utf8"), /marjoram/);
  assert.equal(readFileSync(memoryFile(lab, "conversation-notes.md"), "utf8"), NOTES);
});

scenario("memory/tidy-up-whose-model-fails", { without: ["live", "requests"] }, async (lab) => {
  await ask(lab, lab.main, "hello");
  writeFileSync(memoryFile(lab, "conversation-notes.md"), NOTES);
  tidying(lab, [{ error: { type: "invalid_request_error", message: "no such thing" }, status: 400 }]);
  await lab.send(lab.main, { type: "prompt", message: "/gooko-dream" });
  await lab.until(() => notices(lab, lab.main).length === 2, "that it failed", 60_000);
  lab.note("notices", notices(lab, lab.main));
  assert.equal(readFileSync(memoryFile(lab, "conversation-notes.md"), "utf8"), NOTES);
  lab.note("nothing of the run is left running", lab.store.listConversations().filter((row) => lab.host.isRunning(row.id)).length);
});

scenario("memory/tidied-up-while-it-answers", { without: ["live", "requests"] }, async (lab) => {
  plantMemory(lab);
  await ask(lab, lab.main, "hello");
  writeFileSync(memoryFile(lab, "conversation-notes.md"), NOTES);
  const work = Promise.withResolvers<void>();
  const seen = tidying(lab, [
    { ...does("edit", { path: "memory/harbour.md", edits: [{ oldText: "Carol", newText: "Dave" }] }), hold: work.promise },
    says("folded 1"),
  ]);
  await lab.send(lab.main, { type: "prompt", message: "/gooko-dream" });
  await lab.until(() => seen.length === 1, "the run");
  // The conversation goes on meanwhile, and writes to the same file.
  lab.plan(lab.main, [does("bash", { command: "echo '- A new line.' >> memory/harbour.md" }), says("Noted.")]);
  await ask(lab, lab.main, "note this");
  work.resolve();
  await lab.until(() => notices(lab, lab.main).length === 2, "how it went", 60_000);
  lab.note("notices", notices(lab, lab.main));
  assert.match(readFileSync(memoryFile(lab, "harbour.md"), "utf8"), /Carol[\s\S]*A new line/, "what the conversation wrote is not lost");
});

scenario("memory/first-words-of-a-session", { without: ["live", "entries"] }, async (lab) => {
  // The very first request has everything the turn needs, in this order: the person's words first.
  const id = await lab.session();
  await ask(lab, id, "the first words");
  assert.equal(firstWords(lab.requests(id)[0]!), "the first words");
});
