// What each kind of conversation sends its model, read off the wire (test/e2e/prompt-lab.ts): every part Gooko means
// to give it is there, once, and nothing a conversation goes through makes the next request miss the prompt cache: a
// turn, a tool call, tools found by search, a new Pi process, a changed profile or memory, an MCP server added, a
// compaction. A change to the launch prompt, the bridge's sections or the MCP loadout that drops a part or rewrites
// the head of the request fails here.
//
// What is asserted is what was planted (`LAB-…` markers, which the lab puts in each source) and how requests follow
// one another, not the wording of a prompt or the shape of a request: the first is free to change, the second is read
// in one place (test/fixtures/mock-anthropic.ts). A check that says "the lab no longer …" means the lab lost its grip
// on Pi or Gooko, not that either is wrong: mend the lab.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { saveUserContext } from "../../src/assistant.ts";
import { saveMcpServer } from "../../src/mcp/config.ts";
import { personalMcp, writeEffectiveMcp } from "../../src/mcp/layers.ts";
import { CAPTURE_BATCH_MESSAGES } from "../../src/memory/capture.ts";
import { personGookoDir } from "../../src/people.ts";
import { addedTools, conversationText, firstChange, systemText, toolNames, type WireRequest } from "../fixtures/mock-anthropic.ts";
import { LAB_MCP, type PromptLab, promptLab } from "./prompt-lab.ts";

const times = (haystack: string, needle: string) => haystack.split(needle).length - 1;

/** Each marker is in the system prompt exactly as often as given (0: a part this kind of conversation is not given). */
function carries(request: WireRequest, expected: Record<string, number>): void {
  const system = systemText(request);
  for (const [marker, count] of Object.entries(expected)) assert.equal(times(system, marker), count, `${marker} in the system prompt`);
}

/** The conversation has these tools and not those: the ones that tell its kind from the others. */
function hasTools(request: WireRequest, has: readonly string[], lacks: readonly string[] = []): void {
  const tools = toolNames(request);
  assert.equal(new Set(tools).size, tools.length, "no tool is declared twice");
  for (const tool of has) assert.ok(tools.includes(tool), `${tool} is declared`);
  for (const tool of lacks) assert.ok(!tools.includes(tool), `${tool} is not declared`);
}

/** `next` begins with all of `previous` and reads from the cache everything `previous` left there. */
function readsAllOf(previous: WireRequest, next: WireRequest, what: string): void {
  assert.equal(firstChange(previous, next), undefined, `${what}: the request no longer begins with the one before it`);
  assert.ok(
    next.cache.read >= previous.cache.read + previous.cache.write,
    `${what}: read ${next.cache.read} of the ${previous.cache.read + previous.cache.write} cached`,
  );
}

/** Cache markers within the API's limit of four, all with one lifetime. */
function cacheMarkers(request: WireRequest, ttl: "1h" | "5m"): void {
  const ttls = request.blocks.flatMap((block) => (block.ttl ? [block.ttl] : []));
  assert.ok(ttls.length >= 1 && ttls.length <= 4, `${ttls.length} cache markers`);
  assert.deepEqual([...new Set(ttls)], [ttl]);
}

const search = `[TOOLJSON:tool_search:${JSON.stringify({ query: "labdeferred tool marker" })}]`;

let lab: PromptLab;
before(async () => {
  lab = await promptLab("wire");
});
after(async () => {
  await lab?.close();
});

