// Two people on one Gooko: nothing of one crosses into the other's (docs/multi-user.md §0.1). Not a guard against a
// person who goes looking (the shell reaches everything), but the default view and wiring: launch, lists, toggles,
// where results go. Recall and memory search: long-term-memory and memory-dream tests; broadcasts: access.test.ts.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { assistantDir, saveAssistant, saveUserContext } from "../src/assistant.ts";
import type { ConversationHost } from "../src/conversations.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { saveIdentity } from "../src/gooko/identity.ts";
import { buildLaunch } from "../src/gooko/launch.ts";
import { ensurePersonGooko } from "../src/gooko/person.ts";
import { writeEffectiveMcp } from "../src/mcp/layers.ts";
import { mainOf, personDir, personGookoDir, personPiDir } from "../src/people.ts";
import type { ScheduleInfo } from "../src/protocol.ts";
import { routineTargetConversation } from "../src/routines/run.ts";
import { savePersonSettings } from "../src/settings.ts";
import { makeSkillId } from "../src/skills.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

function twoPeople() {
  const root = scratch("isolation");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  store.accounts.renameUser(TEST_USER, "Alice");
  const bob = store.accounts.createMember("Bob").id;
  assert.ok(store.redeemPairingCode(store.createPairingCode(bob, 60_000), "iPhone").ok);
  const host = { listChanged: () => undefined, isRunning: () => false, lastClient: () => undefined, recycle: async () => true } as unknown as ConversationHost;
  ensurePersonGooko(home, store, host, TEST_USER);
  ensurePersonGooko(home, store, host, bob);
  // Each has an assistant, a project and a session; Alice's are what must not show up on Bob's side.
  const pebble = saveAssistant(home, { name: "Pebble", userId: TEST_USER }).assistant;
  const sprout = saveAssistant(home, { name: "Sprout", userId: bob }).assistant;
  for (const [id, userId] of [
    [pebble.conversationId, TEST_USER],
    [sprout.conversationId, bob],
  ] as const) {
    const slug = id.split(":").at(-1)!;
    store.upsertConversation({ id, kind: "assistant", cwd: assistantDir(home, userId, slug), title: id, userId, ownerConversation: mainOf(userId) });
  }
  for (const [id, userId] of [
    ["alice-site", TEST_USER],
    ["bob-garden", bob],
  ] as const) {
    mkdirSync(join(root, "projects", id), { recursive: true });
    writeFileSync(join(root, "projects", id, "project.json"), JSON.stringify({ user: userId, title: id, folders: [{ path: root }] }));
  }
  // Alice's own things that could be wired into a launch: his profile, a skill of his, a project skill, an MCP server.
  saveUserContext(home, TEST_USER, "# Alice\n\nLikes durian-pudding.\n");
  for (const dir of [join(personGookoDir(home, TEST_USER), "skills", "alice-only"), join(root, "projects", "alice-site", "skills", "site-only")]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "---\nname: x\ndescription: x\n---\nx\n");
  }
  mkdirSync(join(personDir(home, TEST_USER), "mcp"), { recursive: true });
  writeFileSync(join(personDir(home, TEST_USER), "mcp", "mcp.json"), JSON.stringify({ mcpServers: { "alice-mail": { command: "mail-mcp" } } }));
  writeEffectiveMcp(home, TEST_USER);
  writeEffectiveMcp(home, bob);
  const bobSession = join(root, "sessions", "s-bob");
  mkdirSync(bobSession, { recursive: true });
  store.upsertConversation({ id: "s-bob", kind: "session", cwd: bobSession, title: "hers", userId: bob, ownerConversation: mainOf(bob) });
  return { root, home, store, bob, pebble, sprout };
}

