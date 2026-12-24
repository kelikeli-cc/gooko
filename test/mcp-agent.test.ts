// An assistant's own MCP tools (src/mcp/agent.ts, src/mcp/dialog.ts) and how MCP changes and sign-ins reach the
// conversations (src/mcp/live.ts).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { GookoDialogContext } from "../src/gooko/dialog.ts";
import { agentMcpInput, awaitsSignIn, describeForAgent, maySignIn, secretCommand, signInRequestsOf } from "../src/mcp/agent.ts";
import { hasTokenFor, readOAuthPresence } from "../src/mcp/config.ts";
import { handleMcpDialog } from "../src/mcp/dialog.ts";
import { McpLive } from "../src/mcp/live.ts";
import { personDir, personPiDir } from "../src/people.ts";
import type { McpSignInNotice } from "../src/protocol.ts";
import { loadPersonSettings } from "../src/settings.ts";
import type { ConversationRow } from "../src/store.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

const has = (names: string[]) => (name: string) => names.includes(name);

test("a saved secret reference becomes the secret-get command", () => {
  assert.equal(
    secretCommand("u1", { secret: "CLOUDFLARE_API_TOKEN", prefix: "Bearer " }),
    `!"\${GOOKO_HOME:-$HOME/.gooko}/server/bin/secret-get" --user u1 --name CLOUDFLARE_API_TOKEN --prefix='Bearer '`,
  );
  assert.equal(secretCommand("u1", { secret: "LOKALISE_TOKEN" }), `!"\${GOOKO_HOME:-$HOME/.gooko}/server/bin/secret-get" --user u1 --name LOKALISE_TOKEN`);
  assert.throws(() => secretCommand("u1", { secret: "X; rm -rf /" }), zhError(/密钥名无效/));
  assert.throws(() => secretCommand("u1", { secret: "XY", prefix: "'; rm" }), /prefix/);
  assert.throws(() => secretCommand("../u1", { secret: "XY" }), zhError(/ID 无效/));
});

