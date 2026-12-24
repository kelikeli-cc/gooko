// Subagents: work a model hands to a fresh context inside its turn. What a subagent is sent and may use, how its answer
// comes back, its limits, and what is left when it is stopped or its process dies.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WireReply } from "../fixtures/mock-anthropic.ts";
import { toolNames } from "../fixtures/mock-anthropic.ts";
import { type Stage, scenario } from "./parity.ts";
import {
  call,
  callerRequests,
  endProcesses,
  gate,
  isSubagent,
  killAgent,
  newResults,
  notesServer,
  processes,
  shown,
  subagentRequests,
  subagents,
  wordsOf,
} from "./work.ts";

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
const hand = (label: string, task: string, more: Record<string, unknown> = {}) => call("subagent", { label, task, ...more });
const say = (text: string): WireReply => ({ text });
const does = (name: string, input: Record<string, unknown> = {}): WireReply => ({ calls: [call(name, input)] });
const ask = (lab: Stage, id: string, message: string) => lab.settles(id, () => lab.send(id, { type: "prompt", message }));

scenario("subagent/one", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ text: "I will send someone.", calls: [hand("Read the rules", "Read AGENTS.md")] }, say("It said so.")]);
  subagents(lab, {
    "Read AGENTS.md": [
      { text: "Looking.", calls: [call("read", { path: "AGENTS.md" })] },
      does("bash", { command: "pwd; echo ok" }),
      say("Rule: run the linter."),
    ],
  });
  await ask(lab, id, "use a subagent");
  const [first] = lab.requests(id).filter(isSubagent);
  lab.note("system", lab.system(first));
  lab.note(
    "tools",
    ((first?.body.tools ?? []) as Record<string, unknown>[]).map(({ cache_control: _marker, ...declared }) => declared),
  );
  // The next turn still has the answer, and nothing of how it was found.
  await ask(lab, id, "what did it say?");
  const context = wordsOf(lab.requests(id).at(-1));
  assert.match(context, /Rule: run the linter\./);
  assert.doesNotMatch(context, /Looking\./);
});

scenario("subagent/explore-only-looks", {}, async (lab) => {
  const id = await lab.session();
  const { cwd } = lab.store.conversation(id)!;
  lab.plan(id, [{ calls: [hand("Look", "Look around", { type: "explore" })] }, say("Fine.")]);
  subagents(lab, {
    "Look around": [
      { calls: [call("write", { path: "made.txt", content: "x" }), call("edit", { path: "AGENTS.md", edits: [{ oldText: "rules", newText: "x" }] })] },
      { calls: [call("ls", { path: "." }), call("grep", { pattern: "linter", path: "." })] },
      does("get_project"),
      say("Nothing changed."),
    ],
  });
  await ask(lab, id, "look only");
  assert.equal(existsSync(join(cwd, "made.txt")), false);
  assert.match(readFileSync(join(cwd, "AGENTS.md"), "utf8"), /# Repository rules/);
  const [first] = lab.requests(id).filter(isSubagent);
  lab.note("system", lab.system(first));
  lab.note("tools", toolNames(first!));
});

scenario("subagent/of-the-assistant", { without: ["requests", "live"] }, async (lab) => {
  lab.plan(lab.main, [{ calls: [hand("Change", "General work"), hand("Look", "Only look", { type: "explore" })] }, say("Both back.")]);
  subagents(lab, {
    "General work": [
      {
        calls: [
          call("list_sessions"),
          call("recall_history", { query: "LAB-MEMORY-BODY" }),
          call("create_session", { title: "x", message: "x" }),
          call("notify_owner", { text: "x" }),
        ],
      },
      say("Done."),
    ],
    "Only look": [{ calls: [call("read", { path: "memory/travel.md" }), call("save_user_context", { content: "x" })] }, say("Seen.")],
  });
  await ask(lab, lab.main, "ask two");
  const by = subagentRequests(lab, lab.main);
  for (const [task, requests] of Object.entries(by).sort())
    lab.note(task, { tools: toolNames(requests[0]!), system: lab.system(requests[0]), results: newResults(requests[1]) });
  assert.equal(lab.store.listConversations().filter((row) => row.kind === "session").length, 0, "a subagent opened a session");
});

scenario("subagent/four-at-once", { without: ["live", "requests"] }, async (lab) => {
  const id = await lab.session();
  const names = ["one", "two", "three", "four", "five", "six"];
  const gates = new Map(names.map((name) => [name, gate()]));
  lab.plan(id, [{ calls: names.map((name) => hand(`Part ${name}`, `Do part ${name}.`)) }, say("All six are back.")]);
  subagents(lab, Object.fromEntries(names.map((name) => [`Do part ${name}.`, [{ text: `Part ${name} is done.`, hold: gates.get(name)!.held }]])));
  const asked = () => Object.keys(subagentRequests(lab, id)).map((task) => /part (\w+)/.exec(task)![1]!);
  await lab.settles(id, async () => {
    await lab.send(id, { type: "prompt", message: "split it in six" });
    await lab.until(() => asked().length === 4, "four subagents at work");
    const waiting = () => lab.watch(id).filter((frame) => JSON.stringify(frame).includes("Waiting for a slot")).length > 0;
    await lab.until(waiting, "the others to say that they wait");
    assert.deepEqual(asked().sort(), ["four", "one", "three", "two"], "the first four of the message begin");
    gates.get("two")!.open();
    await lab.until(() => asked().length === 5, "the fifth to take the free place");
    assert.equal(asked().at(-1), "five");
    for (const each of gates.values()) each.open();
  });
  for (const [task, requests] of Object.entries(subagentRequests(lab, id)).sort()) assert.equal(requests.length, 1, task);
  // Its own context: nothing of the conversation, nor of its siblings.
  const own = lab.requests(id).filter(isSubagent);
  assert.ok(own.every((request) => !wordsOf(request).includes("split it in six")));
  lab.note("what the caller was sent", shown(lab, callerRequests(lab, id)));
});

scenario("subagent/beside-bash-in-turn", { without: ["requests"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { calls: [call("bash", { command: "echo first > order.txt" }), hand("Then", "Append second"), call("bash", { command: "cat order.txt" })] },
    say("In order."),
  ]);
  subagents(lab, { "Append second": [does("bash", { command: "echo second >> order.txt" }), say("Appended.")] });
  await ask(lab, id, "one after the other");
  assert.deepEqual(newResults(callerRequests(lab, id).at(-1)).at(-1)?.trim(), "first\nsecond");
});

