import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { setupSubagent } from "../extensions/subagent/index.ts";
import { clampThinkingLevel, reasoningOptionFor, resolveSubagentModel } from "../extensions/subagent/models.ts";
import { buildFallbackTranscript } from "../extensions/subagent/output.ts";
import type { MultiUserPrivacy } from "../extensions/subagent/paths.ts";
import { ConcurrencySemaphore, runSubagent } from "../extensions/subagent/runner.ts";
import { buildSubagentToolPool, MCP_DIRECT_LIMIT } from "../extensions/subagent/tools.ts";
import { projectEntry } from "../src/entry-projection.ts";
import { contextTokens } from "../src/memory/recall.ts";
import { Store } from "../src/store.ts";

type FakeModel = NonNullable<ExtensionToolContext["model"]>;
type StreamResult = Awaited<ReturnType<ReturnType<ExtensionToolContext["modelRegistry"]["streamSimple"]>["result"]>>;

function makeModel(overrides: Partial<FakeModel> & { provider: string; id: string }): FakeModel {
  return {
    api: "anthropic-messages",
    name: overrides.id,
    reasoning: true,
    input: ["text", "image"],
    cost: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
    contextWindow: 200_000,
    maxTokens: 8192,
    ...overrides,
  } as FakeModel;
}

function makeUsage(input: number, output: number, costTotal = 0.01): StreamResult["usage"] {
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: { input: costTotal / 2, output: costTotal / 2, cacheRead: 0, cacheWrite: 0, total: costTotal },
  };
}

function makeAssistantReply(params: {
  model: FakeModel;
  content: StreamResult["content"];
  stopReason?: StreamResult["stopReason"];
  usage?: StreamResult["usage"];
  errorMessage?: string;
}): StreamResult {
  return {
    role: "assistant",
    content: params.content,
    api: params.model.api,
    provider: params.model.provider,
    model: params.model.id,
    usage: params.usage ?? makeUsage(100, 50),
    stopReason: params.stopReason ?? "stop",
    ...(params.errorMessage ? { errorMessage: params.errorMessage } : {}),
    timestamp: Date.now(),
  };
}

function makeFakeRegistry(
  models: readonly FakeModel[],
  onStream: (
    model: FakeModel,
    context: Parameters<ExtensionToolContext["modelRegistry"]["streamSimple"]>[1],
    options: Parameters<ExtensionToolContext["modelRegistry"]["streamSimple"]>[2],
  ) => Promise<StreamResult>,
  authenticated?: ReadonlySet<string>,
) {
  const isAuthed = (m: FakeModel) => (authenticated ? authenticated.has(`${m.provider}/${m.id}`) : true);
  return {
    getAvailable: () => models.filter(isAuthed),
    find: (provider: string, id: string) => models.find((m) => m.provider === provider && m.id === id),
    hasConfiguredAuth: (m: FakeModel) => isAuthed(m),
    streamSimple: (
      model: FakeModel,
      context: Parameters<ExtensionToolContext["modelRegistry"]["streamSimple"]>[1],
      options?: Parameters<ExtensionToolContext["modelRegistry"]["streamSimple"]>[2],
    ) => ({
      result: () => onStream(model, context, options),
    }),
  } as unknown as ExtensionToolContext["modelRegistry"];
}

function makeFakePi(allTools: ReturnType<ExtensionAPI["getAllTools"]>): Pick<ExtensionAPI, "getAllTools"> {
  return { getAllTools: () => allTools };
}

test("the subagent tool waits for every MCP server, offers general and explore, and says when to use it", async () => {
  const registered: { name: string; reachesTools?: (input: unknown) => unknown; parameters: { properties: Record<string, unknown> }; description: string }[] =
    [];
  setupSubagent({ registerTool: (tool: (typeof registered)[number]) => registered.push(tool) } as unknown as ExtensionAPI);
  const [tool] = registered;
  assert.equal(tool?.name, "subagent");
  assert.equal(tool?.reachesTools?.({ task: "x" }), "all");
  assert.deepEqual(Object.keys(tool?.parameters.properties ?? {}).sort(), ["cwd", "label", "model", "task", "thinking", "type"]);
  assert.match(tool?.description ?? "", /only when your person explicitly asks/);
  assert.match(tool?.description ?? "", /never talks to your person/);
  // Where to find what `model` takes: a name it does not know returns the list.
  const model = tool?.parameters.properties.model as { description?: string } | undefined;
  assert.match(model?.description ?? "", /returns the list/);
  // Which conversations have it: test/bridge-methods.test.ts.
});

