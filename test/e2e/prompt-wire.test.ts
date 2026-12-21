// What each kind of conversation sends its model, read off the wire (test/e2e/prompt-lab.ts): every part Gooko means
// to give it is there, once, and nothing a conversation goes through makes the next request miss the prompt cache: a
// turn, a tool call, tools found by search, a new Pi process, a changed profile or memory, an MCP server added, a
// compaction. A change to the launch prompt, the bridge's sections or the MCP loadout that drops a part or rewrites
// the head of the request fails here.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { saveUserContext } from "../../src/assistant.ts";
import { saveMcpServer } from "../../src/mcp/config.ts";
import { personalMcp, writeEffectiveMcp } from "../../src/mcp/layers.ts";
import { personGookoDir } from "../../src/people.ts";
import { firstChange, type WireRequest } from "../fixtures/mock-anthropic.ts";
import { LAB_MCP, type PromptLab, promptLab } from "./prompt-lab.ts";

type Block = { type: string; text?: string; tool?: { name?: string; definition?: { name?: string } } };
type Message = { role: string; content: string | Block[] };

const systemOf = (request: WireRequest) => (request.body.system as Block[]).map((block) => block.text ?? "").join("\n");
const toolsOf = (request: WireRequest) => ((request.body.tools ?? []) as { name: string }[]).map((tool) => tool.name);
const messagesOf = (request: WireRequest) => request.body.messages as Message[];
const blocksOf = (message: Message): Block[] => (typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content);
/** What the conversation carries after its system prompt, whoever said it: texts as they are, tool calls and results as JSON. */
const saidIn = (request: WireRequest) =>
  messagesOf(request)
    .flatMap(blocksOf)
    .map((block) => (block.type === "text" ? (block.text ?? "") : JSON.stringify(block)))
    .join("\n");
const times = (haystack: string, needle: string) => haystack.split(needle).length - 1;
const marked = (request: WireRequest) => request.blocks.filter((block) => block.ttl);

/** Each marker is in the system prompt exactly as often as given (0: a part this kind of conversation is not given). */
function carries(request: WireRequest, expected: Record<string, number>): void {
  const system = systemOf(request);
  for (const [marker, count] of Object.entries(expected)) assert.equal(times(system, marker), count, `${marker} in the system prompt`);
}

/** `next` begins with all of `previous` and reads from the cache everything `previous` left there. */
function readsAllOf(previous: WireRequest, next: WireRequest, what: string): void {
  assert.equal(firstChange(previous, next), undefined, `${what}: the request no longer begins with the one before it`);
  assert.ok(
    next.cache.read >= previous.cache.read + previous.cache.write,
    `${what}: read ${next.cache.read} of the ${previous.cache.read + previous.cache.write} cached`,
  );
}

/** Markers within the API's limit of four, all with one lifetime. */
function cacheMarkers(request: WireRequest, ttl: "1h" | "5m"): void {
  const ttls = marked(request).map((block) => block.ttl);
  assert.ok(ttls.length >= 3 && ttls.length <= 4, `${ttls.length} cache markers`);
  assert.deepEqual([...new Set(ttls)], [ttl]);
}

const inlineTools = (request: WireRequest, type: "tool_addition" | "tool_removal") =>
  messagesOf(request)
    .flatMap(blocksOf)
    .flatMap((block) => (block.type === type ? [block.tool?.definition?.name ?? block.tool?.name ?? ""] : []));

let lab: PromptLab;
before(async () => {
  lab = await promptLab("wire");
});
after(async () => {
  await lab?.close();
});