scenario("subagent/working-folder", { without: ["live", "requests"] }, async (lab) => {
  const id = await lab.session();
  const { cwd } = lab.store.conversation(id)!;
  mkdirSync(join(cwd, "inner dir"));
  mkdirSync(join(lab.root, "elsewhere"));
  const places: Record<string, string> = {
    relative: "inner dir",
    absolute: join(lab.root, "elsewhere"),
    up: "inner dir/..",
    missing: "not/there",
    file: "AGENTS.md",
  };
  lab.plan(id, [{ calls: Object.entries(places).map(([name, at]) => hand(name, `Work ${name}.`, { cwd: at })) }, say("Placed.")]);
  subagents(
    lab,
    Object.fromEntries(
      Object.keys(places).map((name) => [
        `Work ${name}.`,
        [{ calls: [call("bash", { command: "pwd" }), call("write", { path: `${name}.txt`, content: name })] }, say(`${name} done.`)],
      ]),
    ),
  );
  await ask(lab, id, "work in folders");
  assert.deepEqual(
    [join(cwd, "inner dir", "relative.txt"), join(lab.root, "elsewhere", "absolute.txt"), join(cwd, "up.txt")].map((path) => existsSync(path)),
    [true, true, true],
  );
  for (const [task, requests] of Object.entries(subagentRequests(lab, id)).sort())
    lab.note(task, { folder: lab.system(requests[0]).find((line) => line.includes("Working directory")), results: newResults(requests[1]) });
});