test("a general subagent runs its own bash and file tools in its directory, never through the conversation's queue", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-own-"));
  try {
    const parentCalls: string[] = [];
    const pool = buildSubagentToolPool({
      pi: makeFakePi([]),
      ctx: {
        tools: [
          { name: "bash", label: "bash", description: "Run shell", parameters: Type.Object({ command: Type.String() }) },
        ] as unknown as ExtensionToolContext["tools"],
        executeTool: async (name) => {
          parentCalls.push(name);
          throw new Error("the conversation's own tool was called");
        },
      },
      targetCwd: dir,
      type: "general",
    });
    const declared = pool.declaredTools().map((t) => t.name);
    for (const name of ["read", "grep", "find", "ls", "bash", "edit", "write"]) assert.ok(declared.includes(name), name);
    assert.equal(declared.filter((n) => n === "bash").length, 1, "the conversation's bash is not declared beside its own");

    const ran = await pool.execute("bash", { command: "printf 'made by bash' > made.txt && pwd" });
    assert.equal(ran.isError, false);
    assert.match(JSON.stringify(ran.content), new RegExp(realpathSync(dir).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")));
    assert.equal(readFileSync(join(dir, "made.txt"), "utf8"), "made by bash");

    const wrote = await pool.execute("write", { path: "notes.md", content: "first\n" });
    assert.equal(wrote.isError, false);
    const edited = await pool.execute("edit", { path: "notes.md", edits: [{ oldText: "first", newText: "second" }] });
    assert.equal(edited.isError, false, JSON.stringify(edited.content));
    assert.equal(readFileSync(join(dir, "notes.md"), "utf8"), "second\n");

    const failed = await pool.execute("bash", { command: "exit 3" });
    assert.equal(failed.isError, true);
    assert.deepEqual(parentCalls, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on a shared host the subagent is told whose folders are private (said, not enforced: docs/multi-user.md)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-privacy-"));
  try {
    const usersRoot = join(dir, "users");
    const aliceDir = join(usersRoot, "alice");
    mkdirSync(aliceDir, { recursive: true });
    const model = makeModel({ provider: "anthropic", id: "m" });
    const prompts: string[] = [];
    const registry = makeFakeRegistry([model], async (m, context) => {
      prompts.push(context.systemPrompt ?? "");
      return makeAssistantReply({ model: m, content: [{ type: "text", text: "done" }] });
    });
    const run = (privacy?: MultiUserPrivacy) =>
      runSubagent({
        pi: makeFakePi([]),
        ctx: { cwd: aliceDir, model, modelRegistry: registry, tools: [], executeTool: async () => assert.fail("no tools") },
        input: { label: "Look", task: "Look around" },
        semaphore: new ConcurrencySemaphore(4),
        privacy,
      });
    assert.equal((await run({ usersRoot, ownUserDir: aliceDir })).details.ok, true);
    assert.match(prompts[0] ?? "", /<privacy>/);
    assert.ok(prompts[0]?.includes(`${usersRoot}/`));
    // A working directory anywhere is accepted: the boundary is the prompt's, not a path check.
    const elsewhere = await runSubagent({
      pi: makeFakePi([]),
      ctx: { cwd: aliceDir, model, modelRegistry: registry, tools: [], executeTool: async () => assert.fail("no tools") },
      input: { label: "Look", task: "Look around", cwd: usersRoot },
      semaphore: new ConcurrencySemaphore(4),
      privacy: { usersRoot, ownUserDir: aliceDir },
    });
    assert.equal(elsewhere.details.ok, true);
    await run(undefined);
    assert.doesNotMatch(prompts.at(-1) ?? "", /<privacy>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("general gets every tool but the parent-only ones and MCP writes; explore keeps only what reads; both are checked again at execution", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-pool-"));
  try {
    const executedParentCalls: string[] = [];
    const safeSchema = Type.Object({ query: Type.String() });
    const badSchema = { type: "object", properties: { $filter: { type: "string" } } };

    const ctxTools = [
      { name: "bash", label: "bash", description: "Run shell", parameters: safeSchema },
      { name: "write", label: "write", description: "Write file", parameters: safeSchema },
      { name: "recall_history", label: "Recall history", description: "Search history", parameters: safeSchema },
      { name: "note_project", label: "Note project", description: "Note on a project", parameters: safeSchema },
      { name: "browser_call", label: "Browser", description: "Drive the browser", parameters: safeSchema },
      { name: "run_with_secrets", label: "Run with secrets", description: "Run with saved secrets", parameters: safeSchema },
      { name: "create_session", label: "Create session", description: "Open coding session", parameters: safeSchema },
      { name: "send_to_member", label: "Send to member", description: "Message a person", parameters: safeSchema },
      { name: "save_schedule", label: "Save routine", description: "Save a routine", parameters: safeSchema },
      { name: "ask_user", label: "Ask", description: "Ask the person", parameters: safeSchema },
      { name: "codemode", label: "Code mode", description: "Run a script over tools", parameters: safeSchema },
      { name: "tool_search", label: "Tool search", description: "Activate tools", parameters: safeSchema },
      { name: "subagent", label: "Subagent", description: "Run a subagent", parameters: safeSchema },
      { name: "web_lookup", label: "Web lookup", description: "Look something up", parameters: safeSchema },
      { name: "deploy_now", label: "Deploy", description: "Deploy", parameters: safeSchema },
      { name: "mcp__slack__search_messages", label: "slack/search_messages", description: "Search Slack", parameters: safeSchema },
      { name: "mcp__slack__send_message", label: "slack/send_message", description: "Post to Slack", parameters: safeSchema },
      // Truncated name where only `label` reveals the mutating suffix `delete_channel`.
      { name: "mcp__slack__very_long_prefix_deadbeef", label: "slack/very_long_prefix_delete_channel", description: "Delete", parameters: safeSchema },
      // Read-only name, but non-declarable `$filter` schema.
      { name: "mcp__slack__list_channels_bad", label: "slack/list_channels_bad", description: "List", parameters: badSchema },
      // Read-only name, but MCP annotation explicitly marks destructiveHint: true.
      { name: "mcp__slack__get_and_nuke", label: "slack/get_and_nuke", description: "Get", parameters: safeSchema },
    ] as unknown as ExtensionToolContext["tools"];

    const allMeta = [
      { name: "web_lookup", description: "Look something up", parameters: safeSchema, exposure: "direct", annotations: { readOnlyHint: true } },
      { name: "deploy_now", description: "Deploy", parameters: safeSchema, exposure: "direct" },
      { name: "mcp__slack__search_messages", description: "Search Slack", parameters: safeSchema, exposure: "codemode", annotations: { readOnlyHint: true } },
      { name: "mcp__slack__send_message", description: "Post to Slack", parameters: safeSchema, exposure: "codemode", annotations: { readOnlyHint: false } },
      { name: "mcp__slack__very_long_prefix_deadbeef", description: "Delete", parameters: safeSchema, exposure: "codemode" },
      { name: "mcp__slack__list_channels_bad", description: "List", parameters: badSchema, exposure: "codemode", annotations: { readOnlyHint: true } },
      { name: "mcp__slack__get_and_nuke", description: "Get", parameters: safeSchema, exposure: "codemode", annotations: { destructiveHint: true } },
    ] as unknown as ReturnType<ExtensionAPI["getAllTools"]>;

    const poolOf = (type: "general" | "explore") =>
      buildSubagentToolPool({
        pi: makeFakePi(allMeta),
        ctx: {
          tools: ctxTools,
          executeTool: async (name) => {
            executedParentCalls.push(name);
            return {
              toolCall: { type: "toolCall", id: "c/1", name, arguments: {} },
              result: { content: [{ type: "text", text: `ok:${name}` }], details: {} },
              isError: false,
            };
          },
        },
        targetCwd: dir,
        type,
      });

    // Neither type: what speaks for the conversation, writes outside this Mac, or uses what only the conversation may.
    const never = [
      "create_session",
      "send_to_member",
      "save_schedule",
      "note_project",
      "browser_call",
      "run_with_secrets",
      "ask_user",
      "codemode",
      "tool_search",
      "subagent",
      "mcp__slack__send_message",
      "mcp__slack__very_long_prefix_deadbeef",
      "mcp__slack__get_and_nuke",
      "mcp__slack__list_channels_bad",
    ];
    const general = poolOf("general");
    const generalNames = new Set(general.declaredTools().map((t) => t.name));
    for (const name of ["read", "bash", "edit", "write", "recall_history", "web_lookup", "deploy_now", "mcp__slack__search_messages"]) {
      assert.ok(generalNames.has(name), `general should have ${name}`);
    }
    for (const name of never) assert.equal(generalNames.has(name), false, `general must not have ${name}`);

    const explore = poolOf("explore");
    const exploreNames = new Set(explore.declaredTools().map((t) => t.name));
    for (const name of ["read", "grep", "find", "ls", "bash", "recall_history", "web_lookup", "mcp__slack__search_messages"]) {
      assert.ok(exploreNames.has(name), `explore should have ${name}`);
    }
    for (const name of [...never, "edit", "write", "deploy_now"]) {
      assert.equal(exploreNames.has(name), false, `explore must not have ${name}`);
    }

    // A call outside the pool is refused before reaching `ctx.executeTool`, whatever the model sends.
    for (const forbidden of ["edit", "write", "deploy_now", ...never]) {
      const blocked = await explore.execute(forbidden, { text: "pwned" });
      assert.equal(blocked.isError, true, `${forbidden} should be blocked in explore`);
    }
    for (const forbidden of never) {
      const blocked = await general.execute(forbidden, { text: "pwned" });
      assert.equal(blocked.isError, true, `${forbidden} should be blocked in general`);
    }
    assert.deepEqual(executedParentCalls, []);

    assert.equal((await explore.execute("mcp__slack__search_messages", { query: "release" })).isError, false);
    assert.equal((await general.execute("mcp__slack__search_messages", { query: "hello" })).isError, false);
    assert.equal((await general.execute("deploy_now", {})).isError, false);
    assert.deepEqual(executedParentCalls, ["mcp__slack__search_messages", "mcp__slack__search_messages", "deploy_now"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("private find_tools activates when the MCP count exceeds the threshold without touching parent tools", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-find-"));
  try {
    const schema = Type.Object({ q: Type.Optional(Type.String()) });
    const count = MCP_DIRECT_LIMIT + 5;
    const ctxTools = Array.from({ length: count }, (_, idx) => ({
      name: `mcp__slack__search_item_${idx}`,
      label: `slack/search_item_${idx}`,
      description: `Search Slack item ${idx}`,
      parameters: schema,
    })) as unknown as ExtensionToolContext["tools"];
    const allMeta = ctxTools.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
      exposure: "deferred",
      annotations: { readOnlyHint: true },
    })) as unknown as ReturnType<ExtensionAPI["getAllTools"]>;

    const pool = buildSubagentToolPool({
      pi: makeFakePi(allMeta),
      ctx: {
        tools: ctxTools,
        executeTool: async () => {
          throw new Error("should not call parent executeTool during find_tools");
        },
      },
      targetCwd: dir,
      type: "explore",
    });

    assert.equal(pool.usesFindTools, true);
    assert.equal(
      pool.declaredTools().some((t) => t.name === "find_tools"),
      true,
    );
    assert.equal(
      pool.declaredTools().some((t) => t.name.startsWith("mcp__")),
      false,
    );

    const found = await pool.execute("find_tools", { query: "item_3", limit: 3 });
    assert.equal(found.isError, false);
    assert.equal(
      pool.declaredTools().some((t) => t.name === "mcp__slack__search_item_3"),
      true,
    );
    // A server name filters too (with or without the mcp__ prefix).
    const byServer = await pool.execute("find_tools", { query: "item_7", server: "slack", limit: 1 });
    assert.match(JSON.stringify(byServer.content), /mcp__slack__search_item_7/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("model resolution and thinking clamping handle inheritance, overrides, auth checks, and off", () => {
  const sonnet = makeModel({ provider: "anthropic", id: "claude-sonnet-4-6", reasoning: true });
  const haiku = makeModel({ provider: "anthropic", id: "claude-haiku-4-5", reasoning: false });
  const flash = makeModel({ provider: "google", id: "gemini-2.5-flash", reasoning: true, thinkingLevelMap: { max: null } });
  const unauth = makeModel({ provider: "openai", id: "gpt-5.4-mini", reasoning: true });
  const reg = makeFakeRegistry(
    [sonnet, haiku, flash, unauth],
    async () => makeAssistantReply({ model: sonnet, content: [] }),
    new Set(["anthropic/claude-sonnet-4-6", "anthropic/claude-haiku-4-5", "google/gemini-2.5-flash"]),
  );

  assert.equal(resolveSubagentModel(reg, sonnet).ok, true);
  const byFull = resolveSubagentModel(reg, sonnet, "google/gemini-2.5-flash");
  assert.equal(byFull.ok && byFull.model.id, "gemini-2.5-flash");
  const byBare = resolveSubagentModel(reg, sonnet, "claude-haiku-4-5");
  assert.equal(byBare.ok && byBare.model.id, "claude-haiku-4-5");

  const unauthRes = resolveSubagentModel(reg, sonnet, "openai/gpt-5.4-mini");
  assert.equal(unauthRes.ok, false);
  if (!unauthRes.ok) assert.match(unauthRes.error, /google\/gemini-2\.5-flash/);

  assert.equal(clampThinkingLevel(haiku, "low"), "off");
  assert.equal(reasoningOptionFor("off"), undefined);
  assert.equal(clampThinkingLevel(flash, "max"), "high");
  assert.equal(reasoningOptionFor("low"), "low");
});

test("a model that refuses the request is named, with what to do: sign in again, wait, or pick from the list; never another provider unasked", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-model-error-"));
  try {
    const gemini = makeModel({ provider: "google-antigravity", id: "gemini-3-pro" });
    const opus = makeModel({ provider: "anthropic", id: "claude-opus-5-5" });
    const failWith = async (errorMessage: string) => {
      const registry = makeFakeRegistry([gemini, opus], async (m) => makeAssistantReply({ model: m, content: [], stopReason: "error", errorMessage }));
      const res = await runSubagent({
        pi: makeFakePi([]),
        ctx: { cwd: dir, model: opus, modelRegistry: registry, tools: [], executeTool: async () => ({ content: [] }) } as never,
        input: { label: "Review", task: "Review it", model: "google-antigravity/gemini-3-pro" },
        semaphore: new ConcurrencySemaphore(4),
      });
      assert.equal(res.isError, true);
      assert.equal(res.details.model, "google-antigravity/gemini-3-pro");
      return res.content[0]?.text ?? "";
    };
    // A sign-in that no longer works is still listed as available: the failure says whose it is to fix.
    const signedOut = await failWith("OpenAI Codex token refresh error: invalid_grant");
    assert.match(signedOut, /google-antigravity\/gemini-3-pro could not be used/);
    assert.match(signedOut, /sign in again \(Settings → Models & providers\)/);
    assert.match(signedOut, /Do not switch to another provider's model without asking your person/);
    assert.match(await failWith("429 rate_limit_exceeded"), /rate-limited: try again in a while/);
    // Refused outright: pick again from what has a sign-in here.
    assert.match(
      await failWith('404 {"type":"error","error":{"type":"not_found_error","message":"model: gemini-3-pro"}}'),
      /anthropic\/claude-opus-5-5, google-antigravity\/gemini-3-pro/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runSubagent reuses one sessionId, clamps non-vision images, triggers tools:[] wrap-up, and returns usage", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-run-"));
  try {
    const textOnlyModel = makeModel({ provider: "anthropic", id: "text-only", reasoning: false, input: ["text"] });
    const seenSessionIds = new Set<string>();
    const seenReasonings: unknown[] = [];
    const seenToolCounts: number[] = [];
    let sawImageBlockInMessages = false;
    let callIdx = 0;

    const registry = makeFakeRegistry([textOnlyModel], async (model, context, options) => {
      callIdx += 1;
      if (options?.sessionId) seenSessionIds.add(options.sessionId);
      seenReasonings.push(options?.reasoning);
      seenToolCounts.push(context.tools?.length ?? 0);
      for (const msg of context.messages) {
        if (Array.isArray(msg.content) && msg.content.some((b) => typeof b === "object" && b !== null && "type" in b && b.type === "image")) {
          sawImageBlockInMessages = true;
        }
      }
      if (callIdx === 1) {
        return makeAssistantReply({
          model,
          content: [{ type: "toolCall", id: "tc-1", name: "mcp__slack__search_messages", arguments: { query: "release" } }],
          stopReason: "toolUse",
          usage: makeUsage(400, 80, 0.02),
        });
      }
      return makeAssistantReply({
        model,
        content: [{ type: "text", text: "Release v2.1 shipped at 14:00 (https://slack.example.com/archives/C1/p1)." }],
        stopReason: "stop",
        usage: makeUsage(600, 120, 0.03),
      });
    });

    const schema = Type.Object({ query: Type.String() });
    const ctxTools = [
      { name: "mcp__slack__search_messages", label: "slack/search_messages", description: "Search Slack", parameters: schema },
    ] as unknown as ExtensionToolContext["tools"];
    const allMeta = [
      { name: "mcp__slack__search_messages", description: "Search Slack", parameters: schema, exposure: "codemode", annotations: { readOnlyHint: true } },
    ] as unknown as ReturnType<ExtensionAPI["getAllTools"]>;

    const updates: string[] = [];
    const result = await runSubagent({
      pi: makeFakePi(allMeta),
      ctx: {
        cwd: dir,
        model: textOnlyModel,
        modelRegistry: registry,
        tools: ctxTools,
        executeTool: async (name) => ({
          toolCall: { type: "toolCall", id: "p/1", name, arguments: { query: "release" } },
          result: {
            content: [
              { type: "text", text: "Found release post https://slack.example.com/archives/C1/p1" },
              { type: "image", data: "AAAA", mimeType: "image/png" },
            ],
            details: {},
          },
          isError: false,
        }),
      },
      input: { label: "Check Slack", task: "Check release status in Slack" },
      onUpdate: (partial) => updates.push(partial.content[0]?.text ?? ""),
      semaphore: new ConcurrencySemaphore(4),
      limits: { maxTurns: 1 },
    });

    assert.equal(result.isError, undefined);
    assert.equal(result.details.ok, true);
    assert.equal(result.details.stopReason, "turn_limit");
    assert.equal(result.details.turns, 2); // 1 tool turn + 1 tools:[] wrap-up turn
    assert.equal(seenSessionIds.size, 1);
    assert.deepEqual(seenReasonings, [undefined, undefined]);
    assert.equal(seenToolCounts[0]! > 0, true);
    // Wrap-up keeps tools declared so Anthropic/Bedrock accept prior toolCall/toolResult blocks and hit prompt cache.
    assert.equal(seenToolCounts[1], seenToolCounts[0]);
    assert.equal(sawImageBlockInMessages, false); // non-vision model stripped image block
    assert.equal(result.usage?.totalTokens, 1200);
    assert.equal(result.details.toolCalls.length, 1);
    assert.equal(result.details.toolCalls[0]?.name, "Slack · search messages");
    assert.equal(updates.length > 0, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("semaphore caps concurrency at 4 and honors AbortSignal while waiting", async () => {
  const sem = new ConcurrencySemaphore(2);
  let active = 0;
  let peak = 0;
  const runJob = async () => {
    const release = await sem.acquire();
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 25));
    active -= 1;
    release();
  };
  await Promise.all([runJob(), runJob(), runJob(), runJob()]);
  assert.equal(peak, 2);

  // Abort while queued
  const r1 = await sem.acquire();
  const r2 = await sem.acquire();
  const controller = new AbortController();
  const queued = sem.acquire(controller.signal);
  controller.abort();
  await assert.rejects(queued, /Aborted/);
  r1();
  r2();
});

test("Store records toolResult.usage without inflating contextTokens, and usage-report groups subagents", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-store-"));
  try {
    const dbFile = join(dir, "server", "app.sqlite");
    mkdirSync(join(dir, "server"), { recursive: true });
    const store = new Store(dbFile);
    store.upsertConversation({ id: "main_owner", kind: "main", cwd: dir, title: "Gooko", userId: "owner", ownerConversation: "main_owner" });
    const now = new Date().toISOString();
    const rawEntries: { id: string; [key: string]: unknown }[] = [
      {
        id: "e1",
        type: "message",
        timestamp: now,
        message: {
          role: "assistant",
          model: "claude-sonnet-4-6",
          content: [{ type: "toolCall", id: "call-1", name: "subagent", arguments: { label: "Slack", task: "Check" } }],
          usage: { input: 20_000, output: 200, cacheRead: 0, cacheWrite: 0, totalTokens: 20_200, cost: { total: 0.05 } },
        },
      },
      {
        id: "e2",
        type: "message",
        timestamp: now,
        message: {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "subagent",
          content: [{ type: "text", text: "Summary" }],
          details: { ok: true, label: "Slack", model: "google/gemini-2.5-flash", turns: 3, toolCalls: [] },
          usage: { input: 240_000, output: 1_000, cacheRead: 0, cacheWrite: 0, totalTokens: 241_000, cost: { total: 0.12 } },
        },
      },
    ];
    store.appendEntries("main_owner", rawEntries);

    // Store usage includes BOTH assistant (20,200) and subagent toolResult (241,000).
    const today = store.usageToday("owner");
    assert.equal(today.tokens, 261_200);
    assert.ok(Math.abs(today.cost - 0.17) < 1e-6);

    // `contextTokens()` MUST stay at the parent assistant's 20,200 (never inflated to 241,000 by subagent toolResult).
    const entries = store.entries("main_owner", 40);
    assert.equal(contextTokens(entries), 20_200);
    store.close();

    // `scripts/usage-report.mjs --json` reports subagents separately by details.model.
    const raw = execFileSync(process.execPath, ["scripts/usage-report.mjs", "--home", dir, "--json"], { encoding: "utf8" });
    const report = JSON.parse(raw) as {
      kinds: Record<string, { requests: number; contextTokens: number }>;
      subagents: Record<string, { runs: number; turns: number; input: number; output: number; cost: number }>;
    };
    assert.equal(report.kinds.main?.requests, 1);
    assert.equal(report.kinds.main?.contextTokens, 20_000);
    assert.equal(report.subagents["google/gemini-2.5-flash"]?.runs, 1);
    assert.equal(report.subagents["google/gemini-2.5-flash"]?.turns, 3);
    assert.equal(report.subagents["google/gemini-2.5-flash"]?.input, 240_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("projectEntry prefers subagent details.toolCalls for unified nestedCalls step trace", () => {
  const projected = projectEntry(
    {
      seq: 1,
      entryId: "tr-9",
      entry: {
        id: "tr-9",
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "call-9",
          toolName: "subagent",
          content: [{ type: "text", text: "done" }],
          details: {
            toolCalls: [
              { name: "grep", summary: "auth", status: "ok", durationMs: 12 },
              { name: "bash", summary: "git log -n 5", status: "ok", durationMs: 35 },
              { name: "mcp__slack__search_messages", summary: "release", status: "error", durationMs: 90, error: "rate limited" },
            ],
          },
          nestedCalls: {
            complete: true,
            calls: [{ id: "call-9/1", name: "mcp__slack__search_messages", status: "error" }],
          },
        },
      },
    },
    { longTerm: false },
  );
  assert.equal(projected.kind, "tool_result");
  const nested = projected.nestedCalls;
  assert.equal(nested?.calls.length, 3);
  assert.equal(nested?.calls[0]?.name, "grep");
  assert.equal(nested?.calls[0]?.summary, "auth");
  assert.equal(nested?.calls[2]?.error, "rate limited");
});

test("runSubagent stops tool calls and runs tools:[] wrap-up when context budget is reached", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-ctx-"));
  try {
    const model = makeModel({ provider: "anthropic", id: "claude-sonnet-4-6", contextWindow: 100_000 });
    const seenToolCounts: number[] = [];
    let callIdx = 0;
    const registry = makeFakeRegistry([model], async (m, context) => {
      callIdx += 1;
      seenToolCounts.push(context.tools?.length ?? 0);
      if (callIdx === 1) {
        return makeAssistantReply({
          model: m,
          content: [{ type: "toolCall", id: "tc-1", name: "ls", arguments: {} }],
          stopReason: "toolUse",
          usage: makeUsage(9_500, 100),
        });
      }
      return makeAssistantReply({
        model: m,
        content: [{ type: "text", text: "Wrapped up cleanly on context budget." }],
        stopReason: "stop",
        usage: makeUsage(10_000, 80),
      });
    });

    const result = await runSubagent({
      pi: makeFakePi([]),
      ctx: {
        cwd: dir,
        model,
        modelRegistry: registry,
        tools: [],
        executeTool: async () => {
          throw new Error("unexpected parent executeTool");
        },
      },
      input: { label: "List files", task: "Inspect directory" },
      semaphore: new ConcurrencySemaphore(4),
      limits: { maxTurns: 10, contextBudgetTokens: 8_000 },
    });

    assert.equal(result.details.ok, true);
    assert.equal(result.details.stopReason, "context_limit");
    assert.equal(result.details.turns, 2);
    assert.equal(seenToolCounts[0]! > 0, true);
    assert.equal(seenToolCounts[1], seenToolCounts[0]);
    assert.match(result.content[0]?.text ?? "", /Wrapped up cleanly/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runSubagent switches to tools:[] wrap-up on soft timeout instead of dumping raw noise", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-timeout-"));
  try {
    const model = makeModel({ provider: "anthropic", id: "claude-sonnet-4-6" });
    let callIdx = 0;
    const seenToolCounts: number[] = [];
    const registry = makeFakeRegistry([model], async (m, context) => {
      callIdx += 1;
      seenToolCounts.push(context.tools?.length ?? 0);
      if (callIdx === 1) {
        await new Promise((r) => setTimeout(r, 40));
        return makeAssistantReply({
          model: m,
          content: [{ type: "toolCall", id: "tc-1", name: "bash", arguments: { command: "sleep 5" } }],
          stopReason: "toolUse",
        });
      }
      return makeAssistantReply({
        model: m,
        content: [{ type: "text", text: "Concise timeout summary." }],
        stopReason: "stop",
      });
    });

    const started = Date.now();
    const result = await runSubagent({
      pi: makeFakePi([]),
      ctx: {
        cwd: dir,
        model,
        modelRegistry: registry,
        tools: [],
        executeTool: async () => {
          throw new Error("unexpected");
        },
      },
      input: { label: "Slow check", task: "Check slow repo" },
      semaphore: new ConcurrencySemaphore(4),
      limits: { maxTurns: 10, softTimeoutMs: 500, wrapUpTimeoutMs: 5_000 },
    });

    // The subagent's own bash is stopped at the deadline (sleep 5 would take far longer).
    assert.ok(Date.now() - started < 3_000);
    assert.equal(result.details.toolCalls[0]?.name, "bash");
    assert.equal(result.details.ok, true);
    assert.equal(result.details.stopReason, "soft_timeout");
    assert.equal(seenToolCounts[1], seenToolCounts[0]);
    // What the calling model reads says the run did not finish, and why, before the summary (it does not read `details`).
    assert.equal(
      result.content[0]?.text,
      "[Subagent not finished: it ran out of time (1 s). Below is its summary of what it found by then; what it did not get to is not covered.]\n\nConcise timeout summary.",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runSubagent falls back to serialized tool-free summary if model emits toolCall during wrap-up", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-fallback-"));
  try {
    const model = makeModel({ provider: "anthropic", id: "claude-sonnet-4-6" });
    let callIdx = 0;
    const seenToolCounts: number[] = [];
    const registry = makeFakeRegistry([model], async (m, context) => {
      callIdx += 1;
      seenToolCounts.push(context.tools?.length ?? 0);
      if (callIdx <= 2) {
        return makeAssistantReply({
          model: m,
          content: [{ type: "toolCall", id: `tc-${callIdx}`, name: "ls", arguments: {} }],
          stopReason: "toolUse",
        });
      }
      return makeAssistantReply({
        model: m,
        content: [{ type: "text", text: "Serialized fallback synthesis." }],
        stopReason: "stop",
      });
    });

    const result = await runSubagent({
      pi: makeFakePi([]),
      ctx: {
        cwd: dir,
        model,
        modelRegistry: registry,
        tools: [],
        executeTool: async () => {
          throw new Error("unexpected");
        },
      },
      input: { label: "Stubborn model", task: "Inspect folder" },
      semaphore: new ConcurrencySemaphore(4),
      limits: { maxTurns: 1 },
    });

    assert.equal(result.details.ok, true);
    assert.equal(result.details.stopReason, "turn_limit");
    assert.equal(seenToolCounts.length, 3);
    assert.equal(seenToolCounts[2], 0); // serialized fallback has zero tool_use blocks and omits tools
    assert.equal(
      result.content[0]?.text,
      "[Subagent not finished: it reached its limit of 1 turn. Below is its summary of what it found by then; what it did not get to is not covered.]\n\nSerialized fallback synthesis.",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ConcurrencySemaphore never exceeds limit across microtask release/acquire races", async () => {
  const sem = new ConcurrencySemaphore(2);
  let active = 0;
  let peak = 0;
  const jobs = Array.from({ length: 24 }, (_, idx) => async () => {
    const release = await sem.acquire();
    active += 1;
    peak = Math.max(peak, active);
    if (idx % 3 === 0) await Promise.resolve();
    else await new Promise((r) => setTimeout(r, 2));
    active -= 1;
    release();
  });
  await Promise.all(jobs.map((j) => j()));
  assert.equal(peak, 2);
  assert.equal(sem.hasAvailableSlot(), true);
});

test("a wrap-up that cannot answer hands back what was found, marked partial; the wrap-up thinks at low at most", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-partial-"));
  try {
    const model = makeModel({ provider: "anthropic", id: "claude-sonnet-4-6" });
    const seenReasonings: unknown[] = [];
    let callIdx = 0;
    const registry = makeFakeRegistry([model], async (m, _context, options) => {
      callIdx += 1;
      seenReasonings.push(options?.reasoning);
      if (callIdx === 1) {
        return makeAssistantReply({ model: m, content: [{ type: "toolCall", id: "tc-1", name: "lookup", arguments: { q: "x" } }], stopReason: "toolUse" });
      }
      // The wrap-up never answers in time: it ends when its own deadline aborts it.
      await new Promise<void>((resolve) => options?.signal?.addEventListener("abort", () => resolve(), { once: true }));
      return makeAssistantReply({ model: m, content: [], stopReason: "aborted" });
    });
    const schema = Type.Object({ q: Type.String() });
    const result = await runSubagent({
      pi: makeFakePi([]),
      ctx: {
        cwd: dir,
        model,
        modelRegistry: registry,
        tools: [{ name: "lookup", label: "Lookup", description: "Look up", parameters: schema }] as unknown as ExtensionToolContext["tools"],
        executeTool: async (name) => ({
          toolCall: { type: "toolCall", id: "p/1", name, arguments: {} },
          result: { content: [{ type: "text", text: "FOUND_IT: the release shipped on Tuesday" }], details: {} },
          isError: false,
        }),
      },
      input: { label: "Deep look", task: "ORIGINAL_TASK find the release day", thinking: "high" },
      semaphore: new ConcurrencySemaphore(4),
      limits: { maxTurns: 1, wrapUpTimeoutMs: 600 },
    });
    assert.equal(result.isError, undefined, "found work is never reported as a failure");
    assert.equal(result.details.ok, true);
    assert.equal(result.details.partial, true);
    assert.equal(result.details.stopReason, "turn_limit");
    const text = result.content[0]?.text ?? "";
    assert.match(text, /could not summarize/);
    assert.match(text, /FOUND_IT: the release shipped on Tuesday/);
    assert.match(text, /ORIGINAL_TASK/);
    // The work itself thinks as asked; the summary at low (deep thinking over a long context is what runs out of time).
    assert.deepEqual(seenReasonings, ["high", "low"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a wrap-up stopped by the person is an abort, a wrap-up that throws still gets the transcript, and low-or-less thinking stays", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-wrapflow-"));
  try {
    const model = makeModel({ provider: "anthropic", id: "claude-sonnet-4-6" });
    const schema = Type.Object({ q: Type.String() });
    const tools = [{ name: "lookup", label: "Lookup", description: "Look up", parameters: schema }] as unknown as ExtensionToolContext["tools"];
    const executeTool: ExtensionToolContext["executeTool"] = async (name) => ({
      toolCall: { type: "toolCall", id: "p/1", name, arguments: {} },
      result: { content: [{ type: "text", text: "FOUND" }], details: {} },
      isError: false,
    });
    const firstTurn = (m: FakeModel) =>
      makeAssistantReply({ model: m, content: [{ type: "toolCall", id: "tc-1", name: "lookup", arguments: { q: "x" } }], stopReason: "toolUse" });

    // 1. Stop pressed while the subagent summarizes: the run is aborted, not handed back as partial findings.
    const stop = new AbortController();
    let calls = 0;
    const stopped = await runSubagent({
      pi: makeFakePi([]),
      ctx: {
        cwd: dir,
        model,
        tools,
        executeTool,
        modelRegistry: makeFakeRegistry([model], async (m, _c, options) => {
          calls += 1;
          if (calls === 1) return firstTurn(m);
          setTimeout(() => stop.abort(), 10);
          await new Promise<void>((resolve) => options?.signal?.addEventListener("abort", () => resolve(), { once: true }));
          return makeAssistantReply({ model: m, content: [], stopReason: "aborted" });
        }),
      },
      input: { label: "Stop me", task: "Look" },
      signal: stop.signal,
      semaphore: new ConcurrencySemaphore(4),
      limits: { maxTurns: 1, wrapUpTimeoutMs: 5_000 },
    });
    assert.equal(stopped.isError, true);
    assert.equal(stopped.details.stopReason, "aborted");
    assert.equal(stopped.details.partial, undefined);

    // 2. The wrap-up with the whole context throws: the tool-free transcript summary still runs, at minimal thinking.
    const reasonings: unknown[] = [];
    let n = 0;
    const thrown = await runSubagent({
      pi: makeFakePi([]),
      ctx: {
        cwd: dir,
        model,
        tools,
        executeTool,
        modelRegistry: makeFakeRegistry([model], async (m, context, options) => {
          n += 1;
          reasonings.push(options?.reasoning);
          if (n === 1) return firstTurn(m);
          if (n === 2) throw new Error("socket hang up");
          assert.equal(context.tools?.length ?? 0, 0);
          return makeAssistantReply({ model: m, content: [{ type: "text", text: "Summary from the transcript." }] });
        }),
      },
      input: { label: "Throwing wrap-up", task: "Look", thinking: "minimal" },
      semaphore: new ConcurrencySemaphore(4),
      limits: { maxTurns: 1 },
    });
    assert.equal(thrown.details.ok, true);
    assert.equal(thrown.details.partial, undefined);
    assert.equal(
      thrown.content[0]?.text,
      "[Subagent not finished: it reached its limit of 1 turn. Below is its summary of what it found by then; what it did not get to is not covered.]\n\nSummary from the transcript.",
    );
    assert.deepEqual(reasonings, ["minimal", "minimal", "minimal"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("own tools take the arguments Pi repairs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-args-"));
  try {
    const pool = buildSubagentToolPool({
      pi: makeFakePi([]),
      ctx: {
        tools: [] as unknown as ExtensionToolContext["tools"],
        executeTool: async () => {
          throw new Error("no conversation tool here");
        },
      },
      targetCwd: dir,
      type: "general",
    });
    writeFileSync(join(dir, "a.txt"), "one two\n");
    // Some models send `edits` as a JSON string; Pi's own pipeline repairs that before the edit runs.
    const edited = await pool.execute("edit", { path: "a.txt", edits: JSON.stringify([{ oldText: "two", newText: "three" }]) });
    assert.equal(edited.isError, false, JSON.stringify(edited.content));
    assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "one three\n");
    // Legacy top-level oldText/newText too.
    assert.equal((await pool.execute("edit", { path: "a.txt", oldText: "one", newText: "zero" })).isError, false);
    assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "zero three\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runSubagent handles active abort, truncated length toolCall, wrap-up preamble+toolCall, transient retries, vision cap, and every MCP server", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-edge-"));
  try {
    const visionModel = makeModel({ provider: "anthropic", id: "claude-sonnet-4-6", input: ["text", "image"] });
    // A tool of the conversation's standing in for a slow lookup.
    const lookupTools = [
      { name: "lookup", label: "Lookup", description: "Look up", parameters: Type.Object({ q: Type.Optional(Type.String()) }) },
    ] as unknown as ExtensionToolContext["tools"];

    // 1. Active AbortSignal aborts in-flight tool and preserves accrued usage.
    const abortCtrl = new AbortController();
    let childToolAborted = false;
    let abortCallIdx = 0;
    const abortReg = makeFakeRegistry([visionModel], async (m) => {
      abortCallIdx += 1;
      if (abortCallIdx === 1) {
        return makeAssistantReply({
          model: m,
          content: [{ type: "toolCall", id: "tc-a", name: "lookup", arguments: {} }],
          stopReason: "toolUse",
          usage: {
            input: 300,
            output: 50,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0.01, output: 0.01, cacheRead: 0, cacheWrite: 0, total: 0.02 },
          },
        });
      }
      return makeAssistantReply({ model: m, content: [{ type: "text", text: "unreachable" }] });
    });
    const abortedRes = await runSubagent({
      pi: makeFakePi([]),
      ctx: {
        cwd: dir,
        model: visionModel,
        modelRegistry: abortReg,
        tools: lookupTools,
        executeTool: async (name, _args, opts) => {
          setTimeout(() => abortCtrl.abort(), 15);
          await new Promise((resolve) => {
            opts?.signal?.addEventListener(
              "abort",
              () => {
                childToolAborted = true;
                resolve(undefined);
              },
              { once: true },
            );
          });
          return { toolCall: { type: "toolCall", id: "p/1", name, arguments: {} }, result: { content: [], details: {} }, isError: true };
        },
      },
      input: { label: "Abort test", task: "Check" },
      signal: abortCtrl.signal,
      semaphore: new ConcurrencySemaphore(4),
    });
    assert.equal(childToolAborted, true);
    assert.equal(abortedRes.isError, true);
    assert.equal(abortedRes.details.stopReason, "aborted");
    // Also verifies `totalTokens: 0` fallback summed `input + output` = 350.
    assert.equal(abortedRes.usage?.totalTokens, 350);

    // 2. Truncated `stopReason: "length"` with toolCall does NOT execute the truncated tool.
    let executedTruncated = false;
    let truncCallIdx = 0;
    const truncReg = makeFakeRegistry([visionModel], async (m) => {
      truncCallIdx += 1;
      if (truncCallIdx === 1) {
        return makeAssistantReply({
          model: m,
          content: [{ type: "toolCall", id: "tc-trunc", name: "lookup", arguments: {} }],
          stopReason: "length",
        });
      }
      return makeAssistantReply({ model: m, content: [{ type: "text", text: "Recovered after truncation." }] });
    });
    const truncRes = await runSubagent({
      pi: makeFakePi([]),
      ctx: {
        cwd: dir,
        model: visionModel,
        modelRegistry: truncReg,
        tools: lookupTools,
        executeTool: async (name) => {
          executedTruncated = true;
          return { toolCall: { type: "toolCall", id: "p/1", name, arguments: {} }, result: { content: [], details: {} }, isError: false };
        },
      },
      input: { label: "Truncated call", task: "Check" },
      semaphore: new ConcurrencySemaphore(4),
    });
    assert.equal(executedTruncated, false);
    assert.equal(truncRes.details.ok, true);
    assert.equal(truncRes.content[0]?.text, "Recovered after truncation.");

    // 3. Wrap-up emits BOTH preamble text and toolCall -> triggers serialized fallback; fallback accepts `length`.
    let preIdx = 0;
    const preReg = makeFakeRegistry([visionModel], async (m) => {
      preIdx += 1;
      if (preIdx === 1) {
        return makeAssistantReply({
          model: m,
          content: [{ type: "toolCall", id: "tc-1", name: "ls", arguments: {} }],
          stopReason: "toolUse",
        });
      }
      if (preIdx === 2) {
        return makeAssistantReply({
          model: m,
          content: [
            { type: "text", text: "Let me check one more file first..." },
            { type: "toolCall", id: "tc-2", name: "ls", arguments: {} },
          ],
          stopReason: "toolUse",
        });
      }
      return makeAssistantReply({
        model: m,
        content: [{ type: "text", text: "Final serialized synthesis." }],
        stopReason: "length",
      });
    });
    const preRes = await runSubagent({
      pi: makeFakePi([]),
      ctx: {
        cwd: dir,
        model: visionModel,
        modelRegistry: preReg,
        tools: [],
        executeTool: async () => {
          throw new Error("unexpected");
        },
      },
      input: { label: "Preamble wrap-up", task: "Check" },
      semaphore: new ConcurrencySemaphore(4),
      limits: { maxTurns: 1 },
    });
    assert.equal(preIdx, 3);
    assert.equal(preRes.details.ok, true);
    assert.match(preRes.content[0]?.text ?? "", /Final serialized synthesis\./);

    // 4. Delegates retries/timeouts to pi-ai SDK (`maxRetries`, `maxRetryDelayMs`, `timeoutMs`) without double-retrying;
    //    when a mid-loop error happens AFTER collecting tool evidence, runs wrap-up synthesis instead of discarding findings.
    let seenStreamOpts: Parameters<ExtensionToolContext["modelRegistry"]["streamSimple"]>[2];
    let badCalls = 0;
    const badReg = makeFakeRegistry([visionModel], async (m, _ctx, opts) => {
      badCalls += 1;
      seenStreamOpts = opts;
      return makeAssistantReply({ model: m, content: [], stopReason: "error", errorMessage: "429 rate_limit_exceeded" });
    });
    const badRes = await runSubagent({
      pi: makeFakePi([]),
      ctx: {
        cwd: dir,
        model: visionModel,
        modelRegistry: badReg,
        tools: [],
        executeTool: async () => {
          throw new Error("x");
        },
      },
      input: { label: "No double retry", task: "Check" },
      semaphore: new ConcurrencySemaphore(4),
    });
    assert.equal(badCalls, 1); // No hand-rolled second retry layer.
    assert.equal(seenStreamOpts?.maxRetries, 1);
    assert.equal(seenStreamOpts?.maxRetryDelayMs, 5_000);
    assert.equal(typeof seenStreamOpts?.timeoutMs, "number");
    assert.equal(badRes.isError, true);

    let midErrCalls = 0;
    let midErrFallbackToolCount: number | undefined;
    const midErrReg = makeFakeRegistry([visionModel], async (m, context) => {
      midErrCalls += 1;
      if (midErrCalls === 1) {
        return makeAssistantReply({
          model: m,
          content: [{ type: "toolCall", id: "tc-keep", name: "ls", arguments: {} }],
          stopReason: "toolUse",
          usage: makeUsage(120, 30, 0.01),
        });
      }
      if (midErrCalls === 2) {
        return makeAssistantReply({ model: m, content: [], stopReason: "error", errorMessage: "context_length_exceeded", usage: makeUsage(150, 0, 0.01) });
      }
      midErrFallbackToolCount = context.tools?.length ?? 0;
      return makeAssistantReply({
        model: m,
        content: [{ type: "text", text: "Salvaged findings from turn 1 via compacted fallback." }],
        usage: makeUsage(200, 50, 0.02),
      });
    });
    const midErrRes = await runSubagent({
      pi: makeFakePi([]),
      ctx: {
        cwd: dir,
        model: visionModel,
        modelRegistry: midErrReg,
        tools: [],
        executeTool: async () => {
          throw new Error("x");
        },
      },
      input: { label: "Mid-loop error salvage", task: "Check folder" },
      semaphore: new ConcurrencySemaphore(4),
    });
    assert.equal(midErrCalls, 3);
    assert.equal(midErrFallbackToolCount, 0); // Skipped full-context retry and went straight to compacted tool-free transcript.
    assert.equal(midErrRes.details.ok, true);
    assert.equal(midErrRes.details.stopReason, "error");
    assert.match(midErrRes.content[0]?.text ?? "", /Salvaged findings/);

    // Normal wrap-up hitting an error (e.g. context overflow) also falls back to the compacted transcript.
    let wrapErrCalls = 0;
    const wrapErrReg = makeFakeRegistry([visionModel], async (m, context) => {
      wrapErrCalls += 1;
      if (wrapErrCalls === 1) {
        return makeAssistantReply({ model: m, content: [{ type: "toolCall", id: "tc-w", name: "ls", arguments: {} }], stopReason: "toolUse" });
      }
      if (wrapErrCalls === 2) {
        return makeAssistantReply({ model: m, content: [], stopReason: "error", errorMessage: "context_length_exceeded" });
      }
      assert.equal(context.tools?.length ?? 0, 0);
      return makeAssistantReply({ model: m, content: [{ type: "text", text: "Recovered wrap-up via compacted transcript." }] });
    });
    const wrapErrRes = await runSubagent({
      pi: makeFakePi([]),
      ctx: {
        cwd: dir,
        model: visionModel,
        modelRegistry: wrapErrReg,
        tools: [],
        executeTool: async () => {
          throw new Error("x");
        },
      },
      input: { label: "Wrap-up error fallback", task: "Check folder" },
      semaphore: new ConcurrencySemaphore(4),
      limits: { maxTurns: 1 },
    });
    assert.equal(wrapErrCalls, 3);
    assert.equal(wrapErrRes.details.ok, true);
    assert.match(wrapErrRes.content[0]?.text ?? "", /Recovered wrap-up/);

    // 4b. Unresponsive tool that ignores AbortSignal is still unblocked on soft timeout via `raceWithAbort`.
    let hungTurn = 0;
    const hungReg = makeFakeRegistry([visionModel], async (m) => {
      hungTurn += 1;
      if (hungTurn === 1) {
        return makeAssistantReply({
          model: m,
          content: [{ type: "toolCall", id: "tc-hang", name: "lookup", arguments: {} }],
          stopReason: "toolUse",
        });
      }
      return makeAssistantReply({ model: m, content: [{ type: "text", text: "Unblocked after hung tool." }] });
    });
    const hungStarted = Date.now();
    const hungRes = await runSubagent({
      pi: makeFakePi([]),
      ctx: {
        cwd: dir,
        model: visionModel,
        modelRegistry: hungReg,
        tools: lookupTools,
        // Deliberately ignores AbortSignal and never resolves on its own for 30s.
        executeTool: (name) =>
          new Promise((r) =>
            setTimeout(
              () => r({ toolCall: { type: "toolCall", id: "p/1", name, arguments: {} }, result: { content: [], details: {} }, isError: false }),
              30_000,
            ).unref?.(),
          ),
      },
      input: { label: "Hung tool race", task: "Check" },
      semaphore: new ConcurrencySemaphore(4),
      limits: { softTimeoutMs: 500, wrapUpTimeoutMs: 3_000 },
    });
    assert.ok(Date.now() - hungStarted < 2_500, "hung tool must not block past soft timeout");
    assert.equal(hungRes.details.ok, true);
    assert.equal(hungRes.details.stopReason, "soft_timeout");

    // 4c. `buildFallbackTranscript` preserves original task + newest (tail) findings past 48 KB.
    const bigMessages = [
      { role: "user", content: [{ type: "text", text: "ORIGINAL_TASK_MARKER" }], timestamp: 1 },
      ...Array.from({ length: 24 }, (_, idx) => ({
        role: "toolResult",
        toolCallId: `c-${idx}`,
        toolName: "read",
        content: [{ type: "text", text: `RESULT_${idx}_START\n${"x".repeat(15_000)}\nRESULT_${idx}_END` }],
        isError: false,
        timestamp: idx + 2,
      })),
    ] as Parameters<typeof buildFallbackTranscript>[0];
    const fallbackTranscript = buildFallbackTranscript(bigMessages);
    assert.match(fallbackTranscript, /ORIGINAL_TASK_MARKER/);
    assert.match(fallbackTranscript, /RESULT_23_START/);

    // 5. Vision model keeps 3 images and omits 4th; uncaught executeTool rejection preserves accrued usage; every MCP server is there.
    const schema = Type.Object({ q: Type.String() });
    const mcpTools = [
      { name: "mcp__slack__search", label: "slack/search", description: "Search Slack", parameters: schema },
      { name: "mcp__jira__search", label: "jira/search", description: "Search Jira", parameters: schema },
    ] as unknown as ExtensionToolContext["tools"];
    const mcpMeta = [
      { name: "mcp__slack__search", description: "Search Slack", parameters: schema, exposure: "codemode", annotations: { readOnlyHint: true } },
      { name: "mcp__jira__search", description: "Search Jira", parameters: schema, exposure: "codemode", annotations: { readOnlyHint: true } },
    ] as unknown as ReturnType<ExtensionAPI["getAllTools"]>;

    // Every MCP server the conversation reaches is the subagent's: no per-call server list to get wrong.
    const bothPool = buildSubagentToolPool({
      pi: makeFakePi(mcpMeta),
      ctx: {
        tools: mcpTools,
        executeTool: async () => {
          throw new Error("x");
        },
      },
      targetCwd: dir,
      type: "explore",
    });
    assert.deepEqual(
      bothPool
        .declaredTools()
        .map((t) => t.name)
        .filter((n) => n.startsWith("mcp__")),
      ["mcp__jira__search", "mcp__slack__search"],
    );

    let imgTurn = 0;
    let observedImagesInTurn2 = 0;
    const imgReg = makeFakeRegistry([visionModel], async (m, context) => {
      imgTurn += 1;
      if (imgTurn === 1) {
        return makeAssistantReply({
          model: m,
          content: [{ type: "toolCall", id: "tc-img", name: "mcp__slack__search", arguments: { q: "shots" } }],
          stopReason: "toolUse",
          usage: makeUsage(500, 50, 0.02),
        });
      }
      if (imgTurn === 2) {
        for (const msg of context.messages) {
          if (msg.role === "toolResult" && Array.isArray(msg.content)) {
            observedImagesInTurn2 += msg.content.filter((b) => typeof b === "object" && b !== null && "type" in b && b.type === "image").length;
          }
        }
        return makeAssistantReply({
          model: m,
          content: [{ type: "toolCall", id: "tc-throw", name: "mcp__slack__search", arguments: { q: "crash" } }],
          stopReason: "toolUse",
          usage: makeUsage(400, 40, 0.01),
        });
      }
      return makeAssistantReply({ model: m, content: [{ type: "text", text: "Handled tool throw cleanly." }], usage: makeUsage(300, 30, 0.01) });
    });
    let execCount = 0;
    const imgRes = await runSubagent({
      pi: makeFakePi(mcpMeta),
      ctx: {
        cwd: dir,
        model: visionModel,
        modelRegistry: imgReg,
        tools: mcpTools,
        executeTool: async (name) => {
          execCount += 1;
          if (execCount === 2) throw new Error("transport exploded");
          return {
            toolCall: { type: "toolCall", id: "p/1", name, arguments: {} },
            result: {
              content: [
                { type: "image", data: "A", mimeType: "image/png" },
                { type: "image", data: "B", mimeType: "image/png" },
                { type: "image", data: "C", mimeType: "image/png" },
                { type: "image", data: "D", mimeType: "image/png" },
              ],
              details: {},
            },
            isError: false,
          };
        },
      },
      input: { label: "Vision + throw", task: "Inspect screenshots" },
      semaphore: new ConcurrencySemaphore(4),
    });
    assert.equal(observedImagesInTurn2, 3);
    assert.equal(imgRes.details.ok, true);
    assert.equal(imgRes.usage?.totalTokens, 1320);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The text of every tool result the model was sent, by tool name, as of the call that reads them. */
function toolResultTexts(messages: Parameters<ExtensionToolContext["modelRegistry"]["streamSimple"]>[1]["messages"]): Map<string, string> {
  const out = new Map<string, string>();
  for (const msg of messages) {
    if (msg.role !== "toolResult") continue;
    const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
    out.set(msg.toolCallId, text);
  }
  return out;
}

test("a subagent's own bash and read results reach it as Pi bounded them: the end of a command's output and the way to read on survive; a bridged tool's huge result is still capped", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-bounds-"));
  try {
    writeFileSync(join(dir, "big.diff"), Array.from({ length: 3000 }, (_, i) => `diff line ${i + 1}`).join("\n"));
    const model = makeModel({ provider: "anthropic", id: "claude-sonnet-4-6" });
    let seen = new Map<string, string>();
    let callIdx = 0;
    const registry = makeFakeRegistry([model], async (m, context) => {
      callIdx += 1;
      if (callIdx === 1) {
        return makeAssistantReply({
          model: m,
          content: [
            { type: "toolCall", id: "short", name: "bash", arguments: { command: "seq 1 1500; echo 'FAIL: 3 tests failed'" } },
            { type: "toolCall", id: "long", name: "bash", arguments: { command: "seq 1 5000; echo 'FAIL: 4 tests failed'" } },
            { type: "toolCall", id: "read", name: "read", arguments: { path: "big.diff" } },
            { type: "toolCall", id: "dump", name: "dump", arguments: {} },
          ],
          stopReason: "toolUse",
        });
      }
      seen = toolResultTexts(context.messages);
      return makeAssistantReply({ model: m, content: [{ type: "text", text: "Read it all." }] });
    });
    const result = await runSubagent({
      pi: makeFakePi([]),
      ctx: {
        cwd: dir,
        model,
        modelRegistry: registry,
        tools: [{ name: "dump", label: "Dump", description: "Dump", parameters: Type.Object({}) }] as unknown as ExtensionToolContext["tools"],
        executeTool: async (name) => ({
          toolCall: { type: "toolCall", id: "p/1", name, arguments: {} },
          result: { content: [{ type: "text", text: `DUMP_START\n${"y".repeat(200_000)}\nDUMP_END` }], details: {} },
          isError: false,
        }),
      },
      input: { label: "Bounds", task: "Run the tests and review big.diff" },
      semaphore: new ConcurrencySemaphore(4),
    });
    assert.equal(result.content[0]?.text, "Read it all.");

    // Under Pi's own bound (2,000 lines, 50 KB) the whole output arrives, its last line included.
    const short = seen.get("short") ?? "";
    assert.match(short, /^1\n/);
    assert.match(short, /\n1500\nFAIL: 3 tests failed/);
    // Over it, Pi keeps the tail and says where the full output is.
    const long = seen.get("long") ?? "";
    assert.match(long, /FAIL: 4 tests failed/);
    assert.match(long, /\[Showing lines \d+-\d+ of \d+\. Full output: [^\]]+\]$/);
    // A long read ends where Pi stopped it and says how to continue.
    const read = seen.get("read") ?? "";
    assert.match(read, /diff line 2000\n/);
    assert.match(read, /Use offset=2001 to continue\.\]$/);
    // A tool of the conversation's has no bound of its own: the subagent's cap still applies.
    const dump = seen.get("dump") ?? "";
    assert.match(dump, /^DUMP_START/);
    assert.ok(Buffer.byteLength(dump) < 21 * 1024, `bridged result is ${Buffer.byteLength(dump)} bytes`);
    assert.match(dump, /\[Truncated: \d+ bytes omitted\]$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a final reply with no text or cut at the output limit is not handed back as the answer: the subagent is asked again, and a cut answer nothing replaced is marked", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-unfinished-"));
  try {
    const model = makeModel({ provider: "anthropic", id: "claude-sonnet-4-6" });
    const lookup = [
      { name: "lookup", label: "Lookup", description: "Look up", parameters: Type.Object({ q: Type.String() }) },
    ] as unknown as ExtensionToolContext["tools"];
    const executeTool: ExtensionToolContext["executeTool"] = async (name) => ({
      toolCall: { type: "toolCall", id: "p/1", name, arguments: {} },
      result: { content: [{ type: "text", text: "FOUND_IT: the release shipped on Tuesday" }], details: {} },
      isError: false,
    });
    const run = (finalReply: (m: FakeModel) => StreamResult, wrapUp: (m: FakeModel, prompt: string) => Promise<StreamResult>) => {
      let n = 0;
      return runSubagent({
        pi: makeFakePi([]),
        ctx: {
          cwd: dir,
          model,
          tools: lookup,
          executeTool,
          modelRegistry: makeFakeRegistry([model], async (m, context, options) => {
            n += 1;
            if (n === 1)
              return makeAssistantReply({
                model: m,
                content: [{ type: "toolCall", id: "tc-1", name: "lookup", arguments: { q: "x" } }],
                stopReason: "toolUse",
              });
            if (n === 2) return finalReply(m);
            const last = context.messages.at(-1);
            const prompt = last && Array.isArray(last.content) ? last.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("") : "";
            if (options?.signal?.aborted) return makeAssistantReply({ model: m, content: [], stopReason: "aborted" });
            return await wrapUp(m, prompt);
          }),
        },
        input: { label: "Look", task: "Find the release day" },
        semaphore: new ConcurrencySemaphore(4),
        limits: { wrapUpTimeoutMs: 600 },
      });
    };
    const summary = (m: FakeModel) => makeAssistantReply({ model: m, content: [{ type: "text", text: "Summary: shipped Tuesday." }] });

    // 1. Thinking ate the whole output budget: no text. Before, "(subagent produced no output)", completed.
    const wrapPrompts: string[] = [];
    const thinkingOnly = await run(
      (m) => makeAssistantReply({ model: m, content: [{ type: "thinking", thinking: "Long reasoning…" }], stopReason: "length" }),
      async (m, prompt) => {
        wrapPrompts.push(prompt);
        return summary(m);
      },
    );
    assert.equal(thinkingOnly.details.stopReason, "output_limit");
    assert.equal(thinkingOnly.details.partial, undefined);
    const [noticeLine, ...rest] = (thinkingOnly.content[0]?.text ?? "").split("\n");
    // The work was done and only the writing was cut: the second answer is said to be a second answer, not a partial run.
    assert.match(noticeLine ?? "", /^\[The subagent's first answer was cut off at the model's output limit;/);
    assert.doesNotMatch(noticeLine ?? "", /not finished/);
    assert.equal(rest.join("\n"), "\nSummary: shipped Tuesday.");
    assert.match(wrapPrompts[0] ?? "", /cut off at the output token limit/);

    // 2. A final reply with no text that ended normally.
    const empty = await run(
      (m) => makeAssistantReply({ model: m, content: [{ type: "thinking", thinking: "Done." }] }),
      async (m) => summary(m),
    );
    assert.equal(empty.details.stopReason, "no_output");
    assert.equal(empty.content[0]?.text, "Summary: shipped Tuesday.");

    // 3. A final answer cut mid-sentence, and the wrap-up cannot answer: the answer as far as it got, marked.
    const cut = await run(
      (m) => makeAssistantReply({ model: m, content: [{ type: "text", text: "Findings: 1) shipped Tuesday. 2) the sec" }], stopReason: "length" }),
      async (m) => makeAssistantReply({ model: m, content: [], stopReason: "error", errorMessage: "overloaded" }),
    );
    assert.equal(cut.details.stopReason, "output_limit");
    assert.equal(cut.details.partial, true);
    assert.match(
      cut.content[0]?.text ?? "",
      /^\[Subagent not finished: its final answer was cut off at the model's output limit[^\n]*overloaded[^\n]*\]\n\nFindings: 1\) shipped Tuesday\. 2\) the sec$/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an over-long final answer is cut, and the whole of it is saved in the conversation's scratch folder for the caller to read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-subagent-longfinal-"));
  const scratch = join(dir, "scratch");
  mkdirSync(scratch);
  try {
    const model = makeModel({ provider: "anthropic", id: "claude-sonnet-4-6" });
    const answer = Array.from({ length: 900 }, (_, i) => `finding ${i + 1}`).join("\n");
    const run = (scratchDir: string) =>
      runSubagent({
        pi: makeFakePi([]),
        ctx: {
          cwd: dir,
          model,
          tools: [],
          executeTool: async () => {
            throw new Error("unexpected");
          },
          modelRegistry: makeFakeRegistry([model], async (m) => makeAssistantReply({ model: m, content: [{ type: "text", text: answer }] })),
        },
        input: { label: "Long / answer", task: "List everything" },
        semaphore: new ConcurrencySemaphore(4),
        scratchDir,
      });

    const saved = await run(scratch);
    const text = saved.content[0]?.text ?? "";
    assert.match(text, /^finding 1\n/);
    assert.ok(!text.includes("finding 900"));
    const named = /The whole answer is in (\S+): read it from line (\d+) \(offset=\2\)\.\]$/.exec(text);
    assert.ok(named, text.slice(-300));
    assert.equal(join(named[1] ?? "", ".."), scratch);
    assert.equal(readFileSync(named[1] ?? "", "utf8"), answer);
    assert.equal(text.split("\n").at(Number(named[2]) - 2), `finding ${Number(named[2]) - 1}`, "the line it names follows the last one shown");

    // No scratch folder: the cut stays as it was.
    const unsaved = await run("");
    assert.match(unsaved.content[0]?.text ?? "", /\n\n\[Subagent output truncated: \d+ bytes omitted\]$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
