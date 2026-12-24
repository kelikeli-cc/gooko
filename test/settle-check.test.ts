// The settle-time check of a coding session's run (extensions/settle-check.ts): what it reads, when it skips, how it
// reads the checker's answer, and what the session is told. The real-Pi path is test/e2e/settle-check.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { connectHost } from "../extensions/host.ts";
import {
  advisoryText,
  CHANGING_TOOLS,
  checkerModel,
  checkerThinking,
  checkRequest,
  parseVerdict,
  REQUEST_CHARS,
  RUN_HEAD_CHARS,
  RUN_TAIL_CHARS,
  runRequests,
  SETTLE_CHECK_SYSTEM_PROMPT,
  settleCheck,
  skipReason,
} from "../extensions/settle-check.ts";

type Messages = Parameters<typeof skipReason>[0]["messages"];

const USAGE = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 } };
const user = (text: string) => ({ role: "user", content: text, timestamp: 1 });
const assistant = (content: unknown[], stopReason = "stop") => ({
  role: "assistant",
  content,
  api: "x",
  provider: "acme",
  model: "m1",
  usage: USAGE,
  stopReason,
  timestamp: 1,
});
const call = (name: string, args: Record<string, unknown> = {}) => ({ type: "toolCall", id: `c-${name}`, name, arguments: args });
const result = (name: string, text: string) => ({
  role: "toolResult",
  toolCallId: `c-${name}`,
  toolName: name,
  content: [{ type: "text", text }],
  isError: false,
  timestamp: 1,
});
const say = (text: string) => ({ type: "text", text });

/** A run that edited a file and says it is done. */
const EDITED = [
  user("Rename foo to bar in every caller"),
  assistant([call("edit", { path: "a.ts" })]),
  result("edit", "edited a.ts"),
  assistant([say("Done: every caller now uses bar.")]),
] as unknown as Messages;

test("verdicts: strict first line, at most four points, anything else reads as ok", () => {
  assert.deepEqual(parseVerdict("VERDICT: ok"), { verdict: "ok" });
  assert.deepEqual(parseVerdict("VERDICT: concern\n- only a.ts of 3 callers changed (grep listed b.ts, c.ts)\n- no test ran after the edit"), {
    verdict: "concern",
    points: ["only a.ts of 3 callers changed (grep listed b.ts, c.ts)", "no test ran after the edit"],
  });
  // Markdown around the verdict, blank lines before it, numbered or starred points.
  assert.deepEqual(parseVerdict("\n\n**VERDICT: Blocker**\n1. tests failed: 2 failing\n* stub left in parse()"), {
    verdict: "blocker",
    points: ["tests failed: 2 failing", "stub left in parse()"],
  });
  const many = parseVerdict(`VERDICT: concern\n${["a", "b", "c", "d", "e", "f"].map((p) => `- ${p}`).join("\n")}`);
  assert.equal(many.verdict === "concern" && many.points.length, 4);
  const long = parseVerdict(`VERDICT: concern\n- ${"x".repeat(1000)}`);
  assert.ok(long.verdict === "concern" && long.points[0]!.length <= 400 && long.points[0]!.endsWith("…"));
  // Garbage, prose, a verdict not on the first line, a concern with nothing to act on: ok.
  for (const garbage of [
    "",
    "   ",
    "Looks fine to me.",
    "I think VERDICT: concern\n- x",
    "Here is my review\nVERDICT: blocker\n- x",
    "VERDICT: maybe\n- x",
    "VERDICT: concern",
    "VERDICT: concern\nno bullet here",
  ]) {
    assert.deepEqual(parseVerdict(garbage), { verdict: "ok" }, JSON.stringify(garbage));
  }
});