scenario("subagent/model-and-thinking", { without: ["live", "requests"] }, async (lab) => {
  const id = await lab.session();
  const asked: Record<string, Record<string, unknown>> = {
    default: {},
    high: { thinking: "high" },
    max: { thinking: "max" },
    off: { thinking: "off" },
    full: { model: "anthropic/claude-haiku-4-5" },
    bare: { model: "claude-opus-4-5", thinking: "medium" },
    unknown: { model: "anthropic/claude-nothing" },
    "bare unknown": { model: "nothing-at-all" },
    "no sign-in": { model: "openai/gpt-5.1" },
  };
  // One after the other: the limit of four does not matter here, the order of what is recorded does.
  lab.plan(id, [...Object.entries(asked).map(([name, more]) => ({ calls: [hand(name, `Try ${name}.`, more)] })), say("Tried.")]);
  subagents(lab, {});
  await ask(lab, id, "try the models");
  for (const [task, requests] of Object.entries(subagentRequests(lab, id))) {
    const { messages, system: _system, tools: _tools, ...params } = requests[0]!.body;
    // How hard to think is said beside the messages for the newest models.
    lab.note(task, { ...params, said: (messages as { role: string }[]).filter((message) => message.role === "system") });
  }
  const results = callerRequests(lab, id)
    .slice(1)
    .map((request) => newResults(request)[0]!);
  assert.match(results[6]!, /not found\. Available models: anthropic\//, "the models there are, to choose again");
});

scenario("subagent/tools-that-fail", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [hand("Fail", "Run into things")] }, say("I see.")]);
  subagents(lab, {
    "Run into things": [
      { calls: [call("bash", { command: "echo half; exit 3" }), call("read", { path: "missing.txt" }), call("no_such_tool", {})] },
      does("edit", { path: "AGENTS.md", edits: [{ oldText: "not there", newText: "x" }] }),
      does("subagent", { label: "Nested", task: "Go deeper" }),
      { calls: [call("start_job", { command: "true", description: "x" }), call("ask_user", { questions: [] }), call("request_secret", { name: "X" })] },
      does("bash", { command: "sleep 9", timeout: 1 }),
      does("read", { wrong: 1 }),
      say("Everything failed."),
    ],
  });
  await ask(lab, id, "let it fail");
  assert.equal(
    lab.requests(id).some((request) => wordsOf(request).startsWith("Go deeper")),
    false,
  );
});

scenario("subagent/arguments-repaired", { without: ["requests"] }, async (lab) => {
  const id = await lab.session();
  const { cwd } = lab.store.conversation(id)!;
  lab.plan(id, [
    { calls: [hand("Edit", "Edit loosely")] },
    { calls: [hand("Nothing", "   ")] },
    { calls: [call("subagent", { task: "No label" })] },
    say("Edited."),
  ]);
  subagents(lab, {
    "Edit loosely": [
      does("edit", { path: "AGENTS.md", oldText: "# Repository rules", newText: "# House rules" }),
      does("edit", { path: "AGENTS.md", edits: JSON.stringify([{ oldText: "linter", newText: "formatter" }]) }),
      say("Edited."),
    ],
  });
  await ask(lab, id, "edit it");
  assert.match(readFileSync(join(cwd, "AGENTS.md"), "utf8"), /# House rules[\s\S]*formatter/);
});

const refused = (status: number, type: string, message: string): WireReply => ({ status, error: { type, message } });

scenario("subagent/provider-refuses", { without: ["live", "requests"] }, async (lab) => {
  const id = await lab.session();
  const errors: Record<string, WireReply[]> = {
    "the key": [refused(401, "authentication_error", "invalid x-api-key")],
    "the request": [refused(400, "invalid_request_error", "max_tokens: too large")],
    "the credit": [refused(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API.")],
    "the model": [refused(404, "not_found_error", "model: claude-x")],
    // Asked once more, by the model's client itself; then given up.
    "the rate": [refused(429, "rate_limit_error", "slow down"), refused(429, "rate_limit_error", "slow down"), say("never asked")],
    "the load": [refused(529, "overloaded_error", "Overloaded"), say("Second try worked.")],
  };
  lab.plan(id, [...Object.keys(errors).map((what) => ({ calls: [hand(what, `Refused for ${what}.`)] })), say("None of it.")]);
  subagents(lab, Object.fromEntries(Object.entries(errors).map(([what, replies]) => [`Refused for ${what}.`, replies])));
  await ask(lab, id, "try");
  lab.note("requests of each", Object.fromEntries(Object.entries(subagentRequests(lab, id)).map(([task, requests]) => [task, requests.length])));
});

scenario("subagent/provider-fails-midway", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [hand("Midway", "Break midway")] }, { calls: [hand("Twice", "Break for good")] }, say("Enough.")]);
  subagents(lab, {
    "Break midway": [does("bash", { command: "echo found it" }), refused(400, "invalid_request_error", "prompt is too long"), say("Summary: found it.")],
    "Break for good": [
      does("bash", { command: "echo found more" }),
      refused(400, "invalid_request_error", "prompt is too long"),
      refused(400, "invalid_request_error", "prompt is still too long"),
    ],
  });
  await ask(lab, id, "break it");
  const results = callerRequests(lab, id)
    .slice(1)
    .map((request) => newResults(request)[0]!);
  assert.match(results[0]!, /not finished[\s\S]*Summary: found it\./);
  assert.match(results[1]!, /not finished[\s\S]*found more/, "what it found is not lost");
});