test("prompt wire: the main conversation is given every part once, and nothing it goes through misses the cache", { timeout: 240_000 }, async () => {
  const [first] = await lab.say(lab.main, "hello there");
  assert.ok(first);
  carries(first, {
    "LAB-SOUL-MD": 1,
    "LAB-HOME-AGENTS-MD": 1,
    "LAB-USER-MD": 1,
    "LAB-MEMORY-TITLE": 1,
    // A memory's lines and a skill's body are read when needed.
    "LAB-MEMORY-BODY": 0,
    "LAB-SKILL-BODY": 0,
    "LAB-SKILL-DESC own": 1,
    "LAB-SKILL-DESC shared": 1,
    // A repository's and a project's skills belong to the sessions there.
    "LAB-SKILL-DESC repository": 0,
    "LAB-SKILL-DESC project": 0,
    "LAB-ASSISTANT-DESC": 1,
    "LAB-MCP-DESC shared": 1,
    "LAB-MCP-DESC deferred": 1,
    "LAB-MCP-DESC codemode": 1,
    "LAB-PROJECT-INSTRUCTIONS": 0,
  });
  const system = systemOf(first);
  for (const section of ["<soul>", "<skills>", "<gooko-person>", "<gooko-memory>", "<gooko-projects>", "<gooko-assistants>"]) {
    assert.equal(times(system, `\n${section}\n`), 1, `${section} once`);
  }
  assert.match(system, /Lab project/, "the project is listed");

  const tools = toolsOf(first);
  assert.equal(new Set(tools).size, tools.length, "no tool is declared twice");
  for (const tool of [
    "read",
    "bash",
    "create_session",
    "send_to_assistant",
    "save_user_context",
    "save_schedule",
    "save_skill",
    "recall_history",
    "tool_search",
    "subagent",
  ]) {
    assert.ok(tools.includes(tool), `${tool} is declared`);
  }
  // A server loaded directly has its tools declared; one searched for has none until a search finds them.
  assert.deepEqual(
    tools.filter((tool) => tool.startsWith("mcp__")),
    ["mcp__labdirect__labdirect_tool_1", "mcp__labdirect__labdirect_tool_2"],
  );
  assert.equal(times(JSON.stringify(first.body.tools), "LAB-MCP-TOOL labdirect"), 2);
  assert.equal(times(JSON.stringify(first.body), "LAB-MCP-TOOL labdeferred"), 0);

  // The first turn ends with where and when it is asked, the person's words stay as they were typed.
  const said = saidIn(first);
  assert.equal(times(said, "hello there"), 1);
  assert.equal(times(said, "[Gooko client context]"), 1);
  assert.match(said, /Lab Mac/);
  assert.equal(first.cache.read, 0);
  cacheMarkers(first, "1h");

  let last = first;
  const next = async (what: string, message: string) => {
    const requests = await lab.say(lab.main, message);
    assert.ok(requests.length > 0, what);
    for (const request of requests) {
      readsAllOf(last, request, what);
      cacheMarkers(request, "1h");
      assert.equal(systemOf(request), system, `${what}: the system prompt is the one the conversation began with`);
      assert.deepEqual(toolsOf(request), tools, `${what}: the declared tools are the ones it began with`);
      last = request;
    }
    return requests;
  };

  const [second] = await next("a second turn", "second message");
  assert.equal(times(saidIn(second!), "[Gooko client context]"), 1, "told once where it is asked from");

  const memory = join(personGookoDir(lab.home, lab.owner), "memory", "travel.md");
  const reading = await next("a tool call", `read it [TOOLJSON:read:${JSON.stringify({ path: memory })}]`);
  assert.equal(reading.length, 2);
  assert.match(saidIn(reading[1]!), /LAB-MEMORY-BODY/, "the memory's lines arrive when it is read");

  // Tools found by search join the conversation where it stands, not the declared tools.
  const searching = await next("a tool search", `find them [TOOLJSON:tool_search:${JSON.stringify({ query: "labdeferred tool marker" })}]`);
  const found = inlineTools(searching.at(-1)!, "tool_addition");
  assert.ok(found.length > 0 && found.length <= 5, `a search loads a few tools, not a server's dozen: ${found.join(", ")}`);
  assert.ok(
    found.every((tool) => /^mcp__lab(deferred|shared)__/.test(tool)),
    found.join(", "),
  );
  const mine = found.find((tool) => tool.startsWith("mcp__labdeferred__"));
  assert.ok(mine, found.join(", "));
  const calling = await next("a found tool", `call it [TOOLJSON:${mine}:{}]`);
  assert.match(saidIn(calling.at(-1)!), /LAB-MCP-RESULT labdeferred/);

  await lab.restart(lab.main);
  await next("a new Pi process", "after a restart");

  // A changed profile and a new memory are said after what is cached, not written into it.
  saveUserContext(lab.home, lab.owner, "# Alice\n\nLAB-USER-MD Alice writes Go and likes short answers.\nLAB-PROFILE-CHANGED She moved to Lisbon.\n");
  writeFileSync(join(personGookoDir(lab.home, lab.owner), "memory", "work.md"), "# LAB-MEMORY-ADDED work\n\n- a line\n");
  const [changed] = await next("a changed profile", "after the profile changed");
  assert.equal(times(saidIn(changed!), "LAB-PROFILE-CHANGED"), 1);
  assert.equal(times(saidIn(changed!), "LAB-MEMORY-ADDED"), 1);
  const [settled] = await next("the turn after", "and once more");
  assert.equal(times(saidIn(settled!), "LAB-PROFILE-CHANGED"), 1, "a change is said once");
  await lab.restart(lab.main);
  const [restarted] = await next("a new Pi process after the change", "after another restart");
  assert.equal(times(saidIn(restarted!), "LAB-PROFILE-CHANGED"), 1, "and not again by the next process");

  // A server added in Settings reaches a conversation under way the same way.
  saveMcpServer(personalMcp(lab.home, lab.owner), {
    name: "labnew",
    transport: "stdio",
    command: process.execPath,
    args: [LAB_MCP],
    env: { LAB_MCP_NAME: "labnew" },
    exposure: "direct",
    description: "LAB-MCP-DESC new",
  });
  writeEffectiveMcp(lab.home, lab.owner);
  await lab.restart(lab.main);
  const [added] = await next("an MCP server added", "after a server was added");
  assert.deepEqual(
    inlineTools(added!, "tool_addition").filter((tool) => tool.includes("labnew")),
    ["mcp__labnew__labnew_tool_1", "mcp__labnew__labnew_tool_2"],
  );

  // That was the tenth message: a memory capture reads what was said. It is given the words and no tool to go looking.
  const isCapture = (request: WireRequest) => systemOf(request).includes("background memory notes");
  await lab.api.until(() => lab.api.requests.some(isCapture), "the memory capture's request");
  await lab.quiet();
  const capture = lab.api.requests.find(isCapture)!;
  assert.deepEqual(toolsOf(capture), []);
  assert.doesNotMatch(systemOf(capture), /Scratch files|<skills>|LAB-USER-MD|LAB-SOUL-MD/);
  assert.match(saidIn(capture), /Alice: hello there/);
  assert.match(saidIn(capture), /memory\/travel\.md — LAB-MEMORY-TITLE/);
});

