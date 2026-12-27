// MCP servers in a conversation: how each way of loading puts their tools before the model, what comes of a call, and
// servers that fail, change or ask for a sign-in while the conversation is open.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type SaveMcpInput, saveMcpServer } from "../../src/mcp/config.ts";
import { personalMcp, writeEffectiveMcp } from "../../src/mcp/layers.ts";
import type { McpExposure } from "../../src/protocol.ts";
import { LabMcpHttp } from "../fixtures/lab-mcp-http.ts";
import { addedTools, toolNames, type WireRequest } from "../fixtures/mock-anthropic.ts";
import { runs, started, waitingCall } from "./control.ts";
import { type Stage, scenario } from "./parity.ts";

const LAB_ODD = fileURLToPath(new URL("../fixtures/lab-mcp-odd.ts", import.meta.url));

// Set by hand: a probe would find a proxy of the computer running the tests.
for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) for (const key of [name, name.toLowerCase()]) delete process.env[key];

const say = (lab: Stage, id: string, message: string, times = 1) => lab.settles(id, () => lab.send(id, { type: "prompt", message }), times);
const call = (name: string, input: Record<string, unknown> = {}) => ({ name, input });
const mcp = (server: string, tool: string, query?: string) => call(`mcp__${server}__${tool}`, query === undefined ? {} : { query });
const search = (query: string, limit?: number) => call("tool_search", { query, ...(limit === undefined ? {} : { limit }) });
const script = (code: string) => call("codemode", { code });

/**
 * A server with the tools of lab-mcp-odd.ts. One whose tools are not declared takes a while to start: whether it is
 * there by the first request would be chance otherwise, and what the model is told of it depends on that.
 */
const oddServer = (name: string, exposure: McpExposure, more: Record<string, string> = {}): SaveMcpInput => ({
  name,
  transport: "stdio",
  command: process.execPath,
  args: [LAB_ODD],
  env: { LAB_MCP_NAME: name, ...(exposure === "direct" ? {} : { LAB_MCP_DELAY_MS: "1500" }), ...more },
  exposure,
  description: `LAB-MCP-DESC ${name}`,
});

/** The person's own servers, before their conversation starts. */
function servers(lab: Stage, ...inputs: SaveMcpInput[]): void {
  for (const input of inputs) saveMcpServer(personalMcp(lab.home, lab.owner), input);
  writeEffectiveMcp(lab.home, lab.owner);
}

/** The MCP tools a request puts before the model: declared with it, or added where the conversation stood. */
const mcpTools = (request: WireRequest | undefined) => {
  const own = (names: string[]) => names.filter((name) => name.startsWith("mcp__"));
  return { declared: request ? own(toolNames(request)) : [], added: request ? own(addedTools(request)) : [] };
};

scenario("mcp/direct", {}, async (lab) => {
  servers(lab, oddServer("labdirect", "direct"), oddServer("labdeferred", "deferred"));
  lab.plan(lab.main, [{ calls: [mcp("labdirect", "echo", "one")] }, { calls: [mcp("labdirect", "echo", "two")] }, { text: "Both answered." }]);
  await say(lab, lab.main, "ask the direct server");
  assert.ok(
    mcpTools(lab.requests(lab.main)[0]).declared.every((name) => name.startsWith("mcp__labdirect__")),
    "only the direct server's tools are declared",
  );
  lab.plan(lab.main, [{ calls: [mcp("labdirect", "no_such_tool"), mcp("labdeferred", "echo")] }, { text: "Neither is there." }]);
  await say(lab, lab.main, "ask for what is not declared");
});