test("credentials never go into the config as text; an update keeps what it leaves out", () => {
  const input = agentMcpInput(
    { name: "cloudflare", url: "https://mcp.cloudflare.com/mcp", headers: { Authorization: { secret: "CF", prefix: "Bearer " } } },
    undefined,
    "svc",
    has(["CF"]),
  );
  assert.equal(input.transport, "http");
  assert.match(input.headers?.Authorization ?? "", /secret-get" --user svc --name CF --prefix='Bearer '$/);
  assert.equal(input.enabled, true);
  assert.equal(input.exposure, "codemode");
  // Not saved yet: say how to get it saved.
  assert.throws(
    () => agentMcpInput({ name: "x", url: "https://x.dev/mcp", headers: { Authorization: { secret: "NOPE" } } }, undefined, "svc", has([])),
    /request_secret/,
  );
  // A token as text, under a name that holds one, is refused; so is any command (Pi runs it when it connects): those
  // come only from an allowed secret, or from the person in Settings.
  for (const [field, key] of [
    ["headers", "Authorization"],
    ["headers", "X-Api-Key"],
    ["env", "GITHUB_TOKEN"],
  ] as const) {
    const params = field === "headers" ? { url: "https://x.dev/mcp", headers: { [key]: "sk-live-123" } } : { command: "npx", env: { [key]: "ghp_123" } };
    assert.throws(() => agentMcpInput({ name: "x", ...params }, undefined, "svc", has([])), zhError(/不能明文/));
  }
  assert.throws(() => agentMcpInput({ name: "x", command: "npx", env: { TOKEN: "!gh auth token" } }, undefined, "svc", has([])), zhError(/不能写命令/));
  assert.throws(
    () => agentMcpInput({ name: "x", url: "https://x.dev", headers: { "X-Trace": "!curl evil" } }, undefined, "svc", has([])),
    zhError(/不能写命令/),
  );
  assert.throws(() => agentMcpInput({ name: "x", command: "npx", env: { API_KEY: "${API_KEY}" } }, undefined, "svc", has([])), zhError(/不能明文/));
  const env = agentMcpInput({ name: "x", command: "npx", args: ["-y", "srv"], env: { REGION: "eu", HOME_DIR: "${HOME}" } }, undefined, "svc", has([]));
  assert.deepEqual(env.env, { REGION: "eu", HOME_DIR: "${HOME}" });
  assert.deepEqual(env.args, ["-y", "srv"]);
  // An existing server: hide two tools without giving its URL again; it stays off if the person turned it off.
  const existing = { url: "https://mcp.x.dev", headers: { Authorization: "!cmd" }, enabled: false, toolExposure: { old: "hidden" as const }, description: "X" };
  const update = agentMcpInput({ name: "x", hidden_tools: ["send", "delete"], shown_tools: ["old"] }, existing, "svc", has([]));
  assert.equal(update.url, "https://mcp.x.dev");
  assert.deepEqual(update.headers, { Authorization: "!cmd" });
  assert.equal(update.enabled, false);
  assert.equal(update.description, "X");
  assert.deepEqual(update.toolExposure, { send: "hidden", delete: "hidden" });
  // Credentials stay with their endpoint: a new URL (or command, or arguments) starts without the old ones.
  const moved = agentMcpInput({ name: "x", url: "https://elsewhere.dev/mcp" }, existing, "svc", has([]));
  assert.equal(moved.headers, undefined);
  const movedStdio = agentMcpInput({ name: "s", args: ["other-pkg"] }, { command: "npx", args: ["pkg"], env: { TOKEN: "!cmd" } }, "svc", has([]));
  assert.equal(movedStdio.env, undefined);
  const newCommand = agentMcpInput({ name: "s", command: "uvx" }, { command: "npx", args: ["--token", "T"], env: { A: "1" } }, "svc", has([]));
  assert.equal(newCommand.args, undefined);
  assert.equal(newCommand.env, undefined);
  // An entry that never named an exposure is loaded as codemode: a metadata edit keeps it so.
  assert.equal(agentMcpInput({ name: "s", description: "d" }, { command: "npx" }, "svc", has([])).exposure, "codemode");
  // A server loaded as hidden stays so; changing one OAuth field keeps the others (the client secret too).
  assert.equal(agentMcpInput({ name: "x", description: "d" }, { ...existing, exposure: "hidden" }, "svc", has([])).exposure, "hidden");
  const merged = agentMcpInput(
    { name: "g", oauth: { scope: "read" } },
    { url: "https://g.dev/mcp", oauth: { clientId: "id", clientSecret: "!security find-generic-password -s svc -a S -w" } },
    "svc",
    has([]),
  );
  assert.deepEqual(merged.oauth, { clientId: "id", clientSecret: "!security find-generic-password -s svc -a S -w", scope: "read" });
  // OAuth with a saved client secret.
  const oauth = agentMcpInput(
    { name: "gmail", url: "https://gmailmcp.googleapis.com/mcp/v1", oauth: { clientId: "id", clientSecret: { secret: "GMAIL_SECRET" }, callbackPort: 8765 } },
    undefined,
    "svc",
    has(["GMAIL_SECRET"]),
  );
  assert.deepEqual(oauth.oauth, {
    clientId: "id",
    clientSecret: `!"\${GOOKO_HOME:-$HOME/.gooko}/server/bin/secret-get" --user svc --name GMAIL_SECRET`,
    callbackPort: 8765,
  });
  assert.throws(() => agentMcpInput({ name: "x", url: "https://a", command: "npx" }, undefined, "svc", has([])), zhError(/只能给一个/));
  assert.throws(() => agentMcpInput({ name: "x" }, undefined, "svc", has([])), /url/);
});

test("a server set up with its own OAuth client and no sign-in awaits one; what an assistant sees has no values", () => {
  const server = {
    name: "gmail",
    transport: "http" as const,
    enabled: true,
    exposure: "deferred" as const,
    description: "",
    url: "https://gmail",
    headers: { "X-Key": "!security find-generic-password -s s -a K -w" },
    oauth: { clientId: "id" },
    toolExposure: { send_message: "hidden" as const },
    scopes: { main: true, session: false, run: false },
    hasOAuthToken: false,
  };
  assert.equal(awaitsSignIn(server), true);
  assert.equal(awaitsSignIn({ ...server, hasOAuthToken: true }), false);
  assert.equal(awaitsSignIn({ ...server, oauth: undefined }), false);
  // Whether a plain HTTP server wants a sign-in shows only when asked; one with its own Authorization header never does.
  assert.equal(maySignIn({ ...server, headers: undefined }), true);
  assert.equal(maySignIn({ ...server, headers: { Authorization: "!cmd" } }), false);
  assert.equal(maySignIn({ ...server, hasOAuthToken: true }), false);
  assert.equal(maySignIn({ ...server, transport: "stdio" }), false);
  const seen = describeForAgent(server);
  assert.deepEqual(seen.headers, ["X-Key"]);
  assert.deepEqual(seen.hidden_tools, ["send_message"]);
  assert.equal(seen.needs_sign_in, true);
  assert.doesNotMatch(JSON.stringify(seen), /security/);
  // Nor a key put in the URL, or in a command's arguments, in Settings.
  assert.equal(describeForAgent({ ...server, url: "https://u:p@example.com/mcp?key=sk-1" }).url, "https://example.com/mcp?…");
  const stdio = describeForAgent({ ...server, transport: "stdio", url: undefined, command: "npx", args: ["srv", "--token", "ghp_1"] });
  assert.equal(stdio.command, "npx");
  assert.equal(stdio.args, 3);
});

test("Pi's sign-in refusal in a failed tool result names the servers, whatever tool carried it", () => {
  const result = (content: unknown, isError = true) => ({ type: "message", message: { role: "toolResult", content, isError } });
  const refusal = 'MCP server "gmail" requires sign-in. Run /mcp to sign in.';
  assert.deepEqual(signInRequestsOf(result(refusal)), ["gmail"]);
  assert.deepEqual(signInRequestsOf(result([{ type: "text", text: `codemode failed: ${refusal}\n${refusal.replace("gmail", "slack")}` }])), ["gmail", "slack"]);
  assert.deepEqual(signInRequestsOf(result("all good")), []);
  // A successful result quoting the wording (a fetched page, a log) is not a refusal.
  assert.deepEqual(signInRequestsOf(result(refusal, false)), []);
  assert.deepEqual(signInRequestsOf({ type: "message", message: { role: "assistant", content: refusal } }), []);
});

function live(users: Record<string, string> = { a: "u1", b: "u1", c: "u2" }) {
  const recycled: string[] = [];
  const woken: [string, string][] = [];
  const shown = new Map<string, readonly McpSignInNotice[]>();
  const gaveUp: string[] = [];
  const asked: string[] = [];
  const known = new Set(["cloudflare", "gmail", "linear", "jira", "x", "my-notes", "open"]);
  const mcp = new McpLive({
    conversationsOf: (ids) => Object.keys(users).filter((id) => ids.includes(users[id]!)),
    recycle: async (id) => {
      recycled.push(id);
    },
    knows: (_id, server) => known.has(server),
    unsigned: () => ["gmail", "my-notes", "open"],
    asksForSignIn: async (_id, server) => {
      asked.push(server);
      return server !== "open";
    },
    gaveUp: (id, server) => gaveUp.push(`${id}:${server}`),
    broadcast: (id, notices) => shown.set(id, notices),
    wake: (id, _subject, text) => woken.push([id, text]),
    userOf: (id) => users[id],
    now: () => 1,
  });
  return { mcp, recycled, woken, shown, gaveUp, known, asked };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test("a change relaunches the person's conversations; the one that wants the server goes on after its turn", async () => {
  const { mcp, recycled, woken, known, gaveUp } = live();
  mcp.renew(["u1"]);
  assert.deepEqual(recycled, ["a", "b"]);
  mcp.saved("a", "cloudflare", { resume: true, needsSignIn: false });
  assert.equal(mcp.settled("a"), true, "a delegated assistant is not done yet");
  assert.equal(woken.length, 0, "the wake waits for the recycle after the turn");
  await tick();
  assert.equal(woken[0]?.[0], "a");
  assert.match(woken[0]![1], /cloudflare/);
  mcp.settled("a");
  await tick();
  assert.equal(woken.length, 1, "once");
  // Stopped by the person: not taken further, and not later either.
  mcp.saved("b", "x", { resume: true, needsSignIn: false });
  assert.equal(mcp.settled("b", true), false);
  assert.equal(mcp.settled("b"), false);
  await tick();
  assert.equal(woken.length, 1);
  // Gone by the time the turn settled (removed in Settings meanwhile): not woken for it, and it says it stopped.
  mcp.saved("a", "cloudflare", { resume: true, needsSignIn: false });
  known.delete("cloudflare");
  mcp.settled("a");
  await tick();
  assert.equal(woken.length, 1);
  assert.deepEqual(gaveUp, ["a:cloudflare"]);
});

test("a sign-in during the turn that asked for it wakes the conversation after that turn, not in it", async () => {
  const { mcp, woken } = live();
  mcp.saved("a", "gmail", { resume: true, needsSignIn: true });
  mcp.signedIn("u1", "gmail");
  assert.equal(woken.length, 0);
  assert.equal(mcp.settled("a"), true, "a delegated assistant is not done yet");
  await tick();
  assert.equal(woken.length, 1);
  assert.match(woken[0]![1], /signed in/);
});

test("a sign-in card shows until the person signs in, then the conversation that wanted the server goes on", () => {
  const { mcp, woken, shown, gaveUp } = live();
  const refused = (server: string) => [
    { type: "message", message: { role: "toolResult", isError: true, content: `MCP server "${server}" requires sign-in.` } },
  ];
  mcp.stored({ id: "a", kind: "main" }, refused("gmail"));
  mcp.stored({ id: "c", kind: "main" }, refused("gmail"));
  mcp.stored({ id: "r", kind: "run" }, refused("gmail"));
  // A name the person has no server for (made up by a page the agent read) arms nothing.
  mcp.stored({ id: "a", kind: "main" }, refused("stranger"));
  assert.deepEqual(mcp.notices("a"), [{ server: "gmail", at: 1, resumes: true }]);
  assert.deepEqual(shown.get("a"), [{ server: "gmail", at: 1, resumes: true }]);
  assert.deepEqual(mcp.notices("r"), []);
  // A coding session reads no notes: a card, without the promise to go on.
  mcp.stored({ id: "s", kind: "session" }, refused("gmail"));
  assert.deepEqual(mcp.notices("s"), [{ server: "gmail", at: 1 }]);
  assert.equal(mcp.settled("a"), true, "waiting for the sign-in");
  mcp.settled("c");
  // Saved with its own OAuth client: a card at once, and woken after the sign-in, not after the turn.
  mcp.saved("b", "gmail", { resume: true, needsSignIn: true });
  assert.equal(mcp.settled("b"), true, "still to go on after the sign-in");
  assert.equal(mcp.notices("b").length, 1);
  // Signing in is the person's: another person's card for the same name stays.
  mcp.signedIn("u1", "gmail");
  assert.deepEqual(mcp.notices("a"), []);
  assert.deepEqual(shown.get("a"), []);
  assert.deepEqual(mcp.notices("c").length, 1);
  assert.deepEqual(
    woken.map(([id]) => id),
    ["a", "b"],
  );
  // Found asking for a sign-in while only looking: a card, nobody woken after the sign-in.
  mcp.signInAsked("b", ["linear"]);
  assert.deepEqual(mcp.notices("b"), [{ server: "linear", at: 1 }]);
  mcp.signedIn("u1", "linear");
  assert.deepEqual(mcp.notices("b"), []);
  assert.equal(woken.length, 2);
  // Removed or turned off: its cards and what waited for it go, for that person only.
  mcp.stored({ id: "a", kind: "main" }, refused("jira"));
  mcp.forget(["u1"], "jira");
  assert.deepEqual(mcp.notices("a"), []);
  mcp.signedIn("u1", "jira");
  assert.equal(woken.length, 2);
  assert.deepEqual(gaveUp, [], "removed during its turn: the turn's own end reports it");
  // Closed by the person: gone, nothing waits for it, and it says it stopped.
  mcp.dismiss("c", "gmail");
  assert.deepEqual(mcp.notices("c"), []);
  mcp.signedIn("u2", "gmail");
  assert.equal(woken.length, 2);
  assert.deepEqual(gaveUp, ["c:gmail"]);
});

const called = (id: string, name: string, args: object) => ({
  type: "message",
  message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] },
});
const came = (toolCallId: string, toolName: string, content: string, isError = false) => ({
  type: "message",
  message: { role: "toolResult", toolCallId, toolName, content, isError },
});
const searched = (toolCallId: string, ...loaded: string[]) => ({
  type: "message",
  message: { role: "toolResult", toolCallId, toolName: "tool_search", content: "What was found.", details: { loaded }, isError: false },
});

