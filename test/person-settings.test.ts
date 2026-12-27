import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { authorize } from "../src/access.ts";
import { answer } from "../src/gooko/answers.ts";
import { saveSettingsRequest } from "../src/gooko/settings-requests.ts";
import { skillAnswers } from "../src/gooko/skill-requests.ts";
import { readRawMcpFile, saveMcpServer } from "../src/mcp/config.ts";
import { effectiveMcp, listLayeredMcp, personalMcp, sharedMcp, writeEffectiveMcp } from "../src/mcp/layers.ts";
import { mainOf } from "../src/people.ts";
import { loadPersonSettings, mainUses, savePersonSettings, saveSettings, settingsFor } from "../src/settings.ts";
import type { MethodsIn } from "../src/shared/methods.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

function setup() {
  const root = scratch("person-settings");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const bob = store.accounts.createMember("Bob");
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: mainOf(bob.id), kind: "main", cwd: root, title: "Gooko", userId: bob.id, ownerConversation: mainOf(bob.id) });
  return { root, home, store, bob };
}

const client = (userId: string, role: "owner" | "member") =>
  ({ userId, role, deviceId: "d", deviceName: "Mac", isLocal: true, platform: "mac", remoteAddress: "" }) as never;

test("a member's own model defaults sit on the instance's, and fall back when the owner's list drops their model", () => {
  const { home, store, bob } = setup();
  saveSettings(home, { model: "a/one", thinkingLevel: "medium", models: ["a/one", "b/two"] });
  savePersonSettings(home, bob.id, { defaults: { model: "b/two", thinkingLevel: "high" } });
  assert.equal(settingsFor(home, bob.id).model, "b/two");
  assert.equal(settingsFor(home, bob.id).thinkingLevel, "high");
  assert.equal(settingsFor(home, TEST_USER).model, "a/one");
  saveSettings(home, { models: ["a/one"] });
  assert.equal(settingsFor(home, bob.id).model, "a/one");
  // The thinking level chosen for the dropped model goes with it.
  assert.equal(settingsFor(home, bob.id).thinkingLevel, "medium");
  // A member changes their profile and model defaults, nothing of the instance.
  const who = { userId: bob.id, role: "member" as const };
  authorize(store, home.root, who, "settings.update", { model: "a/one", thinkingLevel: "low", userContext: "x" });
  assert.throws(() => authorize(store, home.root, who, "settings.update", { worktreeRoot: "/tmp" }), /admin/);
  assert.throws(() => authorize(store, home.root, who, "settings.update", { models: [] }), /admin/);
  assert.throws(() => authorize(store, home.root, who, "settings.update", { httpProxy: "" }), /admin/);
  assert.throws(() => authorize(store, home.root, who, "settings.update", { httpProxyScope: "conversations" }), /admin/);
  assert.throws(() => authorize(store, home.root, who, "proxy.check", {}), /admin/);
});

test("the owner's saves change the instance, not their own defaults; only a changed proxy renews conversations", async () => {
  const { home: envHome, store, bob } = setup();
  // No GOOKO_HTTP_PROXY: the setting decides.
  const home = { ...envHome, httpProxy: undefined };
  saveSettings(home, { model: "a/one", models: ["a/one", "b/two"] });
  const recycled: string[] = [];
  const ctx = {
    home,
    store,
    host: {
      recycle: async (id: string) => void recycled.push(id),
      setModel: async () => true,
      availableModels: async () => [
        { provider: "a", id: "one" },
        { provider: "b", id: "two" },
      ],
    },
    assistants: () => [],
    modelsReady: () => undefined,
  } as never;
  await saveSettingsRequest(ctx, { model: "b/two" }, client(TEST_USER, "owner"));
  assert.equal(settingsFor(home, TEST_USER).model, "b/two");
  assert.deepEqual(loadPersonSettings(home, TEST_USER).defaults, {}, "the owner's choice stays the instance's");
  assert.deepEqual(recycled, []);
  await saveSettingsRequest(ctx, { httpProxy: "http://192.168.1.2:7890" }, client(TEST_USER, "owner"));
  assert.equal(recycled.length, 2, "every conversation takes the new proxy");
  await saveSettingsRequest(ctx, { httpProxy: "http://192.168.1.2:7890" }, client(TEST_USER, "owner"));
  assert.equal(recycled.length, 2, "the same proxy again renews nothing");
  // Whether the server's own requests take the proxy is not in a conversation's environment: nothing to renew.
  await saveSettingsRequest(ctx, { httpProxyScope: "all" }, client(TEST_USER, "owner"));
  assert.equal(settingsFor(home, TEST_USER).httpProxyScope, "all");
  assert.equal(recycled.length, 2, "a conversation keeps the proxy whatever its scope");
  await assert.rejects(() => saveSettingsRequest(ctx, { httpProxyScope: "some" }, client(TEST_USER, "owner")), /httpProxyScope/);
  // While GOOKO_HTTP_PROXY decides the address, its scope is still the owner's to change.
  const locked = { ...(ctx as object), home: { ...home, httpProxy: "http://192.168.1.3:1" } } as never;
  await saveSettingsRequest(locked, { httpProxyScope: "conversations" }, client(TEST_USER, "owner"));
  assert.equal(settingsFor(home, TEST_USER).httpProxyScope, "conversations");
  // A member's model choice is their own default.
  await saveSettingsRequest(ctx, { model: "a/one" }, client(bob.id, "member"));
  assert.equal(loadPersonSettings(home, bob.id).defaults.model, "a/one");
});