scenario("mcp/deferred-by-search", {}, async (lab) => {
  servers(lab, oddServer("labdeferred", "deferred"), oddServer("labother", "deferred"));
  lab.plan(lab.main, [
    { calls: [search("labdeferred", 20)] },
    { calls: [search("labdeferred")] },
    { calls: [mcp("labdeferred", "echo", "found")] },
    { calls: [search("labother", 2)] },
    { calls: [search("nothing is called this zzz")] },
    { calls: [search("  ")] },
    { calls: [search("labother", 0)] },
    { text: "Searched." },
  ]);
  await say(lab, lab.main, "find tools");
  assert.equal(mcpTools(lab.requests(lab.main)[1]).added.length, 5, "a search loads a few tools at most");
  await say(lab, lab.main, "the turn after");
});

scenario("mcp/deferred-in-a-new-process", {}, async (lab) => {
  servers(lab, oddServer("labdeferred", "deferred"));
  lab.plan(lab.main, [{ calls: [search("labdeferred echo", 1)] }, { calls: [mcp("labdeferred", "echo", "found")] }, { text: "Found." }]);
  await say(lab, lab.main, "find it");
  await lab.restart(lab.main);
  // The server is not up yet when the model calls what an earlier process loaded. By the second turn it has had the
  // time, and the third searches again.
  lab.plan(lab.main, [{ calls: [mcp("labdeferred", "echo", "at once")] }, { calls: [call("bash", { command: "sleep 3" })] }, { text: "Waited." }]);
  await say(lab, lab.main, "after a restart");
  lab.plan(lab.main, [{ calls: [mcp("labdeferred", "echo", "later")] }, { text: "There." }]);
  await say(lab, lab.main, "and a turn later");
  lab.plan(lab.main, [{ calls: [search("labdeferred echo", 1)] }, { calls: [mcp("labdeferred", "echo", "searched again")] }, { text: "Back." }]);
  await say(lab, lab.main, "found again");
});

scenario("mcp/codemode", {}, async (lab) => {
  servers(lab, oddServer("labscript", "codemode"), oddServer("labdeferred", "deferred"));
  const three = "const all = await Promise.all([1, 2, 3].map((n) => tools.mcp__labscript__echo({ query: 'number ' + n }))); return all.length";
  lab.plan(lab.main, [
    { calls: [script('return await tools.mcp__labscript__echo({ query: "from a script" })')] },
    { calls: [script(three)] },
    { calls: [script("return await tools.mcp__labscript__no_such_tool({})")] },
    { calls: [script('return await tools.mcp__labdeferred__echo({ query: "deferred" })')] },
    { calls: [script('return await api("labscript")')] },
    { calls: [script("return (")] },
    { text: "Ran." },
  ]);
  await say(lab, lab.main, "write scripts");
  await say(lab, lab.main, "the turn after");
});

scenario("mcp/killed-in-a-script", {}, async (lab) => {
  servers(lab, oddServer("labscript", "codemode"));
  const held = waitingCall("held").input.command;
  const steps = [
    'const first = await tools.mcp__labscript__echo({ query: "before" });',
    `const held = await tools.bash({ command: ${JSON.stringify(held)} }).catch((error) => error.message);`,
    'const last = await tools.mcp__labscript__echo({ query: "after" });',
    "return [first.content[0].text, held, last.content[0].text]",
  ];
  lab.plan(lab.main, [{ calls: [script(steps.join("\n"))] }, { text: "All three." }]);
  await lab.settles(lab.main, async () => {
    await lab.send(lab.main, { type: "prompt", message: "a long script" });
    await started(lab, lab.main, "held");
    lab.host.kill(lab.main);
  });
  assert.equal(runs(lab, lab.main, "held"), 1);
  assert.equal(lab.requests(lab.main).length, 2, "the model hears of it when the script is over");
  await say(lab, lab.main, "the turn after");
});