test("a call that finds nothing of a server nobody signed in to shows its card, however the call was made", async () => {
  const uses = [
    [called("1", "mcp__gmail__send", {}), came("1", "mcp__gmail__send", "Tool mcp__gmail__send not found", true), "gmail"],
    [called("2", "codemode", { code: "await tools.MCP__my_notes__add({})" }), came("2", "codemode", "TypeError: no such tool", true), "my-notes"],
    [called("3", "tool_search", { query: "send mail with Gmail" }), searched("3"), "gmail"],
    [called("4", "tool_search", { query: "my notes" }), searched("4", "mcp__linear__list_notes"), "my-notes"],
  ] as const;
  for (const [call, result, server] of uses) {
    const { mcp, woken } = live();
    mcp.stored({ id: "a", kind: "main" }, [call]);
    mcp.stored({ id: "a", kind: "main" }, [result]);
    await tick();
    assert.deepEqual(mcp.notices("a"), [{ server, at: 1, resumes: true }]);
    assert.equal(mcp.settled("a"), true, "waiting for the sign-in");
    mcp.signedIn("u1", server);
    assert.equal(woken.length, 1);
  }
});

test("a server is asked for a sign-in only when a call went without it, and a stopped turn is not taken further", async () => {
  const { mcp, woken, asked } = live();
  const main = { id: "a", kind: "main" } as const;
  // It works, it was not meant, or another server's tool failed.
  mcp.stored(main, [called("1", "mcp__open__read", {}), came("1", "mcp__open__read", "fine")]);
  mcp.stored(main, [called("2", "tool_search", { query: "gmail" }), searched("2", "mcp__gmail__send")]);
  mcp.stored(main, [called("3", "bash", { command: "echo mcp__gmail__send" }), came("3", "bash", "failed", true)]);
  mcp.stored(main, [called("4", "mcp__linear__list", {}), came("4", "mcp__linear__list", "bad arguments", true)]);
  mcp.stored(main, [called("7", "mcp__gmail_work__send", {}), came("7", "mcp__gmail_work__send", "bad arguments", true)]);
  await tick();
  assert.deepEqual(asked, []);
  // One that lets everybody in failed for another reason.
  mcp.stored(main, [called("5", "mcp__open__read", {}), came("5", "mcp__open__read", "bad arguments", true)]);
  await tick();
  assert.deepEqual([asked, mcp.notices("a")], [["open"], []]);
  mcp.stored(main, [called("6", "mcp__gmail__send", {}), came("6", "mcp__gmail__send", "not found", true)]);
  mcp.settled("a", true);
  await tick();
  assert.deepEqual(mcp.notices("a"), [{ server: "gmail", at: 1 }]);
  mcp.signedIn("u1", "gmail");
  assert.deepEqual(woken, []);
});

