import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { answer } from "../src/gooko/answers.ts";
import type { GookoRequestContext } from "../src/gooko/requests.ts";
import { readRawMcpFile, saveMcpServer } from "../src/mcp/config.ts";
import { effectiveMcp, personalMcp, settleSharedOff, sharedMcp, writeEffectiveMcp } from "../src/mcp/layers.ts";
import { mcpAnswers } from "../src/mcp/requests.ts";
import { personPiDir } from "../src/people.ts";
import { type ClientContext, MCP_VALUE_KEPT, type McpServerConfig } from "../src/protocol.ts";
import { loadPersonSettings, savePersonSettings } from "../src/settings.ts";
import type { MethodsIn } from "../src/shared/methods.ts";
import { scratch, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

// Built at run time: no token-shaped literal in the repository.
const KEY = `tok-${"b".repeat(24)}`;
const KEY2 = `tok-${"c".repeat(24)}`;

function setup() {
  const root = scratch("mcp-requests");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const bob = store.accounts.createMember("Bob").id;
  const vault = new Map<string, string>();
  const signedOut: string[] = [];
  const ctx = {
    home,
    store,
    secrets: {
      hasPermanent: (name: string) => vault.has(name),
      savePermanent: ({ name, value }: { name: string; value: string }) => vault.set(name, value),
    },
    mcp: { renew: () => {}, forget: () => {} },
    mcpLogin: {
      // Pi signs out only of a server it still has: the file it reads is looked at as it is then.
      logout: async (person: { piDir: string }, name: string) => {
        assert.ok(readRawMcpFile({ piDir: person.piDir }).mcpServers?.[name], `${name} is gone already`);
        signedOut.push(`${person.piDir === personPiDir(home, bob) ? "bob" : "owner"}:${name}`);
      },
    },
  } as unknown as GookoRequestContext;
  const as =
    (userId: string, role: "owner" | "member") =>
    async (method: MethodsIn<"mcp">, params: Record<string, unknown> = {}) =>
      await answer(mcpAnswers, ctx, method, { params, key: "k", client: { userId, role, deviceId: "d", isLocal: true } as ClientContext });
  const signIn = (userId: string, name: string, url: string) => {
    writeEffectiveMcp(home, userId);
    writeFileSync(join(personPiDir(home, userId), "mcp-auth.json"), JSON.stringify({ [`mcp__${name}|${url}`]: { tokens: { access_token: "t" } } }));
  };
  const list = async (who: ReturnType<typeof as>) => ((await who("mcp.list")) as { servers: McpServerConfig[] }).servers;
  return { home, store, bob, vault, signedOut, owner: as(TEST_USER, "owner"), member: as(bob, "member"), signIn, list };
}

test("a key typed into the form is sealed in the vault, no answer holds it, and saving the form again keeps it", async () => {
  const s = setup();
  const file = () => readFileSync(join(personalMcp(s.home, TEST_USER).piDir, "mcp.json"), "utf8");
  const saved = await s.owner("mcp.save", {
    name: "docs",
    create: true,
    transport: "http",
    url: "https://docs.example/mcp",
    headers: { Authorization: `Bearer ${KEY}` },
  });
  assert.equal(s.vault.get("MCP_DOCS_AUTHORIZATION"), KEY);
  assert.doesNotMatch(file() + JSON.stringify(saved), new RegExp(KEY));

  // One written in clear before (the form used to): shown as being there, sealed at the next save.
  saveMcpServer(personalMcp(s.home, TEST_USER), { name: "local", transport: "stdio", command: "x", env: { API_KEY: KEY, REGION: "eu" } });
  const local = (await s.list(s.owner)).find((x) => x.name === "local")!;
  assert.deepEqual(local.env, { API_KEY: MCP_VALUE_KEPT, REGION: "eu" });
  await s.owner("mcp.save", { ...local, previousName: "local", description: "Local tools" });
  assert.equal(s.vault.get("MCP_LOCAL_API_KEY"), KEY);
  assert.doesNotMatch(file(), new RegExp(KEY));

  // A new key takes the old one's place, and leaves no second secret behind.
  await s.owner("mcp.save", { ...local, previousName: "local", env: { API_KEY: KEY2 } });
  assert.equal(s.vault.get("MCP_LOCAL_API_KEY"), KEY2);
  assert.deepEqual([...s.vault.keys()], ["MCP_DOCS_AUTHORIZATION", "MCP_LOCAL_API_KEY"]);

  // Under another name the stored value is not found: asked for, never saved as dots.
  await assert.rejects(s.owner("mcp.save", { ...local, previousName: "local", env: { OTHER_KEY: MCP_VALUE_KEPT } }), zhError(/重新填写「OTHER_KEY」/));
});

test("a member is told a shared server has a key, never the key, its URL's query or an argument that holds one", async () => {
  const s = setup();
  saveMcpServer(sharedMcp(s.home), { name: "team", transport: "http", url: `https://team.example/mcp?key=${KEY}`, headers: { "X-Team": KEY } });
  saveMcpServer(sharedMcp(s.home), { name: "cli", transport: "stdio", command: "team-mcp", args: ["--token", KEY], env: { REGION: KEY } });
  // No rule knows every way an argument can hold one: a member is shown none.
  saveMcpServer(sharedMcp(s.home), {
    name: "remote",
    transport: "stdio",
    command: "npx",
    args: ["mcp-remote", `https://me:${KEY}@team.example/mcp?key=${KEY}`, "--header", `Authorization: Bearer ${KEY}`, "-H", `X-Team:${KEY}`, KEY],
  });
  assert.doesNotMatch(JSON.stringify(await s.list(s.member)), new RegExp(KEY));
  // The owner's card masks what it knows, the last one it cannot.
  const remote = (await s.list(s.owner)).find((x) => x.name === "remote")!;
  assert.equal(remote.summary, `npx mcp-remote https://team.example/mcp?… --header Authorization: … -H X-Team: … ${KEY}`);
  // The owner edits the URL, so it comes whole; what is shown of it does not.
  const team = (await s.list(s.owner)).find((x) => x.name === "team")!;
  assert.match(team.url!, new RegExp(KEY));
  assert.equal(team.summary, "https://team.example/mcp?…");
});

test("adding a server under a name that is taken is refused, and seals nothing", async () => {
  const s = setup();
  await s.owner("mcp.save", { name: "docs", create: true, transport: "http", url: "https://docs.example/mcp" });
  const again = { name: "docs", create: true, transport: "http", url: "https://other.example/mcp", headers: { Authorization: KEY } };
  await assert.rejects(s.owner("mcp.save", again), zhError(/「docs」已存在/));
  assert.equal((await s.list(s.owner))[0]?.url, "https://docs.example/mcp");
  assert.equal(s.vault.size, 0);
});

test("the owner turning a shared server off, then editing it, leaves it on for everyone else", async () => {
  const s = setup();
  await s.owner("mcp.save", { name: "wiki", create: true, layer: "shared", transport: "http", url: "https://wiki.example/mcp" });
  await s.owner("mcp.setEnabled", { name: "wiki", layer: "shared", enabled: false });
  const mine = (await s.list(s.owner))[0]!;
  assert.equal(mine.enabled, false);
  await s.owner("mcp.save", { ...mine, toolExposure: { search: "hidden" } });
  assert.equal((await s.list(s.owner))[0]?.enabled, false);
  assert.equal((await s.list(s.member))[0]?.enabled, true);
  assert.equal(readRawMcpFile(effectiveMcp(s.home, s.bob)).mcpServers?.wiki?.enabled, true);
  // One imported while off in its old place can be turned on.
  await s.owner("mcp.import", { layer: "shared", text: JSON.stringify({ mcpServers: { old: { url: "https://old.example/mcp", enabled: false } } }) });
  // Off for the caller alone, also after a restart.
  settleSharedOff(s.home, [TEST_USER, s.bob]);
  assert.equal((await s.list(s.member)).find((x) => x.name === "old")?.enabled, true);
  assert.equal((await s.list(s.owner)).find((x) => x.name === "old")?.enabled, false);
  await s.owner("mcp.setEnabled", { name: "old", layer: "shared", enabled: true });
  assert.equal((await s.list(s.owner)).find((x) => x.name === "old")?.enabled, true);
});

test("a shared server that was off for everyone in its own file stays off after an update, and each person can turn it on", async () => {
  const s = setup();
  saveMcpServer(sharedMcp(s.home), { name: "wiki", transport: "http", url: "https://wiki.example/mcp", enabled: false });
  settleSharedOff(s.home, [TEST_USER, s.bob]);
  const enabled = async (who: typeof s.owner) => (await s.list(who))[0]?.enabled;
  assert.deepEqual([await enabled(s.owner), await enabled(s.member)], [false, false]);
  await s.member("mcp.setEnabled", { name: "wiki", layer: "shared", enabled: true });
  settleSharedOff(s.home, [TEST_USER, s.bob]);
  assert.deepEqual([await enabled(s.owner), await enabled(s.member)], [false, true]);
});

test("an edit in the app keeps what its form has no field for", async () => {
  const s = setup();
  await s.owner("mcp.import", { text: JSON.stringify({ mcpServers: { slow: { url: "https://slow.example/mcp" } } }) });
  await s.owner("mcp.save", { ...(await s.list(s.owner))[0]!, timeout: 90_000 });
  await s.owner("mcp.save", { name: "slow", previousName: "slow", transport: "http", url: "https://slow.example/mcp", description: "Slow" });
  assert.equal((await s.list(s.owner))[0]?.timeout, 90_000);
});

test("a deleted server takes its sign-ins and everyone's choices with it, except where a shared one takes over", async () => {
  const s = setup();
  const url = "https://wiki.example/mcp";
  await s.owner("mcp.save", { name: "wiki", create: true, layer: "shared", transport: "http", url });
  s.signIn(s.bob, "wiki", url);
  savePersonSettings(s.home, s.bob, { sharedMcpOff: ["wiki"], mcpScopes: { wiki: { main: false, session: true, run: false } } });

  // Renamed: Pi keeps a sign-in by name, so the old one goes; what bob chose stays.
  await s.owner("mcp.save", { name: "handbook", previousName: "wiki", layer: "shared", transport: "http", url });
  assert.deepEqual(s.signedOut, ["bob:wiki"]);
  assert.deepEqual(loadPersonSettings(s.home, s.bob).sharedMcpOff, ["handbook"]);
  assert.equal(loadPersonSettings(s.home, s.bob).mcpScopes.handbook?.main, false);

  // Bob's own of the same name and URL uses the same sign-in as the shared one, which is back once it goes.
  await s.member("mcp.save", { name: "handbook", create: true, transport: "http", url });
  s.signIn(s.bob, "handbook", url);
  assert.deepEqual(
    (await s.list(s.member)).map((x) => [x.layer, x.replacesShared]),
    [["personal", true]],
  );
  await s.member("mcp.delete", { name: "handbook" });
  assert.deepEqual(s.signedOut, ["bob:wiki"]);
  assert.equal((await s.list(s.member))[0]?.layer, "shared");

  await s.owner("mcp.delete", { name: "handbook", layer: "shared" });
  assert.deepEqual(s.signedOut, ["bob:wiki", "bob:handbook"]);
  const left = loadPersonSettings(s.home, s.bob);
  assert.deepEqual([left.sharedMcpOff, left.mcpScopes], [[], {}]);
});

test("a server moves between the person's own and the shared ones with its key, and never onto another", async () => {
  const s = setup();
  await s.owner("mcp.save", { name: "docs", create: true, transport: "http", url: "https://docs.example/mcp", headers: { Authorization: KEY } });
  const mine = (await s.list(s.owner))[0]!;
  await s.owner("mcp.save", { ...mine, previousName: "docs", previousLayer: "personal", layer: "shared" });
  assert.deepEqual(readRawMcpFile(personalMcp(s.home, TEST_USER)).mcpServers, {});
  assert.match(readRawMcpFile(effectiveMcp(s.home, s.bob)).mcpServers?.docs?.headers?.Authorization ?? "", /--name MCP_DOCS_AUTHORIZATION/);

  await s.owner("mcp.save", { name: "docs", create: true, transport: "http", url: "https://mine.example/mcp" });
  await assert.rejects(
    s.owner("mcp.save", { name: "docs", previousName: "docs", previousLayer: "shared", layer: "personal", transport: "http", url: "https://docs.example/mcp" }),
    zhError(/已存在/),
  );
  assert.equal(readRawMcpFile(sharedMcp(s.home)).mcpServers?.docs?.url, "https://docs.example/mcp");
});