test("what Bob's conversations start with holds none of Alice's: his home, skills, MCP, projects or assistants", async () => {
  const { home, store, bob, pebble, sprout } = twoPeople();
  const run: ScheduleInfo = {
    id: "r-bob",
    userId: bob,
    name: "Check",
    description: "",
    enabled: true,
    kind: "manual",
    timezone: "Asia/Shanghai",
    prompt: "Check",
    delivery: "findings",
    timeoutMinutes: 10,
    nextRunAt: null,
    lastRunAt: null,
    createdAt: 0,
    updatedAt: 0,
  };
  store.upsertConversation({ id: "run-bob", kind: "run", cwd: personDir(home, bob), title: "Check", userId: bob, ownerConversation: mainOf(bob) });
  const ctx = { home, store, activeRunSchedule: (id: string) => (id === "run-bob" ? run : undefined), sessionPort: () => undefined };
  const alicePlaces = [personDir(home, TEST_USER), "alice-site", "alice-only", "site-only", "alice-mail", "durian-pudding", pebble.id, "Pebble"];
  for (const id of [mainOf(bob), sprout.conversationId, "s-bob", "run-bob"]) {
    const launch = await buildLaunch(ctx, store.conversation(id)!);
    const all = JSON.stringify(launch);
    for (const place of alicePlaces) assert.ok(!all.includes(place), `${id} starts with ${place}`);
    assert.ok(all.includes(personDir(home, bob)), `${id} starts in Bob's own part`);
  }
  // His routine run speaks as his assistant, by the name he gave it.
  saveIdentity(home, bob, { name: "Sprocket" });
  assert.match((await buildLaunch(ctx, store.conversation("run-bob")!)).appendSystemPrompt ?? "", /You are Sprocket running a scheduled background routine/);
  // It knows her own assistants by id, to put work on the right one's list.
  assert.ok((await buildLaunch(ctx, store.conversation("run-bob")!)).appendSystemPrompt?.includes(`- ${sprout.id} (Sprout)`));
  assert.ok(!readFileSync(join(personPiDir(home, bob), "mcp.json"), "utf8").includes("alice-mail"), "his MCP server is not in hers");
  // Every turn's context (the bridge asks for it): her projects and assistants only.
  const dialogCtx = { home, store, assistants: () => [pebble, sprout] };
  const context = (await handleGookoDialog(dialogCtx as never, store.conversation(mainOf(bob))!, "context", {})) as {
    projects: string;
    assistants: string;
  };
  assert.match(context.projects, /bob-garden/);
  assert.doesNotMatch(context.projects, /alice-site/);
  assert.match(context.assistants, /Sprout/);
  assert.doesNotMatch(context.assistants, /Pebble/);
});

test("turning off a shared skill or a shared MCP server is one person's own: the other still has it", async () => {
  const { root, home, store, bob } = twoPeople();
  mkdirSync(join(root, "shared", "skills", "brief"), { recursive: true });
  writeFileSync(join(root, "shared", "skills", "brief", "SKILL.md"), "---\nname: brief\ndescription: Brief\n---\nBe brief.\n");
  mkdirSync(join(root, "shared", "mcp"), { recursive: true });
  writeFileSync(join(root, "shared", "mcp", "mcp.json"), JSON.stringify({ mcpServers: { search: { command: "search-mcp" } } }));
  savePersonSettings(home, bob, { disabledSkills: [makeSkillId("shared", "brief")], sharedMcpOff: ["search"] });
  writeEffectiveMcp(home, bob);
  writeEffectiveMcp(home, TEST_USER);

  // What each conversation's bridge is told on every turn (`context`).
  const dialogCtx = { home, store, assistants: () => [] };
  const disabled = async (id: string) =>
    ((await handleGookoDialog(dialogCtx as never, store.conversation(id)!, "context", {})) as { disabledSkillPaths: string[] }).disabledSkillPaths.join("\n");
  assert.match(await disabled(mainOf(bob)), /brief/);
  assert.equal(await disabled(TEST_MAIN), "");
  const search = (userId: string) => JSON.parse(readFileSync(join(personPiDir(home, userId), "mcp.json"), "utf8")).mcpServers.search;
  assert.equal(search(bob).enabled, false);
  assert.notEqual(search(TEST_USER).enabled, false);
});

test("a routine's result goes to its own person even when it names an assistant only someone else has", () => {
  const { home, bob, pebble, sprout } = twoPeople();
  const schedule = (assistant: string): ScheduleInfo => ({
    id: "r",
    userId: bob,
    name: "r",
    description: "",
    enabled: true,
    kind: "manual",
    timezone: "Asia/Shanghai",
    prompt: "x",
    delivery: "conversation",
    timeoutMinutes: 10,
    nextRunAt: null,
    lastRunAt: null,
    createdAt: 0,
    updatedAt: 0,
    assistant,
  });
  assert.equal(routineTargetConversation(home, schedule(sprout.id)), sprout.conversationId);
  assert.equal(routineTargetConversation(home, schedule(pebble.id)), mainOf(bob));
  assert.notEqual(routineTargetConversation(home, schedule(pebble.id)), pebble.conversationId);
});