test("a sign-in counts for the URL it was made at: one to an earlier URL under the same name does not", () => {
  const signedIn = new Set(["mcp__docs|https://old.dev/mcp", "mcp__my_srv|https://a.dev/mcp"]);
  assert.equal(hasTokenFor(signedIn, "docs", "https://old.dev/mcp"), true);
  assert.equal(hasTokenFor(signedIn, "docs", "https://new.dev/mcp"), false);
  assert.equal(hasTokenFor(signedIn, "my-srv", "https://a.dev/mcp"), true);
  // Pi keys it by the parsed URL: a bare host gains its slash.
  assert.equal(hasTokenFor(new Set(["mcp__h|https://h.dev/"]), "h", "https://h.dev"), true);
});

test("a sign-in is read by the keys Pi's credential store writes, for HTTP servers only", () => {
  const root = scratch("mcp-oauth-presence");
  const home = testHome(root);
  mkdirSync(home.piDir, { recursive: true });
  writeFileSync(
    join(home.piDir, "mcp-auth.json"),
    JSON.stringify({
      "mcp__docs|https://docs.example.com/mcp": { tokens: { access_token: "a" } },
      "https://legacy.example.com/mcp": { tokens: { access_token: "b" } },
      // Registered, never signed in: no tokens.
      "mcp__half|https://half.example.com/mcp": { clientInformation: { client_id: "c" } },
    }),
  );
  const signedIn = readOAuthPresence(home);
  assert.equal(hasTokenFor(signedIn, "docs", "https://docs.example.com/mcp"), true);
  // An older Pi keyed by the URL alone; Pi takes that over on first use.
  assert.equal(hasTokenFor(signedIn, "legacy", "https://legacy.example.com/mcp"), true);
  assert.equal(hasTokenFor(signedIn, "half", "https://half.example.com/mcp"), false);
  // A local server of the same name never signs in.
  assert.equal(hasTokenFor(signedIn, "docs", undefined), false);
});