test("Gooko and an assistant think as much as was chosen for each; without a choice, as the assistants' default says", async () => {
  const { home, store, bob } = setup();
  saveSettings(home, { model: "a/one", assistantModel: "a/one", assistantThinkingLevel: "high" });
  const told: string[] = [];
  const assistant = { id: "a1", conversationId: "asst_a1", userId: TEST_USER, thinking: "low" };
  const ctx = {
    home,
    store,
    host: {
      setModel: async (id: string, model: string, thinking?: string) => void told.push([id, model, thinking].join(" ")),
      availableModels: async () => [
        { provider: "a", id: "one" },
        { provider: "a", id: "two" },
      ],
    },
    assistants: () => [assistant],
    modelsReady: () => undefined,
  } as never;
  const save = async (patch: Record<string, string>) => {
    told.length = 0;
    await saveSettingsRequest(ctx, patch, client(TEST_USER, "owner"));
    return told.filter((line) => !line.startsWith(mainOf(bob.id)));
  };
  assert.deepEqual(await save({ mainThinkingLevel: "max" }), [`${TEST_MAIN} a/one max`]);
  assert.deepEqual(await save({ assistantThinkingLevel: "medium" }), [], "its own choice stays");
  assert.deepEqual(await save({ mainThinkingLevel: "" }), [`${TEST_MAIN} a/one medium`]);
  await assert.rejects(() => save({ mainThinkingLevel: "a lot" }), zhError(/无效的思考深度/));
  // A default that names no level: a running conversation would keep the last one, so it is told the usual one.
  await save({ assistantThinkingLevel: "high" });
  assert.deepEqual(await save({ assistantThinkingLevel: "default" }), [`${TEST_MAIN} a/one medium`]);
  // Another model says nothing about the level, which may have been picked in the conversation.
  assert.deepEqual(await save({ assistantModel: "a/two" }), [`${TEST_MAIN} a/two `, "asst_a1 a/two "]);
  // The tasks' level goes back to its default: the assistants, which followed it, keep theirs.
  saveSettings(home, { thinkingLevel: "high", assistantThinkingLevel: "" });
  assert.deepEqual(await save({ thinkingLevel: "" }), []);
});

test("a member's own default for assistants goes before what the owner chose for Gooko", () => {
  const { home, bob } = setup();
  saveSettings(home, { model: "a/one", mainModel: "a/big", mainThinkingLevel: "max" });
  assert.deepEqual(mainUses(settingsFor(home, bob.id)), { model: "a/big", thinking: "max" });
  savePersonSettings(home, bob.id, { defaults: { assistantModel: "a/one", assistantThinkingLevel: "low" } });
  assert.deepEqual(mainUses(settingsFor(home, bob.id)), { model: "a/one", thinking: "low" });
  assert.deepEqual(mainUses(settingsFor(home, TEST_USER)), { model: "a/big", thinking: "max" });
});

/** Asks about skills as someone on this host. */
const skills =
  ({ home, store }: ReturnType<typeof setup>) =>
  (method: MethodsIn<"skills">, params: Record<string, unknown>, who: never): unknown =>
    answer(skillAnswers, { home, store } as never, method, { params, key: "k", client: who });

test("skills: shared ones everyone uses and only the owner changes; which are on is each person's own", () => {
  const host = setup();
  const { home, bob } = host;
  const ask = skills(host);
  const save = (who: never, scope: string, name: string) => ask("skills.save", { scope, name, description: "d", body: "b" }, who) as { skill?: { id: string } };
  save(client(TEST_USER, "owner"), "shared", "team-notes");
  save(client(bob.id, "member"), "assistant", "bob-recipes");
  assert.throws(() => save(client(bob.id, "member"), "shared", "sneaky"), zhError(/只有管理员可以修改共享技能/));
  assert.throws(() => ask("skills.delete", { id: "shared:team-notes" }, client(bob.id, "member")), zhError(/只有管理员可以修改共享技能/));
  const list = (who: never) => (ask("skills.list", {}, who) as { skills: { id: string; editable: boolean; enabled: boolean }[] }).skills;
  const hers = list(client(bob.id, "member"));
  assert.equal(hers.find((s) => s.id === "shared:team-notes")?.editable, false);
  assert.ok(hers.some((s) => s.id === "assistant:bob-recipes"));
  assert.ok(!list(client(TEST_USER, "owner")).some((s) => s.id === "assistant:bob-recipes"));
  ask("skills.setEnabled", { id: "shared:team-notes", enabled: false }, client(bob.id, "member"));
  assert.deepEqual(loadPersonSettings(home, bob.id).disabledSkills, ["shared:team-notes"]);
  assert.equal(list(client(TEST_USER, "owner")).find((s) => s.id === "shared:team-notes")?.enabled, true);
});