scenario("mcp/kinds-of-answers", {}, async (lab) => {
  servers(lab, oddServer("labodd", "direct"), oddServer("labscript", "codemode"));
  lab.plan(lab.main, [
    ...["fails", "refuses", "image", "structured"].map((tool) => ({ calls: [mcp("labodd", tool)] })),
    { calls: [script("return await tools.mcp__labscript__structured({})")] },
    { calls: [script("return await tools.mcp__labscript__fails({})")] },
    { calls: [script("try { return await tools.mcp__labscript__refuses({}) } catch (error) { return 'caught: ' + error.message }")] },
    { text: "Seen." },
  ]);
  await say(lab, lab.main, "try each");
});

scenario("mcp/crash-and-return", {}, async (lab) => {
  servers(lab, oddServer("labodd", "direct"));
  lab.plan(lab.main, [
    { calls: [mcp("labodd", "echo", "before")] },
    { calls: [mcp("labodd", "crash")] },
    { calls: [mcp("labodd", "echo", "after")] },
    { text: "It came back." },
  ]);
  await say(lab, lab.main, "crash it");
});

scenario("mcp/slow-to-start", { without: ["live"] }, async (lab) => {
  servers(lab, oddServer("labdirect", "direct", { LAB_MCP_DELAY_MS: "1500" }), oddServer("labdeferred", "deferred"), oddServer("labscript", "codemode"));
  lab.plan(lab.main, [
    { calls: [search("labdeferred echo", 1), script('return await tools.mcp__labscript__echo({ query: "waited for" })')] },
    { calls: [mcp("labdirect", "echo", "there from the first message")] },
    { text: "All in time." },
  ]);
  await say(lab, lab.main, "straight away");
  assert.ok(mcpTools(lab.requests(lab.main)[0]).declared.includes("mcp__labdirect__echo"), "the first message waits for the tools it declares");
});

scenario("mcp/cannot-start", {}, async (lab) => {
  const blocked = join(lab.root, "blocked");
  writeFileSync(blocked, "");
  const gone = { transport: "stdio" as const, command: join(lab.root, "no-such-program") };
  servers(lab, oddServer("labdirect", "direct", { LAB_MCP_BLOCKED: blocked }), oddServer("labscript", "codemode", { LAB_MCP_BLOCKED: blocked }), {
    name: "labgone",
    exposure: "deferred",
    ...gone,
  });
  lab.plan(lab.main, [
    { calls: [mcp("labdirect", "echo", "nobody there")] },
    { calls: [script("return await tools.mcp__labscript__echo({})")] },
    { calls: [search("labgone")] },
    { text: "None of them." },
  ]);
  await say(lab, lab.main, "without its servers");
  lab.note("Settings' check", await lab.gooko.handle("mcp.probe", {}, "probe", lab.client));
  rmSync(blocked);
  await lab.restart(lab.main);
  lab.plan(lab.main, [{ calls: [mcp("labdirect", "echo", "back")] }, { text: "There." }]);
  await say(lab, lab.main, "once they can start");
});

scenario("mcp/changed-while-open", { without: ["live"] }, async (lab) => {
  const ask = (method: "mcp.save" | "mcp.setEnabled" | "mcp.delete", params: object) => lab.gooko.handle(method, { ...params }, method, lab.client);
  const last = () => mcpTools(lab.requests(lab.main).at(-1));
  await say(lab, lab.main, "without servers");
  // Added while a turn runs: the turn ends as it began, the next one has it.
  const held = Promise.withResolvers<void>();
  lab.plan(lab.main, [{ text: ["Working", " on it."], hold: held.promise, calls: [call("bash", { command: "echo working" })] }, { text: "Done." }]);
  await lab.settles(lab.main, async () => {
    await lab.send(lab.main, { type: "prompt", message: "a turn under way" });
    await lab.until(() => lab.seen(lab.main, "message_update") > 1, "the turn to be under way");
    await ask("mcp.save", oddServer("labodd", "direct"));
    held.resolve();
  });
  assert.deepEqual(last(), { declared: [], added: [] }, "the running turn goes on as it began");
  lab.plan(lab.main, [{ calls: [mcp("labodd", "echo", "added")] }, { text: "It works." }]);
  await say(lab, lab.main, "after it was added");
  await ask("mcp.setEnabled", { name: "labodd", enabled: false });
  lab.plan(lab.main, [{ calls: [mcp("labodd", "echo", "turned off")] }, { text: "It is off." }]);
  await say(lab, lab.main, "after it was turned off");
  await ask("mcp.setEnabled", { name: "labodd", enabled: true });
  await ask("mcp.save", { ...oddServer("labodd", "direct"), toolExposure: { echo: "hidden" } });
  lab.plan(lab.main, [{ calls: [mcp("labodd", "echo", "hidden"), mcp("labodd", "structured")] }, { text: "One of them." }]);
  await say(lab, lab.main, "on again, with a tool hidden");
  await ask("mcp.delete", { name: "labodd" });
  lab.plan(lab.main, [{ calls: [mcp("labodd", "structured")] }, { text: "It is gone." }]);
  await say(lab, lab.main, "after it was deleted");
});