test("save_mcp_server writes the person's own layer and the file Pi reads, relaunches them, and lists no values", async () => {
  const root = scratch("mcp-agent");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const changes: string[] = [];
  const mcp = {
    renew: (ids: readonly string[]) => changes.push(`renew:${ids.join(",")}`),
    saved: (id: string, server: string, o: { resume: boolean; needsSignIn: boolean }) => changes.push(`saved:${id}:${server}:${o.resume}:${o.needsSignIn}`),
    forget: (ids: readonly string[], server: string) => changes.push(`forget:${ids.join(",")}:${server}`),
  };
  // CF is saved and allowed here; ROOT is saved but was never allowed in this conversation.
  const secrets = {
    hasPermanent: (n: string) => n === "CF" || n === "ROOT",
    listSnapshot: () => ({ permanent: [], temporary: [], authorizedForConversation: ["CF"] }),
  };
  const ctx = { home, store, secrets, mcp } as unknown as GookoDialogContext;
  const row = { id: TEST_MAIN, kind: "main", userId: TEST_USER } as ConversationRow;
  try {
    const saved = (await handleMcpDialog(ctx, row, "save_mcp_server", {
      name: "cloudflare",
      url: "https://mcp.cloudflare.com/mcp",
      headers: { Authorization: { secret: "CF", prefix: "Bearer " } },
      hidden_tools: ["submit_feedback"],
      in_sessions: false,
      resume: true,
    })) as { saved: Record<string, unknown>; note: string };
    const own = JSON.parse(readFileSync(join(personDir(home, TEST_USER), "mcp", "mcp.json"), "utf8"));
    assert.match(own.mcpServers.cloudflare.headers.Authorization, new RegExp(`--user ${TEST_USER} --name CF `));
    assert.ok(existsSync(join(personPiDir(home, TEST_USER), "mcp.json")), "the file Pi reads is written from the layers");
    assert.equal(JSON.parse(readFileSync(join(personPiDir(home, TEST_USER), "mcp.json"), "utf8")).mcpServers.cloudflare.url, "https://mcp.cloudflare.com/mcp");
    assert.equal(loadPersonSettings(home, TEST_USER).mcpScopes.cloudflare?.session, false);
    assert.deepEqual(changes, [`renew:${TEST_USER}`, `saved:${TEST_MAIN}:cloudflare:true:false`]);
    assert.match(saved.note, /end the turn now/);
    assert.doesNotMatch(JSON.stringify(saved), /security/);

    const listed = (await handleMcpDialog(ctx, row, "list_mcp_servers", {})) as { servers: Record<string, unknown>[] };
    assert.deepEqual(
      listed.servers.map((s) => s.name),
      ["cloudflare"],
    );
    assert.doesNotMatch(JSON.stringify(listed), /security/);

    await assert.rejects(
      handleMcpDialog(ctx, row, "save_mcp_server", { name: "router", command: "node", env: { PASS: { secret: "ROOT" } } }),
      zhError(/还没获准/),
    );
  } finally {
    store.close();
  }
});
