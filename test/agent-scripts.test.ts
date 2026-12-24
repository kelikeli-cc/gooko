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
  // The turn of one that was closed is not over: it is the next one's.
  if (end === "killed") await Promise.all([first.session.abort(), over]);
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
    void first.send("run it and ask");
    await Promise.all([asked.promise, until(() => linesOf(first, "ran").length === 2)]);
    await first.session.close();
    const next = await agentLab({ replies: [{ text: "Done." }], extension: asks(false), after: first });
    void next.session.goOn(1, () => undefined);
    await until(() => next.session.restsOn === "ask");
    assert.equal(next.requests.length, 0);
    answers.push("dev");
    await next.session.takeUp(() => undefined);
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