type Login = { readonly loginId: string; readonly state: string; readonly authUrl?: string; readonly message: string };

/** The person signs in: the page would send their browser back to this address, which they paste. */
async function signInTo(lab: Stage, name: string): Promise<{ state: string; message: string }> {
  const login = (await lab.gooko.handle("mcp.login.start", { name }, "login", lab.client)) as Login;
  assert.ok(login.authUrl, `no page to sign in at: ${login.message}`);
  const page = new URL(login.authUrl);
  const back = new URL(page.searchParams.get("redirect_uri")!);
  back.searchParams.set("code", "lab-code");
  back.searchParams.set("state", page.searchParams.get("state") ?? "");
  const done = (await lab.gooko.handle("mcp.login.complete", { loginId: login.loginId, redirectUrl: back.href }, "complete", lab.client)) as Login;
  return { state: done.state, message: done.message };
}

scenario("mcp/sign-in-asked-by-a-saved-server", {}, async (lab) => {
  const server = (await new LabMcpHttp({ name: "labauth" }).start()).askForSignIn();
  try {
    const input = { name: "labauth", url: `${server.origin}/mcp`, exposure: "direct", resume: true };
    lab.plan(lab.main, [{ calls: [call("save_mcp_server", input)] }, { text: "Please sign in." }]);
    await say(lab, lab.main, "connect it");
    // Signed in, the conversation goes on by itself.
    lab.plan(lab.main, [{ calls: [mcp("labauth", "echo", "signed in")] }, { text: "It works now." }]);
    await lab.settles(lab.main, async () => lab.note("signing in", await signInTo(lab, "labauth")));
    server.revoked = true;
    server.expire();
    lab.plan(lab.main, [{ calls: [mcp("labauth", "echo", "no longer")] }, { text: "It asks again." }]);
    await say(lab, lab.main, "once the sign-in ended");
    await lab.gooko.handle("mcp.login.dismiss", { conversationId: lab.main, server: "labauth" }, "dismiss", lab.client);
  } finally {
    await server.close();
  }
});

scenario("mcp/sign-in-missing-from-the-start", {}, async (lab) => {
  const server = (await new LabMcpHttp({ name: "labauth" }).start()).askForSignIn();
  try {
    const url = `${server.origin}/mcp`;
    servers(
      lab,
      { name: "labauth", transport: "http", url, exposure: "direct" },
      { name: "labscript", transport: "http", url, exposure: "codemode" },
      { name: "labdeferred", transport: "http", url, exposure: "deferred" },
    );
    const id = await lab.session();
    lab.plan(id, [
      { calls: [mcp("labauth", "echo", "not signed in")] },
      { calls: [script("return await tools.mcp__labscript__echo({})")] },
      { calls: [search("labdeferred")] },
      { text: "Nothing works." },
    ]);
    await say(lab, id, "use them");
    lab.plan(lab.main, [{ calls: [call("list_mcp_servers", { probe: true })] }, { text: "They need a sign-in." }]);
    await say(lab, lab.main, "how are my servers");
    // The ones it goes to have a card: signed in there, it goes on by itself.
    lab.plan(lab.main, [{ calls: [mcp("labauth", "echo", "not yet")] }, { text: "Please sign in." }]);
    await say(lab, lab.main, "use one of them");
    lab.plan(lab.main, [{ calls: [mcp("labauth", "echo", "signed in")] }, { text: "It works now." }]);
    await lab.settles(lab.main, async () => lab.note("signing in", await signInTo(lab, "labauth")));
  } finally {
    await server.close();
  }
});