scenario("subagent/turn-limit", { without: ["live", "requests"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [hand("Forever", "Never stop")] }, say("Too long.")]);
  subagents(lab, { "Never stop": [...Array.from({ length: 40 }, (_, i) => does("ls", { path: ".", limit: i + 1 })), say("What I have so far.")] });
  await ask(lab, id, "go on forever");
  const own = lab.requests(id).filter(isSubagent);
  lab.note("requests", own.length);
  lab.note("the last one", shown(lab, own.slice(-2)).at(-1));
});

scenario("subagent/context-limit", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [hand("Big", "Read a lot")] }, say("Full.")]);
  subagents(lab, { "Read a lot": [does("bash", { command: "echo one" }), say("Summary of one.")] });
  await lab.settles(id, async () => {
    await lab.send(id, { type: "prompt", message: "fill it" });
    await lab.until(() => lab.requests(id).length >= 1, "the turn");
  });
  assert.doesNotMatch(newResults(callerRequests(lab, id).at(-1))[0]!, /not finished/, "a small context is no limit");
  lab.plan(id, [{ calls: [hand("Bigger", "Read far too much")] }, say("Full.")]);
  subagents(lab, { "Read far too much": [does("bash", { command: "echo two" }), say("Summary of two.")] });
  const before = lab.api.reply;
  lab.api.reply = (request) => {
    // Its first answer reports a context past any subagent's budget.
    if (isSubagent(request) && !wordsOf(request).includes("two")) lab.api.inflateNext = 500_000;
    return before?.(request);
  };
  await ask(lab, id, "fill it more");
  assert.match(newResults(callerRequests(lab, id).at(-1))[0]!, /its context filled up[\s\S]*Summary of two/);
});

scenario("subagent/answers-that-are-none", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { calls: [hand("Cut", "Answer too long")] },
    { calls: [hand("Cut twice", "Answer too long twice")] },
    { calls: [hand("Silent", "Say nothing")] },
    { calls: [hand("Stubborn", "Call tools forever")] },
    { calls: [hand("Half a call", "Cut a call")] },
    say("Enough of them."),
  ]);
  subagents(lab, {
    "Answer too long twice": [
      { text: "A long answer that was c", stop: "max_tokens" },
      refused(400, "invalid_request_error", "no"),
      refused(400, "invalid_request_error", "no again"),
    ],
    "Answer too long": [{ text: "A long answer that was c", stop: "max_tokens" }, say("The short one.")],
    "Say nothing": [{ thinking: "Hm." }, say("Asked again: here it is.")],
    "Call tools forever": [{ thinking: "Hm." }, does("bash", { command: "touch never.txt" }), say("From the transcript.")],
    "Cut a call": [{ calls: [call("bash", { command: "touch cut.txt" })], stop: "max_tokens" }, say("Went on.")],
  });
  await ask(lab, id, "poor answers");
  const { cwd } = lab.store.conversation(id)!;
  assert.deepEqual([existsSync(join(cwd, "never.txt")), existsSync(join(cwd, "cut.txt"))], [false, false], "a call that was not to run ran");
});