test("skip rules: only a completed run that changed something and closes with text is checked", () => {
  const requests = ["Rename foo to bar in every caller"];
  const base = { outcome: "completed" as const, requests };
  assert.equal(skipReason({ ...base, messages: EDITED }), undefined);
  assert.equal(skipReason({ ...base, outcome: "aborted", messages: EDITED }), "aborted");
  assert.equal(skipReason({ ...base, outcome: "error", messages: EDITED }), "error");
  assert.equal(skipReason({ ...base, requests: [], messages: EDITED }), "no request");
  // Ended by a tool that ends the turn: a parked question, a secret asked for, a closing line.
  const parked = [
    ...EDITED.slice(0, 3),
    assistant([call("ask_user")], "toolUse"),
    result("ask_user", '{"status":"awaiting_owner_response"}'),
  ] as unknown as Messages;
  assert.equal(skipReason({ ...base, messages: parked }), "ended by a tool");
  assert.equal(skipReason({ ...base, messages: [...EDITED.slice(0, 3), assistant([say("half")], "length")] as unknown as Messages }), "ended with length");
  assert.equal(
    skipReason({ ...base, messages: [...EDITED.slice(0, 3), assistant([{ type: "thinking", thinking: "hm" }])] as unknown as Messages }),
    "no closing reply",
  );
  // A question answered from reading needs no check.
  const readOnly = [
    user("Where is foo defined?"),
    assistant([call("read", { path: "a.ts" }), call("grep")]),
    result("read", "x"),
    assistant([say("In a.ts.")]),
  ] as unknown as Messages;
  assert.equal(skipReason({ ...base, messages: readOnly }), "changed nothing");
  for (const tool of ["write", "bash", "codemode", "start_job", "run_with_secrets", "machine_bash", "machine_edit", "machine_write", "machine_copy"]) {
    assert.ok(CHANGING_TOOLS.has(tool), tool);
    const run = [user("x"), assistant([call(tool)]), result(tool, "ok"), assistant([say("Done.")])] as unknown as Messages;
    assert.equal(skipReason({ ...base, messages: run }), undefined, tool);
  }
});

test("the person's words of a run: the wake or prompt, what they sent meanwhile, without command markers", () => {
  const messages = [user("<!--gooko:cmd k1-->Fix the build"), assistant([say("ok")]), user("also the lint")] as unknown as Messages;
  assert.deepEqual(runRequests(messages), ["Fix the build", "also the lint"]);
  assert.deepEqual(runRequests([] as unknown as Messages, " [Gooko notes] job finished "), ["[Gooko notes] job finished"]);
});

test("the request: the person's words and the run, start and end kept within the budgets, the cut said", () => {
  const short = checkRequest(["Rename foo to bar in every caller"], EDITED);
  assert.match(short, /<request>\nRename foo to bar in every caller\n<\/request>/);
  assert.match(short, /\[Assistant tool calls\]: edit\(path="a\.ts"\)/);
  assert.match(short, /Done: every caller now uses bar\./);
  assert.doesNotMatch(short, /cut/);

  // A long run: its first and last parts, and the closing reply, which is in the last part.
  const filler = Array.from({ length: 60 }, (_, i) => [assistant([call("bash", { command: `step ${i}` })]), result("bash", `${i} `.repeat(900))]).flat();
  const long = [user("Do it all"), ...filler, assistant([say("All green, done.")])] as unknown as Messages;
  const request = checkRequest(["Do it all", "y".repeat(REQUEST_CHARS * 2)], long);
  assert.ok(request.length < REQUEST_CHARS + RUN_HEAD_CHARS + RUN_TAIL_CHARS + 1_000, `${request.length}`);
  assert.match(request, /\[… \d+ characters of the run cut here …\]/);
  assert.match(request, /its middle was cut where marked/);
  assert.match(request, /\[… the rest of the request was cut …\]/);
  assert.match(request, /\[User\]: Do it all/);
  assert.match(request, /All green, done\./);
  assert.ok(request.indexOf("All green, done.") > request.indexOf("characters of the run cut here"));
  // The checker is told what to look for and how to answer.
  assert.match(SETTLE_CHECK_SYSTEM_PROMPT, /^VERDICT: ok \| concern \| blocker$/m);
});