scenario("mcp/loaded-tools-after-compactions", { without: ["live", "requests", "entries"], timeout: 240_000 }, async (lab) => {
  servers(lab, oddServer("labdeferred", "deferred"));
  const { reply } = lab.api;
  const compact = async () => {
    await lab.compact(lab.main);
    lab.api.reply = reply;
  };
  const has = () => mcpTools(lab.requests(lab.main).at(-1));
  lab.plan(lab.main, [{ calls: [search("labdeferred", 3)] }, { calls: [mcp("labdeferred", "echo")] }, { text: "Loaded." }]);
  await say(lab, lab.main, "find tools");
  lab.note("loaded", has());
  await compact();
  await say(lab, lab.main, "after the first compaction");
  lab.note("after the first compaction", has());
  lab.plan(lab.main, [{ calls: [mcp("labdeferred", "echo")] }, { text: "Called." }]);
  await say(lab, lab.main, "use one of them");
  await compact();
  await say(lab, lab.main, "after the second compaction");
  lab.note("after the second, one of them used since the first", has());
  await compact();
  await say(lab, lab.main, "after the third compaction");
  lab.note("after the third", has());
  await lab.restart(lab.main);
  await say(lab, lab.main, "in a new process");
  lab.note("in a new process", has());
  lab.plan(lab.main, [{ calls: [search("labdeferred", 1)] }, { text: "Found again." }]);
  await say(lab, lab.main, "find one again");
  lab.note("found again", has());
});

scenario("mcp/who-has-which-server", { without: ["live", "requests", "entries"], timeout: 180_000 }, async (lab) => {
  servers(lab, oddServer("labplain", "direct"), oddServer("labmain", "direct"), oddServer("labwork", "direct"), oddServer("labruns", "direct"));
  const scopes = { labmain: [true, false, false], labwork: [false, true, false], labruns: [false, false, true] };
  for (const [name, [main, session, run]] of Object.entries(scopes))
    await lab.gooko.handle("mcp.save", { name, scopesOnly: true, scopes: { main, session, run } }, `scopes-${name}`, lab.client);
  // Sorted: they are declared in the order they came up, which is chance here.
  const serversOf = (request: WireRequest | undefined) => [...new Set(mcpTools(request).declared.map((name) => name.split("__")[1]))].sort();
  await say(lab, lab.main, "hello Gooko");
  const nova = lab.store.listConversations().find((row) => row.kind === "assistant")!.id;
  await say(lab, nova, "hello Nova");
  const id = await lab.session();
  await say(lab, id, "hello session");
  const routine = { id: "lab-routine", name: "Lab routine", kind: "manual", prompt: "check the thing", project: lab.project };
  lab.plan(lab.main, [{ calls: [call("schedules.save", routine)] }, { calls: [call("schedules.run", { id: "lab-routine" })] }, { text: "Started." }]);
  const run = await lab.started("run", () => say(lab, lab.main, "run a routine"));
  const has = {
    main: serversOf(lab.requests(lab.main)[0]),
    assistant: serversOf(lab.requests(nova)[0]),
    session: serversOf(lab.requests(id)[0]),
    run: serversOf(run),
  };
  assert.ok(!has.run.includes("labplain"), "a run has no server nobody gave it");
  lab.note("servers of", has);
});