test("prompt wire: an assistant is given its own role and soul, and its person's profile", { timeout: 120_000 }, async () => {
  const nova = lab.store.listConversations().find((row) => row.kind === "assistant");
  assert.ok(nova);
  const [first] = await lab.say(nova.id, "hello Nova");
  assert.ok(first);
  carries(first, {
    "LAB-NOVA-SOUL-MD": 1,
    "LAB-ASSISTANT-DESC": 1,
    "LAB-USER-MD": 1,
    "LAB-SKILL-DESC own": 1,
    "LAB-SKILL-DESC shared": 1,
    "LAB-MCP-DESC codemode": 1,
    // Gooko's own soul, notes and memory are not another assistant's.
    "LAB-SOUL-MD": 0,
    "LAB-HOME-AGENTS-MD": 0,
    "LAB-MEMORY-TITLE": 0,
  });
  const tools = toolsOf(first);
  assert.ok(tools.includes("request_update"));
  assert.ok(!tools.includes("save_user_context"), "only Gooko keeps the profile");
  cacheMarkers(first, "1h");
  const [second] = await lab.say(nova.id, "second message");
  readsAllOf(first, second!, "a second turn");
});

test("prompt wire: a session is given the project, the repository and its person, and reads its cache after a restart", { timeout: 120_000 }, async () => {
  const id = lab.gooko.createSession({ userId: lab.owner, project: lab.project, title: "Lab session", origin: "owner" });
  for (let i = 0; i < 150 && lab.store.conversation(id)?.status !== "ready"; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(lab.store.conversation(id)?.status, "ready");

  const [first] = await lab.say(id, "hello session");
  assert.ok(first);
  carries(first, {
    "LAB-PROJECT-INSTRUCTIONS": 1,
    "LAB-REPO-AGENTS-MD": 1,
    "LAB-USER-MD": 1,
    "LAB-SKILL-DESC own": 1,
    "LAB-SKILL-DESC shared": 1,
    "LAB-SKILL-DESC repository": 1,
    "LAB-SKILL-DESC project": 1,
    "LAB-SKILL-BODY": 0,
    "LAB-MCP-DESC codemode": 1,
    // An assistant's soul, notes and memory stay with it.
    "LAB-SOUL-MD": 0,
    "LAB-HOME-AGENTS-MD": 0,
    "LAB-MEMORY-TITLE": 0,
  });
  const tools = toolsOf(first);
  assert.equal(new Set(tools).size, tools.length);
  for (const tool of ["read", "bash", "edit", "get_project", "update_project", "note_project", "subagent"])
    assert.ok(tools.includes(tool), `${tool} is declared`);
  for (const tool of ["create_session", "save_user_context", "save_schedule"]) assert.ok(!tools.includes(tool), `${tool} is not a session's`);
  // A session is not kept warm for an hour: the short lifetime costs less to write.
  cacheMarkers(first, "5m");

  const [second] = await lab.say(id, "second message");
  readsAllOf(first, second!, "a second turn");
  await lab.restart(id);
  const [restarted] = await lab.say(id, "after a restart");
  readsAllOf(second!, restarted!, "a new Pi process");
  assert.equal(systemOf(restarted!), systemOf(first));
});

test("prompt wire: work handed on arrives with its brief, and a routine run with its own rules", { timeout: 180_000 }, async () => {
  /** The first request since `from` of the conversation whose system prompt has `words`. */
  const requestOf = async (from: number, words: string) => {
    const find = () => lab.api.requests.slice(from).find((request) => systemOf(request).includes(words));
    await lab.api.until(() => find() !== undefined, `a request of the conversation told "${words}"`);
    await lab.quiet();
    return find()!;
  };

  // A session Gooko opens: the brief, and under it what the person said, word for word.
  let from = lab.api.requests.length;
  const open = { project: lab.project, title: "Delegated work", message: "LAB-BRIEF do the delegated thing", task: "new" };
  await lab.say(lab.main, `LAB-PERSON-WORDS please open one [TOOLJSON:create_session:${JSON.stringify(open)}]`);
  const session = await requestOf(from, "LAB-PROJECT-INSTRUCTIONS");
  carries(session, { "LAB-PROJECT-INSTRUCTIONS": 1, "LAB-REPO-AGENTS-MD": 1, "LAB-USER-MD": 1, "LAB-SKILL-DESC repository": 1 });
  assert.match(saidIn(session), /^LAB-BRIEF do the delegated thing$/m);
  assert.match(saidIn(session), /^> LAB-PERSON-WORDS please open one/m, "the person's own words come along, quoted");
  cacheMarkers(session, "5m");

  // A routine, saved and run by hand.
  from = lab.api.requests.length;
  const routine = { id: "lab-routine", name: "Lab routine", kind: "manual", prompt: "LAB-ROUTINE-PROMPT check the thing", project: lab.project };
  await lab.say(lab.main, `save it [TOOLJSON:save_schedule:${JSON.stringify(routine)}]`);
  await lab.say(lab.main, `run it [TOOLJSON:run_schedule:${JSON.stringify({ id: "lab-routine" })}]`);
  const run = await requestOf(from, "scheduled background routine");
  carries(run, {
    "LAB-SOUL-MD": 1,
    "LAB-USER-MD": 1,
    "LAB-MEMORY-TITLE": 1,
    "LAB-PROJECT-INSTRUCTIONS": 1,
    "LAB-REPO-AGENTS-MD": 1,
    "LAB-SKILL-DESC own": 1,
    "LAB-SKILL-DESC shared": 1,
    "LAB-SKILL-DESC project": 1,
    // MCP servers are off for routines unless the server's scope says otherwise.
    "LAB-MCP-DESC": 0,
  });
  assert.equal(times(saidIn(run), "LAB-ROUTINE-PROMPT"), 1);
  const tools = toolsOf(run);
  assert.ok(tools.includes("report_routine_issue"));
  assert.ok(!tools.some((tool) => tool.startsWith("mcp__") || tool === "create_session"), tools.join(", "));
  cacheMarkers(run, "5m");
});

test("prompt wire: after a compaction the tools and the system prompt are still read from the cache", { timeout: 240_000 }, async () => {
  const own = await promptLab("wire-compaction", { mcp: false });
  try {
    // The summary request is recognized by its instructions; anything else is answered as scripted.
    own.api.reply = (body) =>
      JSON.stringify(body.system ?? "").includes("context checkpoint")
        ? "## Open\n- LAB-CHECKPOINT nothing open\n\n## Recent\n(none)\n\n## Standing\n(none)\n\n## Reference\n(none)\n\n## To remember\n- (none)"
        : undefined;
    const [first] = await own.say(own.main, "hello there");
    assert.ok(first);
    const head = (request: WireRequest) => request.blocks.filter((block) => block.part !== "messages").reduce((sum, block) => sum + block.chars, 0);
    for (let i = 0; i < 6; i += 1) await own.say(own.main, `filler ${i} ${"lorem ipsum dolor sit amet ".repeat(1500)}`);
    // The answer reports a context near the model's window: Gooko's long-term memory compacts once the turn is over.
    own.api.inflateNext = 450_000;
    await own.say(own.main, "this one makes it long");
    await own.quiet();
    const summary = own.api.requests.find((request) => systemOf(request).includes("context checkpoint"));
    assert.ok(summary, "the conversation was compacted");

    const [after] = await own.say(own.main, "after the compaction");
    assert.ok(after);
    assert.equal(times(saidIn(after), "LAB-CHECKPOINT"), 1, "the summary stands where the old turns were");
    assert.equal(times(saidIn(after), "filler 0"), 0);
    assert.equal(systemOf(after), systemOf(first));
    assert.deepEqual(toolsOf(after), toolsOf(first));
    assert.ok(after.cache.read >= head(first), `read ${after.cache.read} of a head of ${head(first)}`);
    const [later] = await own.say(own.main, "and the turn after");
    readsAllOf(after, later!, "the turn after a compaction");
  } finally {
    await own.close();
  }
});

test("prompt wire: with a Claude subscription's key the request stays within the four cache markers", { timeout: 120_000 }, async () => {
  // Pi tells such a key by how it begins, and then sends what Claude Code would: one more system block, marked too.
  const own = await promptLab("wire-subscription", { apiKey: ["sk", "ant", "oat01", "lab"].join("-") });
  try {
    const [first] = await own.say(own.main, "hello there");
    assert.ok(first);
    assert.equal((first.body.system as Block[]).length, 2);
    carries(first, { "LAB-SOUL-MD": 1, "LAB-USER-MD": 1, "LAB-MEMORY-TITLE": 1, "LAB-SKILL-DESC own": 1, "LAB-MCP-DESC codemode": 1 });
    assert.equal(marked(first).length, 4);
    // The turn that adds the most: tools found by a search, which are marked where they join.
    const requests = await own.say(own.main, `find them [TOOLJSON:tool_search:${JSON.stringify({ query: "labdeferred tool marker" })}]`);
    assert.equal(requests.length, 2);
    let last = first;
    for (const request of requests) {
      readsAllOf(last, request, "a tool search");
      cacheMarkers(request, "1h");
      last = request;
    }
    assert.ok(inlineTools(last, "tool_addition").length > 0);
  } finally {
    await own.close();
  }
});
