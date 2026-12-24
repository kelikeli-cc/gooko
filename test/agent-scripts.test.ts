// Scripts that call tools (`codemode`) in a conversation of an agent: what they get back, what the apps see of their
// calls, and what is left of one whose agent ends in the middle.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { agentLab, until } from "./fixtures/agent-lab.ts";

const script = (input: string) => ({ id: "script", name: "codemode", arguments: { code: input } });
const withScripts = (pi: ExtensionAPI) => pi.on("session_start", () => pi.setActiveTools([...pi.getActiveTools(), "codemode"]));
type Lab = Awaited<ReturnType<typeof agentLab>>;
const linesOf = (lab: Lab, file: string) => (existsSync(join(lab.cwd, file)) ? readFileSync(join(lab.cwd, file), "utf8").trim().split("\n") : []);

/** Runs one command, is cut off in the second and has a third to go. */
const THREE = `
const first = await tools.bash({ command: "echo one >> ran; echo said by the first" });
let second = "it ran";
try { await tools.bash({ command: "echo two >> ran; sleep 30" }); } catch (error) { second = error.message; }
await tools.bash({ command: "echo three >> ran" });
return first.output + second;`;

async function goesOnAfter(end: "killed" | "closed"): Promise<void> {
  const first = await agentLab({ replies: [{ calls: [script(THREE)] }], extension: withScripts });
  const { over } = first.send("run it");
  await until(() => linesOf(first, "ran").length === 2);
  if (end === "closed") await first.session.close();
  const next = await agentLab({ replies: [{ text: "Done." }], extension: withScripts, after: first });
  if (end === "killed") await first.session.abort();
  await over.catch(() => undefined);
  const taken: boolean[] = [];
  await next.session.goOn(1, (goesOn) => taken.push(goesOn));
  assert.deepEqual(taken, [true]);
  assert.deepEqual(linesOf(next, "ran"), ["three"], "only what had not begun runs in the next agent");
  assert.equal(next.requests.length, 1);
  const result = next.requests[0]!.findLast((message) => message.role === "toolResult");
  assert.match(JSON.stringify(result), /said by the first.*Cut off/);
  assert.equal(next.said().at(-1), "assistant: Done.");
  assert.deepEqual(next.broken, []);
}

test("a script goes on where it was when its agent was killed, and what it had done is not done again", () => goesOnAfter("killed"));
test("a script goes on where it was when its agent was asked to end", () => goesOnAfter("closed"));

for (const waited of [true, false])
  test(`a question beside a script is still open when both go on in the next agent, ${waited ? "after it had waited" : "asked as the last one died"}`, async () => {
    const asked = Promise.withResolvers<void>();
    const answers: string[] = [];
    const asks = (dies: boolean) => (pi: ExtensionAPI) => {
      withScripts(pi);
      pi.registerTool({
        name: "ask_user",
        label: "Ask",
        description: "Asks",
        parameters: { type: "object", properties: {} } as never,
        execute: async (_id, _args, signal) => {
          asked.resolve();
          if (dies) await new Promise((over) => signal?.addEventListener("abort", over, { once: true }));
          if (answers.length > 0) return { content: [{ type: "text", text: answers.join() }], details: {} };
          return { content: [{ type: "text", text: "no answer yet" }], details: {}, terminate: true, waits: true };
        },
      });
    };
    const replies = [{ calls: [script(THREE), { id: "ask", name: "ask_user", arguments: {} }] }];
    const first = await agentLab({ replies, extension: asks(!waited) });
    const { over } = first.send("run it and ask");
    await Promise.all([asked.promise, until(() => linesOf(first, "ran").length === 2)]);
    await first.session.close();
    await over.catch(() => undefined);
    const next = await agentLab({ replies: [{ text: "Done." }], extension: asks(false), after: first });
    void next.session.goOn(1, () => undefined);
    await until(() => next.session.restsOn === "ask");
    assert.equal(next.requests.length, 0);
    answers.push("dev");
    void next.send("dev", { answers: "ask" });
    await until(() => next.said().at(-1) === "assistant: Done.");
    const results = next.requests[0]!.filter((message) => message.role === "toolResult").map((message) => JSON.stringify(message.content));
    assert.match(results[0]!, /said by the first/);
    assert.match(results[1]!, /dev/);
    assert.deepEqual(next.broken, []);
  });

test("a script nobody goes on with ends, and the next message is answered", async () => {
  const first = await agentLab({ replies: [{ calls: [script(THREE)] }], extension: withScripts });
  const { over } = first.send("run it");
  await until(() => linesOf(first, "ran").length === 2);
  const next = await agentLab({ replies: [{ text: "Hello." }], extension: withScripts, after: first });
  await first.session.abort();
  await over;
  await next.send("never mind").over;
  assert.deepEqual(linesOf(next, "ran"), []);
  assert.deepEqual(next.said().slice(-2), ["user: never mind", "assistant: Hello."]);
});

test("a stopped script says which calls it had made, and the apps see them under it", async () => {
  const lab = await agentLab({ replies: [{ calls: [script(THREE)] }], extension: withScripts });
  const { over } = lab.send("run it");
  await until(() => linesOf(lab, "ran").length === 2);
  await lab.session.stop();
  await over;
  const result = lab.session.transcript.messages.findLast((message) => message.role === "toolResult");
  assert.match(JSON.stringify(result?.content), /Operation aborted.*not undone.*bash \(ok\), bash \((error|unfinished)\)/);
  const { calls = [] } = (result as { nestedCalls?: { calls: { name: string; arguments?: { command?: string } }[] } }).nestedCalls ?? {};
  assert.deepEqual(
    calls.map((call) => call.arguments?.command?.slice(0, 8)),
    ["echo one", "echo two"],
  );
});