scenario("subagent/long-answer", { without: ["live", "requests"] }, async (lab) => {
  const id = await lab.session();
  const answer = Array.from({ length: 900 }, (_, i) => `Finding ${i + 1}: a line of the answer.`).join("\n");
  lab.plan(id, [{ calls: [hand("Long: all of it!", "Answer at length")] }]);
  subagents(lab, { "Answer at length": [{ text: answer }] });
  await ask(lab, id, "at length");
  const [result] = newResults(callerRequests(lab, id).at(-1));
  const file = /The whole answer is in (\S+): read it from line (\d+)/.exec(result!);
  assert.ok(file, result);
  assert.equal(readFileSync(file[1]!, "utf8"), answer, "the whole answer is kept");
  lab.plan(id, [does("read", { path: file[1]!, offset: Number(file[2]), limit: 2 }), say("Read on.")]);
  await ask(lab, id, "and the rest?");
  assert.match(newResults(callerRequests(lab, id).at(-1))[0]!, /^Finding 601:/);
  // A long result of one of its tools: cut for it as for the conversation.
  lab.plan(id, [{ calls: [hand("Wide", "Print a lot")] }, say("Printed.")]);
  subagents(lab, { "Print a lot": [does("bash", { command: "for i in $(seq 1 6000); do echo line $i of a long output; done" }), say("Six thousand lines.")] });
  await ask(lab, id, "print");
  const own = subagentRequests(lab, id)["Print a lot"]!;
  assert.match(newResults(own.at(-1))[0]!, /line 6000 of a long output/);
  lab.note("what it was shown", newResults(own.at(-1))[0]!.replace(/^[\s\S]*line 6000/, "line 6000"));
});

scenario("subagent/pictures", {}, async (lab) => {
  notesServer(lab);
  const id = await lab.session();
  const { cwd } = lab.store.conversation(id)!;
  for (const name of ["a", "b", "c", "d"]) writeFileSync(join(cwd, `${name}.png`), Buffer.from(PIXEL, "base64"));
  lab.plan(id, [{ calls: [hand("Pictures", "Look at pictures")] }, say("Seen.")]);
  subagents(lab, {
    "Look at pictures": [does("mcp__notes__get_picture"), ...["a", "b", "c", "d"].map((name) => does("read", { path: `${name}.png` })), say("Four dots.")],
  });
  await ask(lab, id, "look at them");
  const last = lab.requests(id).filter(isSubagent).at(-1)!;
  const pictures = JSON.stringify(last.body.messages).match(/"type":"image"/g)?.length;
  assert.equal(pictures, 3, "at most three pictures go to a subagent's model");
});

scenario("subagent/mcp-tools", {}, async (lab) => {
  notesServer(lab);
  const id = await lab.session();
  lab.plan(id, [{ calls: [hand("Notes", "Search the notes")] }, say("Found.")]);
  subagents(lab, {
    "Search the notes": [
      does("mcp__notes__search_notes", { query: "Lisbon" }),
      does("mcp__notes__send_note", { query: "hi" }),
      does("mcp__notes__get_trouble"),
      say("One note."),
    ],
  });
  await ask(lab, id, "search");
  const [first] = lab.requests(id).filter(isSubagent);
  lab.note("system", lab.system(first));
  assert.equal(toolNames(first!).includes("mcp__notes__send_note"), false, "one that sends is not a subagent's");
});

scenario("subagent/many-mcp-tools", {}, async (lab) => {
  notesServer(lab, 30);
  const id = await lab.session();
  lab.plan(id, [{ calls: [hand("Items", "Find an item")] }, say("Found.")]);
  subagents(lab, {
    "Find an item": [
      does("mcp__notes__get_item_7", { query: "too soon" }),
      { calls: [call("find_tools", { query: "send a note" }), call("find_tools", { query: "zebra" }), call("find_tools", { query: "item", server: "other" })] },
      does("find_tools", { query: "item", server: "notes", limit: 2 }),
      does("mcp__notes__get_item_1", { query: "now" }),
      say("Item one."),
    ],
  });
  await ask(lab, id, "find it");
});

scenario("subagent/stopped", { without: ["requests"] }, async (lab) => {
  const id = await lab.session();
  const never = gate();
  const nap = "sleep 47.125";
  lab.plan(id, [{ calls: [hand("Runs", "Run long"), hand("Thinks", "Think long")] }]);
  subagents(lab, { "Run long": [does("bash", { command: nap })], "Think long": [{ text: "Hm", hold: never.held }] });
  await lab.settles(id, async () => {
    await lab.send(id, { type: "prompt", message: "both at once" });
    await lab.until(() => processes(nap) > 0 && lab.requests(id).filter(isSubagent).length === 2, "both at work");
    const ack = await lab.send(id, { type: "abort" });
    assert.equal(ack.t, "ack");
  });
  await lab.until(() => processes(nap) === 0, "the command of a stopped subagent to end", 5_000);
  const asked = lab.requests(id).length;
  never.open();
  await ask(lab, id, "and now?");
  assert.equal(lab.requests(id).slice(asked).filter(isSubagent).length, 0, "a stopped subagent went on");
  lab.note("what the next turn is sent", shown(lab, lab.requests(id).slice(asked)));
});

