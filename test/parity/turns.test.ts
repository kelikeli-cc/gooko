// Turns: a message, its answer, tools, thinking, and what a watching app sees meanwhile.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scenario } from "./parity.ts";

const tool = (name: string, input: unknown) => `[TOOLJSON:${name}:${JSON.stringify(input)}]`;

scenario("turns/two-messages", {}, async (lab) => {
  const id = await lab.session();
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "hello there" }));
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "and again" }));
});

scenario("turns/assistant-main", {}, async (lab) => {
  await lab.settles(lab.main, () => lab.send(lab.main, { type: "prompt", message: "hello Gooko" }));
  await lab.settles(lab.main, () => lab.send(lab.main, { type: "prompt", message: "你好，再来一次" }));
});

scenario("turns/tools-in-a-row", {}, async (lab) => {
  const id = await lab.session();
  const cwd = lab.store.conversation(id)!.cwd;
  lab.plan(id, [
    { text: "Looking.", calls: [{ name: "read", input: { path: "AGENTS.md" } }] },
    { calls: [{ name: "write", input: { path: "notes/a.txt", content: "one\ntwo\nthree\n" } }] },
    { calls: [{ name: "edit", input: { path: "notes/a.txt", edits: [{ oldText: "two", newText: "2" }] } }] },
    { calls: [{ name: "bash", input: { command: "cat notes/a.txt && echo err >&2 && pwd", description: "Show the file" } }] },
    { text: "All done." },
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "change the file" }));
  assert.equal(readFileSync(join(cwd, "notes/a.txt"), "utf8"), "one\n2\nthree\n");
});

scenario("turns/tool-failures", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { calls: [{ name: "read", input: { path: "missing.txt" } }] },
    { calls: [{ name: "bash", input: { command: "echo before; exit 3" } }] },
    { calls: [{ name: "edit", input: { path: "AGENTS.md", edits: [{ oldText: "not there", newText: "x" }] } }] },
    { calls: [{ name: "no_such_tool", input: {} }] },
    { calls: [{ name: "read", input: { wrong: 1 } }] },
    { calls: [{ name: "bash", input: { command: "sleep 5", timeout: 1 } }] },
    { text: "Gave up." },
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "try things" }));
});

scenario("turns/parallel-calls", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { calls: ["AGENTS.md", ".pi/APPEND_SYSTEM.md", "missing"].map((path) => ({ name: "read", input: { path } })) },
    {
      calls: [
        { name: "bash", input: { command: "echo first > order.txt" } },
        { name: "bash", input: { command: "echo second >> order.txt" } },
        { name: "read", input: { path: "order.txt" } },
      ],
    },
    { text: "Read." },
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "several at once" }));
});

scenario("turns/thinking-and-pieces", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { thinking: "The person wants a list.", text: "Let me look.", calls: [{ name: "bash", input: { command: "echo hi" } }] },
    { thinking: "Now I know.", text: ["Here ", "it ", "is: **hi**"], gapMs: 150 },
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "think about it" }));
});

scenario("turns/long-output", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { calls: [{ name: "bash", input: { command: "for i in $(seq 1 6000); do echo line $i of a long output; done" } }] },
    { calls: [{ name: "bash", input: { command: "seq 1 5000 > long.txt; head -c 300000 /dev/zero | tr '\\\\0' x > wide.txt" } }] },
    { calls: [{ name: "read", input: { path: "long.txt" } }] },
    { calls: [{ name: "read", input: { path: "long.txt", offset: 2001, limit: 5 } }] },
    { calls: [{ name: "read", input: { path: "long.txt", offset: 9000 } }] },
    { calls: [{ name: "read", input: { path: "wide.txt" } }] },
    { text: "Long." },
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "print a lot" }));
});

scenario("turns/tool-progress", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  await lab.settles(id, () =>
    lab.send(id, { type: "prompt", message: `slowly ${tool("bash", { command: "for i in 1 2 3; do echo step $i; sleep 0.6; done" })}` }),
  );
  const tails = lab
    .watch(id)
    .flatMap((frame) =>
      frame.t === "live" && (frame.event as { type: string }).type === "tool_execution_update" ? [(frame.event as { tail?: string }).tail] : [],
    );
  lab.note("the last line shown while it ran", tails.at(-1));
  lab.note("lines came while it ran", new Set(tails).size >= 2);
});

scenario("turns/leaked-tool-call", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { text: ['I will run it.\n<invoke name="bash">\n', '<parameter name="command">ls</parameter>\n</invoke>', "\nand on", " and on"], gapMs: 400 },
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "write a call as text" }));
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "go on" }));
});

scenario("turns/refusal-and-length", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ text: "Half of an ans", stop: "max_tokens" }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "long answer" }));
  lab.plan(id, [{ text: "No.", stop: "refusal" }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "something bad" }));
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "something else" }));
});