test("the request: a long tool result keeps its end, where a test run says how it went", () => {
  const output = `${"ok 1 - a case\n".repeat(600)}# tests 600\n# pass 599\n# fail 1\nCommand exited with code 1`;
  const run = [
    user("Fix it and make the tests pass"),
    assistant([call("edit", { path: "a.ts" })]),
    result("edit", "ok"),
    assistant([call("bash", { command: "node --test" })]),
    result("bash", output),
    assistant([say("Fixed, the tests pass.")]),
  ] as unknown as Messages;
  const request = checkRequest(["Fix it and make the tests pass"], run);
  assert.match(request, /# fail 1\nCommand exited with code 1/);
  assert.match(request, /\[… \d+ characters left out …\]/);
  assert.ok(request.length < 4_000, `${request.length}`);
});

test("what the session is told: each point, that it is a check and not its person, to weigh them and reply as usual", () => {
  const text = advisoryText(["only a.ts of 3 callers changed", "no test ran after the edit"]);
  assert.match(text, /^\[Gooko settle check\]/);
  assert.match(text, /\n- only a\.ts of 3 callers changed\n- no test ran after the edit\n/);
  assert.match(text, /not a message from your person/);
  assert.match(text, /Weigh each point/);
  assert.match(text, /closing reply as usual/);
});

test("the checker's model: the setting's when it is signed in, else the session's own; thinking low unless set", () => {
  const own = { provider: "acme", id: "m1", reasoning: true } as never;
  const cheap = { provider: "acme", id: "small", reasoning: false } as never;
  const registry = {
    find: (provider: string, id: string) =>
      provider === "acme" && id === "small" ? cheap : provider === "other" && id === "x" ? ({ provider, id } as never) : undefined,
    getAvailable: () => [own, cheap],
    hasConfiguredAuth: (model: { provider: string }) => model.provider === "acme",
  };
  assert.equal(checkerModel(registry, own, undefined).model, own);
  assert.equal(checkerModel(registry, own, "acme/small").model, cheap);
  // Not signed in, or not there: the session's own, with why.
  const unsigned = checkerModel(registry, own, "other/x");
  assert.equal(unsigned.model, own);
  assert.match(unsigned.note ?? "", /not authenticated/);
  assert.equal(checkerModel(registry, own, "acme/gone").model, own);
  assert.equal(checkerModel(registry, undefined, undefined).model, undefined);

  assert.equal(checkerThinking({ reasoning: true }, undefined), "low");
  assert.equal(checkerThinking({ reasoning: true }, "high"), "high");
  assert.equal(checkerThinking({ reasoning: true }, "nonsense"), "low");
  assert.equal(checkerThinking({ reasoning: false }, "high"), "off");
});

/** The extension's handlers on a stand-in for Pi: events in, what it returned and appended out. */
function harness(config: unknown, answer: { text?: string; stopReason?: string; throws?: boolean }) {
  const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  const usage: unknown[] = [];
  const notes: string[] = [];
  connectHost({ ask: async () => undefined, log: (line) => notes.push(line) });
  const asked: unknown[] = [];
  let hostCalls = 0;
  const pi = {
    on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
    appendUsage: (record: unknown) => usage.push(record),
  } as unknown as ExtensionAPI;
  const host = async <T>(method: string): Promise<T | undefined> => {
    assert.equal(method, "settle_check");
    hostCalls += 1;
    return config as T;
  };
  settleCheck(pi, host);
  const model = { provider: "acme", id: "m1", reasoning: true };
  const ctx = {
    model,
    signal: undefined,
    modelRegistry: {
      find: () => undefined,
      getAvailable: () => [model],
      hasConfiguredAuth: () => true,
      streamSimple: (_model: unknown, context: unknown, options: unknown) => {
        asked.push({ context, options });
        return {
          result: async () => {
            if (answer.throws) throw new Error("socket hang up");
            return {
              ...assistant([say(answer.text ?? "")], answer.stopReason ?? "stop"),
              errorMessage: answer.stopReason === "error" ? "overloaded" : undefined,
            };
          },
        };
      },
    },
  };
  const emit = async (name: string, event: Record<string, unknown>) => {
    let last: unknown;
    for (const handler of handlers.get(name) ?? []) last = await handler(event, ctx);
    return last;
  };
  const run = async (messages: Messages, outcome = "completed") => {
    await emit("before_agent_start", { messageType: "user", prompt: "x" });
    for (const message of messages) await emit("message_end", { message });
    return settle(outcome);
  };
  const settle = (outcome = "completed") =>
    emit("agent_before_settle", { outcome, entries: [{ type: "custom", customType: "earlier" }], continue: false, context: { canContinue: true } });
  return { run, settle, emit, usage, notes, asked, hostCalls: () => hostCalls };
}

test("a concern: one hidden message after what other handlers proposed, continue, its cost recorded, and never twice a run", async () => {
  const h = harness({ enabled: true }, { text: "VERDICT: concern\n- only a.ts of 3 callers changed" });
  const proposal = (await h.run(EDITED)) as {
    entries: { type: string; customType?: string; display?: boolean; content?: string; details?: unknown }[];
    continue: boolean;
  };
  assert.equal(proposal.continue, true);
  assert.equal(proposal.entries.length, 2);
  assert.equal(proposal.entries[0]!.customType, "earlier");
  const added = proposal.entries[1]!;
  assert.equal(added.type, "custom_message");
  assert.equal(added.customType, "gooko-settle-check");
  assert.equal(added.display, false);
  assert.match(added.content ?? "", /- only a\.ts of 3 callers changed/);
  assert.deepEqual(added.details, { verdict: "concern", points: ["only a.ts of 3 callers changed"], model: "acme/m1" });
  assert.deepEqual(h.usage, [{ kind: "settle-check", provider: "acme", model: "m1", usage: USAGE }]);
  // One request, uncached, no tools, its own routing id, low thinking.
  const [request] = h.asked as { context: { systemPrompt: string; tools?: unknown }; options: Record<string, unknown> }[];
  assert.equal(request!.context.systemPrompt.startsWith("You read one finished run"), true);
  assert.equal(request!.context.tools, undefined);
  assert.equal(request!.options.cacheRetention, "none");
  assert.equal(request!.options.reasoning, "low");
  assert.equal(typeof request!.options.sessionId, "string");

  // The settle after its own continuation: no second check, no host call.
  for (const message of [assistant([say("Fixed b.ts and c.ts too.")])]) await h.emit("message_end", { message });
  assert.equal(await h.settle(), undefined);
  assert.equal(h.asked.length, 1);
  assert.equal(h.hostCalls(), 1);
  // The next run is checked again.
  await h.run(EDITED);
  assert.equal(h.asked.length, 2);
});

test("ok, off, skipped or failed: nothing added, the session settles as it would have", async () => {
  const ok = harness({ enabled: true }, { text: "VERDICT: ok" });
  assert.equal(await ok.run(EDITED), undefined);
  assert.equal(ok.usage.length, 1, "an ok still cost a request");

  for (const config of [{ enabled: false }, null, undefined, { error: "unknown method" }]) {
    const off = harness(config, { text: "VERDICT: blocker\n- x" });
    assert.equal(await off.run(EDITED), undefined);
    assert.equal(off.asked.length, 0, JSON.stringify(config));
  }

  // Skipped runs do not even ask the server.
  const skipped = harness({ enabled: true }, { text: "VERDICT: blocker\n- x" });
  const readOnly = [user("Where?"), assistant([call("read")]), result("read", "x"), assistant([say("Here.")])] as unknown as Messages;
  assert.equal(await skipped.run(readOnly), undefined);
  assert.equal(await skipped.run(EDITED, "error"), undefined);
  assert.equal(skipped.hostCalls(), 0);

  // A failed request or garbage fails open; a failure is reported to the server log.
  const garbage = harness({ enabled: true }, { text: "Looks good overall, but consider renaming." });
  assert.equal(await garbage.run(EDITED), undefined);
  assert.deepEqual(garbage.notes, []);
  const failed = harness({ enabled: true }, { stopReason: "error" });
  assert.equal(await failed.run(EDITED), undefined);
  assert.deepEqual(failed.notes, ["settle-check-failed overloaded"]);
  const threw = harness({ enabled: true }, { throws: true });
  assert.equal(await threw.run(EDITED), undefined);
  assert.deepEqual(threw.notes, ["settle-check-failed socket hang up"]);
  const timedOut = harness({ enabled: true }, { stopReason: "aborted" });
  assert.equal(await timedOut.run(EDITED), undefined);
  assert.match(timedOut.notes[0] ?? "", /^settle-check-failed no answer within \d+ s$/);
});