scenario("subagent/stopped-while-some-wait", { without: ["requests", "live"] }, async (lab) => {
  const id = await lab.session();
  const never = gate();
  const names = ["one", "two", "three", "four", "five"];
  lab.plan(id, [{ calls: names.map((name) => hand(name, `Wait ${name}.`)) }]);
  subagents(lab, Object.fromEntries(names.map((name) => [`Wait ${name}.`, [{ text: "Hm", hold: never.held }]])));
  const asked = () => lab.requests(id).filter(isSubagent).length;
  await lab.settles(id, async () => {
    await lab.send(id, { type: "prompt", message: "five" });
    await lab.until(() => asked() === 4, "four at work");
    await lab.send(id, { type: "abort" });
  });
  never.open();
  await lab.quiet();
  assert.equal(asked(), 4, "the one that waited began after Stop");
});

scenario("subagent/its-process-dies", { without: ["requests"] }, async (lab) => {
  const id = await lab.session();
  const never = gate();
  const nap = "sleep 48.125";
  lab.plan(id, [{ calls: [hand("Runs", "Run long"), hand("Thinks", "Think long")] }]);
  subagents(lab, { "Run long": [does("bash", { command: nap })], "Think long": [{ text: "Hm", hold: never.held }] });
  await lab.send(id, { type: "prompt", message: "both at once" });
  await lab.until(() => processes(nap) > 0 && lab.requests(id).filter(isSubagent).length === 2, "both at work");
  const asked = lab.requests(id).length;
  lab.plan(id, [say("Neither came back.")]);
  await killAgent(lab, id);
  await lab.until(() => !lab.host.isBusy(id), "the turn to go on without them");
  never.open();
  await lab.quiet();
  assert.equal(lab.requests(id).filter(isSubagent).length, 2, "no subagent is started again by itself");
  assert.equal(lab.requests(id).length, asked + 1, "the conversation goes on");
  lab.note("its command still runs", processes(nap) > 0);
  endProcesses(nap);
  await ask(lab, id, "are you there?");
  lab.note("what the next turn is sent", shown(lab, lab.requests(id).slice(asked)));
});

scenario("subagent/person-writes-meanwhile", { without: ["requests"] }, async (lab) => {
  const id = await lab.session();
  const work = gate();
  lab.plan(id, [{ calls: [hand("Works", "Work a while")] }, say("It is back, and I read you.")]);
  subagents(lab, { "Work a while": [{ text: "Worked.", hold: work.held }] });
  await lab.settles(id, async () => {
    await lab.send(id, { type: "prompt", message: "send someone" });
    await lab.until(() => lab.requests(id).some(isSubagent), "the subagent");
    await lab.send(id, { type: "steer", message: "also the tests" });
    await lab.until(() => JSON.stringify(lab.watch(id).at(-1)).includes("also the tests"), "the message to show as waiting");
    assert.equal(callerRequests(lab, id).length, 1, "it waits for the subagent");
    work.open();
  });
  assert.match(wordsOf(callerRequests(lab, id).at(-1)), /Worked\.[\s\S]*also the tests/);
  assert.ok(
    lab
      .requests(id)
      .filter(isSubagent)
      .every((request) => !wordsOf(request).includes("also the tests")),
    "a subagent hears nothing of it",
  );
});

scenario("subagent/what-it-cost", { without: ["requests", "live", "entries"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [hand("Costs", "Spend a little")] }, say("Spent.")]);
  subagents(lab, { "Spend a little": [does("bash", { command: "echo hi" }), say("Hi.")] });
  await ask(lab, id, "spend");
  const usages = lab.store.entries(id, 100).flatMap((row) => {
    const { message } = row.entry as {
      message?: { role: string; toolName?: string; usage?: { totalTokens: number; output: number; cost: { total: number } } };
    };
    return message?.role === "toolResult" && message.toolName === "subagent" ? [message.usage] : [];
  });
  assert.equal(usages.length, 1);
  // Two requests of the subagent, each answered with 8 tokens; not one of its caller's.
  assert.equal(usages[0]?.output, 16);
  assert.ok((usages[0]?.totalTokens ?? 0) > 1000 && (usages[0]?.cost.total ?? 0) > 0, "its requests are counted where the conversation's are");
  lab.note("output tokens of the subagent", usages[0]?.output);
});