test("skills: a shared one renamed or deleted takes everyone's choice with it; a new one never replaces another", () => {
  const host = setup();
  const { home, bob } = host;
  const ask = skills(host);
  const owner = client(TEST_USER, "owner");
  const save = (params: object) => ask("skills.save", { scope: "shared", description: "d", body: "b", ...params }, owner);
  save({ name: "team-notes" });
  assert.throws(() => save({ name: "team-notes", body: "other" }), zhError(/这里已有名为「team-notes」的技能/));
  ask("skills.setEnabled", { id: "shared:team-notes", enabled: false }, client(bob.id, "member"));
  save({ name: "handbook", previousId: "shared:team-notes" });
  assert.deepEqual(loadPersonSettings(home, bob.id).disabledSkills, ["shared:handbook"]);
  ask("skills.delete", { id: "shared:handbook" }, owner);
  assert.deepEqual(loadPersonSettings(home, bob.id).disabledSkills, []);
});

test("usage is counted per person", () => {
  const { store, bob } = setup();
  const use = (id: string, tokens: number) =>
    store.appendEntries(id, [
      { id: `e-${id}-${tokens}`, type: "message", message: { role: "assistant", usage: { totalTokens: tokens, cost: { total: 0 } } } } as never,
    ]);
  use(TEST_MAIN, 300);
  use(mainOf(bob.id), 200);
  assert.equal(store.usageToday().tokens, 500);
  assert.equal(store.usageToday(bob.id).tokens, 200);
  assert.equal(store.usageRecent(7, bob.id).at(-1)?.tokens, 200);
});

test("search finds only the caller's own conversations, inside the query", () => {
  const { store, bob } = setup();
  const say = (id: string, text: string) =>
    store.appendEntries(id, [{ id: `m-${id}`, type: "message", message: { role: "user", content: [{ type: "text", text }], timestamp: Date.now() } } as never]);
  say(TEST_MAIN, "周末做一次压测吧 owner");
  say(mainOf(bob.id), "周末做一次压测吧 bob");
  const hits = (userId: string) => store.search({ query: "压测", userId }).messages.map((m) => m.conversationId);
  assert.deepEqual(hits(bob.id), [mainOf(bob.id)]);
  assert.deepEqual(hits(TEST_USER), [TEST_MAIN]);
});

test("MCP in two layers: shared servers reach everyone (each may turn one off), their own win over a shared one", () => {
  const { home, bob } = setup();
  saveMcpServer(sharedMcp(home), { name: "media", transport: "http", url: "https://media.example/mcp" });
  saveMcpServer(sharedMcp(home), { name: "exa", transport: "http", url: "https://exa.example/mcp", description: "Web search" });
  saveMcpServer(personalMcp(home, bob.id), { name: "exa", transport: "http", url: "https://bob-exa.example/mcp" });
  saveMcpServer(personalMcp(home, TEST_USER), { name: "jira", transport: "stdio", command: "jira-mcp" });
  saveMcpServer(sharedMcp(home), { name: "media", transport: "http", url: "https://media.example/mcp", description: "Media" });
  saveMcpServer(personalMcp(home, TEST_USER), { name: "media", transport: "http", url: "https://media.example/mcp", description: "My media" });
  savePersonSettings(home, bob.id, { sharedMcpOff: ["media"] });
  for (const id of [TEST_USER, bob.id]) writeEffectiveMcp(home, id);

  const servers = (id: string) => readRawMcpFile(effectiveMcp(home, id)).mcpServers ?? {};
  assert.deepEqual(Object.keys(servers(TEST_USER)).sort(), ["exa", "jira", "media"]);
  assert.equal(servers(bob.id).exa?.url, "https://bob-exa.example/mcp");
  // An own server without a description keeps the shared one's, so Pi's server list does not change once it connects.
  assert.equal(servers(bob.id).exa?.description, "Web search");
  assert.equal(servers(TEST_USER).media?.description, "My media");
  assert.equal(servers(bob.id).media?.enabled, false);
  assert.equal(servers(bob.id).jira, undefined);
  const listed = listLayeredMcp(home, bob.id, {}).map((s) => `${s.layer}:${s.name}:${s.enabled}`);
  assert.deepEqual(listed, ["shared:media:false", "personal:exa:true"]);
  // Members change the shared servers only by turning one off for themselves.
  const { store } = setup();
  assert.throws(() => authorize(store, home.root, { userId: bob.id, role: "member" }, "mcp.save", { name: "x", layer: "shared" }), /admin/);
});

test("quiet hours are off until a person turns them on; stored ones are kept", () => {
  const { home, bob } = setup();
  assert.deepEqual(loadPersonSettings(home, bob.id).quietHours, { enabled: false, start: "22:00", end: "09:00" });
  savePersonSettings(home, bob.id, { quietHours: { enabled: true, start: "23:00", end: "07:30" } });
  assert.deepEqual(loadPersonSettings(home, bob.id).quietHours, { enabled: true, start: "23:00", end: "07:30" });
  assert.deepEqual(loadPersonSettings(home, TEST_USER).quietHours.enabled, false);
});