test("prompt wire: the main conversation is given every part once, and nothing it goes through misses the cache", { timeout: 240_000 }, async () => {
  const [first] = await lab.say(lab.main, "LAB-FIRST-WORDS hello there");
  assert.ok(first, "the lab no longer tells which conversation a request is from");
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
    // A repository's and a project's skills belong to the work there.
    "LAB-SKILL-DESC repository": 0,
    "LAB-SKILL-DESC project": 0,
    "LAB-ASSISTANT-DESC": 1,
    "LAB-PROJECT-TITLE": 1,
    "LAB-PROJECT-INSTRUCTIONS": 0,
    "LAB-REPO-APPEND-SYSTEM-MD": 0,
    "LAB-MCP-DESC shared": 1,
    "LAB-MCP-DESC deferred": 1,
    "LAB-MCP-DESC codemode": 1,
  });
  hasTools(first, ["read", "bash", "create_session", "send_to_assistant", "save_user_context", "save_schedule", "tool_search"]);
  // A server loaded directly has its tools declared; one searched for has none until a search finds them.
  assert.equal(times(JSON.stringify(first.body.tools), "LAB-MCP-TOOL labdirect"), 2);
  assert.equal(times(JSON.stringify(first.body), "LAB-MCP-TOOL labdeferred"), 0);

  // The person's words arrive as typed, with where they are asked from (the lab's device) said once.
  assert.equal(times(conversationText(first), "LAB-FIRST-WORDS"), 1);
  assert.equal(times(conversationText(first), "Lab Mac"), 1);
  assert.equal(first.cache.read, 0);
  cacheMarkers(first, "1h");

  const system = systemText(first);
  const tools = toolNames(first);
  let last = first;
  let sent = 1;
  const next = async (what: string, message: string) => {
    const requests = await lab.say(lab.main, message);
    sent += 1;
    assert.ok(requests.length > 0, what);
    for (const request of requests) {
      readsAllOf(last, request, what);
      cacheMarkers(request, "1h");
      assert.equal(systemText(request), system, `${what}: the system prompt is the one the conversation began with`);
      assert.deepEqual(toolNames(request), tools, `${what}: the declared tools are the ones it began with`);
      last = request;
    }
    return requests;
  };

  const [second] = await next("a second turn", "second message");
  assert.equal(times(conversationText(second!), "Lab Mac"), 1, "told once where it is asked from");

  const memory = join(personGookoDir(lab.home, lab.owner), "memory", "travel.md");
  const reading = await next("a tool call", `read it [TOOLJSON:read:${JSON.stringify({ path: memory })}]`);
  assert.match(conversationText(reading.at(-1)!), /LAB-MEMORY-BODY/, "the memory's lines arrive when it is read");

  // Tools found by search join the conversation where it stands, not the declared tools.
  const searching = await next("a tool search", `find them ${search}`);
  const found = addedTools(searching.at(-1)!);
  assert.ok(found.length > 0 && found.length <= 5, `a search loads a few tools, not a server's dozen: ${found.join(", ")}`);
  const mine = found.find((tool) => tool.includes("labdeferred"));
  assert.ok(mine, found.join(", "));
  const calling = await next("a found tool", `call it [TOOLJSON:${mine}:{}]`);
  assert.match(conversationText(calling.at(-1)!), /LAB-MCP-RESULT labdeferred/);

  await lab.restart(lab.main);
  await next("a new Pi process", "after a restart");

  // A changed profile and a new memory are said after what is cached, not written into it.
  saveUserContext(lab.home, lab.owner, "# Alice\n\nLAB-USER-MD Alice writes Go and likes short answers.\nLAB-PROFILE-CHANGED She moved to Lisbon.\n");
  writeFileSync(join(personGookoDir(lab.home, lab.owner), "memory", "work.md"), "# LAB-MEMORY-ADDED work\n\n- a line\n");
  const [changed] = await next("a changed profile", "after the profile changed");
  assert.equal(times(conversationText(changed!), "LAB-PROFILE-CHANGED"), 1);
  assert.equal(times(conversationText(changed!), "LAB-MEMORY-ADDED"), 1);
  const [settled] = await next("the turn after", "and once more");
  assert.equal(times(conversationText(settled!), "LAB-PROFILE-CHANGED"), 1, "a change is said once");
  await lab.restart(lab.main);
  const [restarted] = await next("a new Pi process after the change", "after another restart");
  assert.equal(times(conversationText(restarted!), "LAB-PROFILE-CHANGED"), 1, "and not again by the next process");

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

  // Adding the server above and any remaining turns up to `CAPTURE_BATCH_MESSAGES` cross the threshold and trigger a
  // memory capture. Watch from before that threshold turn so `started` cannot miss a capture that already launched.
  let added: WireRequest | undefined;
  const capture = await lab.started("run", async () => {
    assert.ok(sent < CAPTURE_BATCH_MESSAGES, "the lab crossed the capture threshold before watching for it");
    [added] = await next("an MCP server added", "after a server was added");
    while (sent < CAPTURE_BATCH_MESSAGES) await next("one more turn", `message ${sent + 1}`);
  });
  assert.ok(added);
  assert.equal(addedTools(added).filter((tool) => tool.includes("labnew")).length, 2);
  assert.deepEqual(toolNames(capture), []);
  carries(capture, { "LAB-USER-MD": 0, "LAB-SOUL-MD": 0, "LAB-SKILL-DESC": 0, "LAB-MCP-DESC": 0 });
  assert.match(conversationText(capture), /LAB-FIRST-WORDS/);
  assert.match(conversationText(capture), /LAB-MEMORY-ADDED/, "it is told which memory files there are");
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
  // Only Gooko keeps the profile.
  hasTools(first, ["read", "bash", "request_update"], ["save_user_context"]);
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
    "LAB-REPO-APPEND-SYSTEM-MD": 1,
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
  hasTools(first, ["read", "bash", "edit", "update_project", "send_to_assistant"], ["create_session", "save_user_context", "save_schedule"]);
  // A session is not kept warm for an hour: the short lifetime costs less to write.
  cacheMarkers(first, "5m");

  const [second] = await lab.say(id, "second message");
  readsAllOf(first, second!, "a second turn");
  await lab.restart(id);
  const [restarted] = await lab.say(id, "after a restart");
  readsAllOf(second!, restarted!, "a new Pi process");
  assert.equal(systemText(restarted!), systemText(first));
});