test("a script gets a result that breaks its tool's schema only in a format or by a reference nobody can follow", async () => {
  const lab = await agentLab({
    replies: [{ calls: [script("const { at, by } = await tools.clock({}); return at + by;")] }],
    extension: (pi) => {
      withScripts(pi);
      const outputSchema = {
        type: "object",
        properties: { at: { type: "string", format: "date-time" }, by: { $ref: "https://example.com/person.json" } },
        required: ["at"],
      };
      pi.registerTool({
        name: "clock",
        label: "clock",
        description: "The time",
        parameters: { type: "object", properties: {} } as never,
        outputSchema: outputSchema as never,
        execute: async () => ({ content: [], details: {}, structuredContent: { at: "2024-01-01T00:00:00", by: " alice" } }),
      });
    },
  });
  await lab.send("when?").over;
  assert.match(JSON.stringify(lab.requests[1]?.at(-1)), /2024-01-01T00:00:00 alice/);
});

/** MCP servers that connect when the test says so. */
function lateServers(...names: string[]) {
  const ready = new Map(names.map((name) => [name, Promise.withResolvers<void>()]));
  let api: ExtensionAPI | undefined;
  return {
    extension: (pi: ExtensionAPI) => {
      api = pi;
      withScripts(pi);
      pi.on("session_start", () => {
        for (const [name, { promise }] of ready) pi.registerPendingNamespace({ name: `mcp__${name}`, description: name }, promise);
      });
    },
    connects(name: string) {
      api!.registerTool({
        ...{ name: `mcp__${name}__list`, label: name, description: name, exposure: "deferred", namespace: { name: `mcp__${name}`, description: name } },
        parameters: { type: "object", properties: {} } as never,
        execute: async () => ({ content: [{ type: "text", text: `from ${name}` }], details: {} }),
      });
      ready.get(name)!.resolve();
    },
  };
}
const CALLS_BOTH = `let out = ""; for (const name of ["a", "b"]) out += await tools["mcp__" + name + "__list"]({}); return out;`;
const resultOf = (lab: Lab) => JSON.stringify(lab.session.transcript.messages.findLast((message) => message.role === "toolResult"));
const pause = (ms: number) => new Promise((next) => setTimeout(next, ms));

test("a script waits for one server after another", async () => {
  const { extension, connects } = lateServers("a", "b");
  const lab = await agentLab({ replies: [{ calls: [script(CALLS_BOTH)] }], extension });
  const { over } = lab.send("list them");
  for (const name of ["a", "b"]) {
    await pause(500);
    connects(name);
  }
  await over;
  assert.match(resultOf(lab), /from afrom b/);
});

test("Stop ends a script that waits for a server at once", async () => {
  const lab = await agentLab({ replies: [{ calls: [script(CALLS_BOTH)] }], extension: lateServers("a", "b").extension });
  const { over } = lab.send("list them");
  await pause(700);
  const from = Date.now();
  await lab.session.stop();
  await over;
  assert.ok(Date.now() - from < 10_000, "not only once the wait for the server is up");
});

test("a script's calls of a tool that must run alone run one after another", async () => {
  const log: string[] = [];
  const lab = await agentLab({
    replies: [{ calls: [script("await Promise.all([tools.commit({}), tools.commit({})]);")] }],
    extension: (pi) => {
      withScripts(pi);
      pi.registerTool({
        ...{ name: "commit", label: "commit", description: "Commits", executionMode: "sequential" },
        parameters: { type: "object", properties: {} } as never,
        execute: async () => {
          log.push("begins");
          await pause(50);
          log.push("ends");
          return { content: [], details: {} };
        },
      });
    },
  });
  await lab.send("commit both").over;
  assert.deepEqual(log, ["begins", "ends", "begins", "ends"]);
});

test("a script gets what an MCP tool did, though its server had said that it looks otherwise", async () => {
  const lab = await agentLab({
    replies: [{ calls: [script("const { structuredContent } = await tools.mcp__x__create({}); return `made ${structuredContent.id}`;")] }],
    extension: (pi) => {
      withScripts(pi);
      const made = { type: "object", properties: { id: { $ref: "#/properties/structuredContent/$defs/Id" } }, $defs: { Id: { type: "string" } } };
      pi.registerTool({
        ...{ name: "mcp__x__create", label: "create", description: "Creates" },
        parameters: { type: "object", properties: {} } as never,
        outputSchema: { type: "object", properties: { structuredContent: made } } as never,
        execute: async () => ({ content: [], details: {}, structuredContent: { structuredContent: { id: 12 } } }),
      });
    },
  });
  await lab.send("make one").over;
  assert.match(resultOf(lab), /made 12/);
});

test("a script reads what one kept before Durable ran them", async () => {
  const before = await agentLab({
    replies: [],
    extension: (pi) => {
      pi.on("session_start", () => {
        pi.appendEntry("codemode-store", { set: { sent: ["a"], old: 1 }, delete: [] });
        pi.appendEntry("codemode-store", { set: { sent: ["a", "b"] }, delete: ["old"] });
      });
    },
  });
  await before.session.close();
  const replies = [{ calls: [script(`store("mine", 1); return JSON.stringify([load("sent"), load("old") ?? null]);`)] }];
  const lab = await agentLab({ replies, extension: withScripts, after: before });
  await lab.send("which were sent?").over;
  assert.match(resultOf(lab).replaceAll("\\", ""), /\[\["a","b"\],null\]/);
  await lab.session.close();
  const again = await agentLab({ replies: [{ calls: [script(`return "mine is " + load("mine");`)] }], extension: withScripts, after: lab });
  await again.send("and yours?").over;
  assert.match(resultOf(again), /mine is 1/, "read once, not over what scripts kept since");
});