test("prompt wire: work handed on arrives with its brief, and a routine run with what a session there has", { timeout: 180_000 }, async () => {
  // A session Gooko opens: the brief, and under it what the person said, word for word.
  const open = { project: lab.project, title: "Delegated work", message: "LAB-BRIEF do the delegated thing", separate: true };
  const session = await lab.started("session", () => lab.say(lab.main, `LAB-PERSON-WORDS please open one [TOOLJSON:create_session:${JSON.stringify(open)}]`));
  carries(session, {
    "LAB-PROJECT-INSTRUCTIONS": 1,
    "LAB-REPO-AGENTS-MD": 1,
    "LAB-REPO-APPEND-SYSTEM-MD": 1,
    "LAB-USER-MD": 1,
    "LAB-SKILL-DESC repository": 1,
  });
  assert.match(conversationText(session), /^LAB-BRIEF do the delegated thing$/m);
  assert.match(conversationText(session), /^> LAB-PERSON-WORDS please open one/m, "the person's own words come along, quoted");
  cacheMarkers(session, "5m");

  // A routine in the project, saved and run by hand.
  const routine = { id: "lab-routine", name: "Lab routine", kind: "manual", prompt: "LAB-ROUTINE-PROMPT check the thing", project: lab.project };
  await lab.say(lab.main, `save it [TOOLJSON:save_schedule:${JSON.stringify(routine)}]`);
  const run = await lab.started("run", () => lab.say(lab.main, `run it [TOOLJSON:run_schedule:${JSON.stringify({ id: "lab-routine" })}]`));
  carries(run, {
    "LAB-SOUL-MD": 1,
    "LAB-USER-MD": 1,
    "LAB-MEMORY-TITLE": 1,
    "LAB-PROJECT-INSTRUCTIONS": 1,
    "LAB-REPO-AGENTS-MD": 1,
    "LAB-REPO-APPEND-SYSTEM-MD": 1,
    "LAB-SKILL-DESC own": 1,
    "LAB-SKILL-DESC shared": 1,
    "LAB-SKILL-DESC project": 1,
    "LAB-SKILL-DESC repository": 1,
    // MCP servers are off for routines unless a server's scope says otherwise.
    "LAB-MCP-DESC": 0,
  });
  assert.equal(times(conversationText(run), "LAB-ROUTINE-PROMPT"), 1);
  hasTools(run, ["read", "bash", "report_routine_issue"], ["create_session", "save_schedule", "save_user_context"]);
  assert.ok(!toolNames(run).some((tool) => tool.startsWith("mcp__")), toolNames(run).join(", "));
  cacheMarkers(run, "5m");
});

test("prompt wire: after a compaction the tools and the system prompt are still read from the cache", { timeout: 240_000 }, async () => {
  const own = await promptLab("wire-compaction", { mcp: false });
  try {
    const [first] = await own.say(own.main, "hello there");
    assert.ok(first);
    const head = first.blocks.filter((block) => block.part !== "messages").reduce((sum, block) => sum + block.chars, 0);
    await own.compact(own.main);

    const [after] = await own.say(own.main, "after the compaction");
    assert.ok(after);
    assert.equal(times(conversationText(after), "LAB-CHECKPOINT"), 1, "the summary stands where the old turns were");
    assert.equal(times(conversationText(after), "LAB-FILLER 0"), 0);
    assert.equal(systemText(after), systemText(first));
    assert.deepEqual(toolNames(after), toolNames(first));
    assert.ok(after.cache.read >= head, `read ${after.cache.read} of a head of ${head}`);
    const [later] = await own.say(own.main, "and the turn after");
    readsAllOf(after, later!, "the turn after a compaction");
  } finally {
    await own.close();
  }
});

test("prompt wire: with a Claude subscription's key the request stays within the four cache markers", { timeout: 120_000 }, async () => {
  // Pi tells such a key by how it begins, and then sends what Claude Code would, with one more marked system block.
  const own = await promptLab("wire-subscription", { apiKey: ["sk", "ant", "oat01", "lab"].join("-") });
  try {
    const [first] = await own.say(own.main, "hello there");
    assert.ok(first);
    assert.match(first.headers["anthropic-beta"] ?? "", /oauth/, "the lab no longer makes Pi take its key for a subscription's");
    carries(first, { "LAB-SOUL-MD": 1, "LAB-USER-MD": 1, "LAB-MEMORY-TITLE": 1, "LAB-SKILL-DESC own": 1, "LAB-MCP-DESC codemode": 1 });
    cacheMarkers(first, "1h");
    // The turn that adds the most: tools found by a search, which are marked where they join.
    const requests = await own.say(own.main, `find them ${search}`);
    let last = first;
    for (const request of requests) {
      readsAllOf(last, request, "a tool search");
      cacheMarkers(request, "1h");
      last = request;
    }
    assert.ok(addedTools(last).length > 0);
  } finally {
    await own.close();
  }
});
