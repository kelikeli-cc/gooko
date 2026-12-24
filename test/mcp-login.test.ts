import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { McpRefreshLockBusyError } from "@earendil-works/pi-mcp/oauth";
import type { GookoHome } from "../src/home.ts";
import { secretCommand } from "../src/mcp/agent.ts";
import { configValue } from "../src/mcp/config-value.ts";
import { signInStore } from "../src/mcp/oauth-store.ts";
import { McpLoginManager, probeMcpServers } from "../src/mcp/runtime.ts";
import { scratch, testHome, within } from "./helpers.ts";

const env = { PATH: process.env.PATH, HOME: process.env.HOME };

const bodyOf = async (req: IncomingMessage) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
};

/**
 * An MCP server that wants an OAuth sign-in, and the authorization server it names, on loopback. A refresh token works
 * once. `documents`: clients may name themselves by a document on the web instead of registering.
 */
async function lockedServer(t: TestContext, { documents = false, open = false, clientSecret = "" } = {}) {
  const codes = new Map<string, URLSearchParams>();
  const valid = { access: new Set<string>(), refresh: new Map<string, string>() };
  const seen = { grants: [] as string[], registered: 0, tokenDelayMs: 0 };
  let n = 0;
  const server = createServer(async (req, res) => {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const url = new URL(req.url ?? "/", base);
    const body = await bodyOf(req);
    const json = (status: number, value: unknown, headers = {}) =>
      res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value));
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
    if (url.pathname.startsWith("/.well-known/oauth-authorization-server"))
      return json(200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
        ...(documents ? { client_id_metadata_document_supported: true } : {}),
      });
    if (url.pathname === "/register") {
      seen.registered += 1;
      return json(201, { ...JSON.parse(body), client_id: `client-${++n}` });
    }
    if (url.pathname === "/authorize") {
      const code = `code-${++n}`;
      codes.set(code, url.searchParams);
      const back = new URL(url.searchParams.get("redirect_uri")!);
      back.searchParams.set("code", code);
      back.searchParams.set("state", url.searchParams.get("state")!);
      return res.writeHead(302, { location: back.href }).end();
    }
    if (url.pathname === "/token") {
      const form = new URLSearchParams(body);
      const client = form.get("client_id")!;
      seen.grants.push(form.get("grant_type")!);
      if (seen.tokenDelayMs) await new Promise((r) => setTimeout(r, seen.tokenDelayMs));
      if (clientSecret && form.get("client_secret") !== clientSecret) return json(401, { error: "invalid_client" });
      if (form.get("grant_type") === "authorization_code") {
        const asked = codes.get(form.get("code")!);
        const challenge = createHash("sha256").update(form.get("code_verifier")!).digest("base64url");
        if (asked?.get("client_id") !== client || asked.get("code_challenge") !== challenge || asked.get("redirect_uri") !== form.get("redirect_uri"))
          return json(400, { error: "invalid_grant" });
      } else if (valid.refresh.get(form.get("refresh_token")!) !== client) return json(400, { error: "invalid_grant" });
      valid.refresh.delete(form.get("refresh_token") ?? "");
      const tokens = { access_token: `access-${++n}`, refresh_token: `refresh-${n}` };
      valid.access.add(tokens.access_token);
      valid.refresh.set(tokens.refresh_token, client);
      return json(200, { ...tokens, token_type: "Bearer", expires_in: 3600 });
    }
    if (!open && !valid.access.has(req.headers.authorization?.replace("Bearer ", "") ?? ""))
      return json(401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` });
    if (req.method !== "POST") return res.writeHead(405).end();
    const { id, method, params } = JSON.parse(body);
    if (id === undefined) return res.writeHead(202).end();
    if (method === "initialize")
      return json(200, {
        jsonrpc: "2.0",
        id,
        result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "locked", version: "1" } },
      });
    if (method === "tools/list") return json(200, { jsonrpc: "2.0", id, result: { tools: [{ name: "look", inputSchema: { type: "object" } }] } });
    json(200, { jsonrpc: "2.0", id, error: { code: -32601, message: "no such method" } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    seen,
    /** Every access token out there stops working, as when it expires. */
    expire: () => valid.access.clear(),
  };
}

function personWith(t: TestContext, name: string, mcpServers: Record<string, unknown>) {
  const home: GookoHome = testHome(scratch(name));
  mkdirSync(home.piDir, { recursive: true });
  writeFileSync(join(home.piDir, "mcp.json"), JSON.stringify({ mcpServers }));
  const manager = new McpLoginManager();
  t.after(() => manager.stop());
  const signedIn: string[] = [];
  manager.onSignedIn = (_dir, server) => signedIn.push(server);
  const ended = (loginId: string) =>
    within(
      (async () => {
        for (;;) {
          const { state, message } = manager.status(home.piDir, loginId, "en");
          if (state === "done" || state === "error") return { state, message };
          await new Promise((r) => setTimeout(r, 20));
        }
      })(),
      20_000,
      "the sign-in to end",
    );
  return { home, manager, signedIn, ended, start: (server: string) => manager.start(home, server, env, { language: "en" }) };
}

/** Where the authorization page sends the browser after the person agrees. */
const agreed = async (authUrl: string | undefined) => {
  const page = await fetch(authUrl!, { redirect: "manual" });
  return page.headers.get("location")!;
};

for (const documents of [false, true]) {
  test(`Pi uses and refreshes a sign-in made here, and one it refreshed works here (${documents ? "a client named by its document" : "a registered client"})`, async (t) => {
    const server = await lockedServer(t, { documents });
    const person = personWith(t, "mcp-login", { "my-docs": { url: server.url } });
    const { home, manager } = person;
    const probed = async () => (await probeMcpServers(home, env)).servers.map(({ name, state, tools }) => [name, state, tools.length]);

    const started = await person.start("my-docs");
    assert.equal(started.state, "waiting", started.message);
    assert.equal((await fetch(await agreed(started.authUrl))).status, 200, "the browser lands on a page");
    assert.deepEqual(await person.ended(started.loginId), { state: "done", message: "Signed in" });
    assert.deepEqual(person.signedIn, ["my-docs"]);
    assert.equal(server.seen.registered, documents ? 0 : 1);

    assert.deepEqual(await probed(), [["my-docs", "connected", 1]]);
    server.expire();
    assert.deepEqual(await probed(), [["my-docs", "connected", 1]], "Pi refreshed it");
    assert.deepEqual(server.seen.grants, ["authorization_code", "refresh_token"]);

    // Asked again with the token Pi stored, expired since: refreshed, with no page to open.
    server.expire();
    const again = await person.start("my-docs");
    assert.deepEqual(await person.ended(again.loginId), { state: "done", message: "Signed in" });
    assert.equal(manager.status(home.piDir, again.loginId).authUrl, undefined);
    assert.deepEqual(server.seen.grants, ["authorization_code", "refresh_token", "refresh_token"]);

    await manager.logout(home, "my-docs");
    assert.deepEqual(await probed(), [["my-docs", "needs-auth", 0]]);
  });
}

test("a pasted callback URL finishes the sign-in, and one of another sign-in says why and leaves it waiting", async (t) => {
  const server = await lockedServer(t);
  const { home, manager, start } = personWith(t, "mcp-login-paste", { linear: { url: server.url } });
  const started = await start("linear");
  assert.equal(started.state, "waiting", started.message);
  const redirect = await agreed(started.authUrl);
  const other = new URL(redirect);
  other.searchParams.set("state", "other");

  await assert.rejects(manager.complete(home.piDir, started.loginId, other.href, "en"), /HTTP 400/);
  assert.equal(manager.status(home.piDir, started.loginId, "en").message, "Waiting for browser sign-in");

  assert.deepEqual(await manager.complete(home.piDir, started.loginId, redirect, "en"), { state: "done", message: "Signed in" });
});

test("closing a sign-in that hasn't finished cancels it, and it stays cancelled", async (t) => {
  const server = await lockedServer(t);
  const { home, manager, signedIn, start } = personWith(t, "mcp-login-cancel", { linear: { url: server.url } });
  const started = await start("linear");
  const redirect = await agreed(started.authUrl);

  assert.equal(manager.cancel(join(home.root, "someone-else"), started.loginId), false, "only the person who started it");
  assert.equal(manager.cancel(home.piDir, started.loginId), true);
  // The browser comes back after all: nothing listens any more.
  await within(
    (async () => {
      while (
        await fetch(new URL("/", redirect)).then(
          () => true,
          () => false,
        )
      )
        await new Promise((r) => setTimeout(r, 20));
    })(),
    2_500,
    "the worker to stop by itself",
  );
  assert.deepEqual(manager.status(home.piDir, started.loginId), { state: "error", authUrl: started.authUrl, message: "Sign-in cancelled" });
  assert.deepEqual(signedIn, []);
  assert.equal(manager.cancel(home.piDir, started.loginId), false, "already over");
});

test("a sign-in cancelled while its stored one is refreshed keeps the new tokens: the old refresh token is spent", async (t) => {
  const server = await lockedServer(t);
  const { home, manager, start, ended } = personWith(t, "mcp-login-cancel-refresh", { linear: { url: server.url } });
  const first = await start("linear");
  await fetch(await agreed(first.authUrl));
  assert.equal((await ended(first.loginId)).state, "done");

  server.expire();
  server.seen.tokenDelayMs = 3_500;
  const starting = start("linear");
  await within(
    (async () => {
      while (server.seen.grants.length < 2) await new Promise((r) => setTimeout(r, 10));
    })(),
    10_000,
    "the refresh",
  );
  // Settings closes it before it has a page to show; a newer sign-in takes its place and reads what was saved.
  const second = await start("linear");
  await starting;
  assert.deepEqual(await ended(second.loginId), { state: "done", message: "Signed in" });
  assert.deepEqual(server.seen.grants, ["authorization_code", "refresh_token"], "refreshed once, and no new page");
  assert.equal(manager.status(home.piDir, second.loginId).authUrl, undefined);
});

test("a sign-in started again listens on the port its server is registered with", async (t) => {
  const server = await lockedServer(t);
  const spare = createServer();
  await new Promise<void>((resolve) => spare.listen(0, "127.0.0.1", resolve));
  const { port } = spare.address() as AddressInfo;
  await new Promise((resolve) => spare.close(resolve));
  const { start, ended } = personWith(t, "mcp-login-port", { slack: { url: server.url, oauth: { callbackPort: port } } });
  assert.equal((await start("slack")).state, "waiting");
  const again = await start("slack");
  assert.equal(again.state, "waiting", again.message);
  const redirect = await agreed(again.authUrl);
  assert.equal(new URL(redirect).port, String(port));
  await fetch(redirect);
  assert.equal((await ended(again.loginId)).state, "done");
});

test("a server that connects without a sign-in, one that signs in another way and one that is down each say so", async (t) => {
  const server = await lockedServer(t, { open: true });
  const { signedIn, start, ended } = personWith(t, "mcp-login-none", {
    open: { url: server.url },
    keyed: { url: server.url, headers: { Authorization: "Bearer x" } },
    down: { url: "http://127.0.0.1:1/mcp" },
  });
  const result = async (name: string) => ended((await start(name)).loginId);
  assert.deepEqual(await result("open"), { state: "error", message: "This integration doesn’t require signing in" });
  assert.deepEqual(await result("keyed"), { state: "error", message: "This integration doesn’t use browser sign-in" });
  const down = await result("down");
  assert.equal(down.state, "error");
  assert.match(down.message, /^Couldn’t connect: /);
  assert.deepEqual(signedIn, []);
});

test("a client of one's own signs in with the secret and the callback address mcp.json names", async (t) => {
  const server = await lockedServer(t, { clientSecret: "from-the-vault" });
  const oauth = { clientId: "own", clientSecret: "!printf from-the-vault", callbackUrl: "http://localhost/oauth/back" };
  const { home, manager, start, ended } = personWith(t, "mcp-login-own-client", {
    own: { url: server.url, oauth },
    broken: { url: server.url, oauth: { ...oauth, clientSecret: "!exit 1" } },
    gone: { url: server.url, oauth: { ...oauth, clientSecret: secretCommand("alice", { secret: "DOCS_SECRET" }) } },
  });
  const started = await start("own");
  assert.equal(new URL(started.authUrl!).searchParams.get("client_id"), "own");
  const redirect = await agreed(started.authUrl);
  assert.match(redirect, /^http:\/\/localhost:\d+\/oauth\/back\?/);
  await fetch(redirect);
  assert.deepEqual(await ended(started.loginId), { state: "done", message: "Signed in" });
  assert.equal(server.seen.registered, 0);

  const broken = await ended((await start("broken")).loginId);
  assert.match(broken.message, /^Sign-in failed: .*oauth\.clientSecret/);
  assert.doesNotMatch(broken.message, /exit 1/, "the command stays on the server");
  // Everyone an integration is shared with reads this: which secret, not whose.
  const gone = await ended((await manager.start(home, "gone", { ...env, GOOKO_HOME: home.root })).loginId);
  assert.match(gone.message, /DOCS_SECRET/);
  assert.doesNotMatch(gone.message, /alice|secret-get/);
});

test("the sign-in's requests go through Gooko's proxy", async (t) => {
  const asked: string[] = [];
  const proxy = createServer((req, res) => {
    asked.push(req.url ?? "");
    res.writeHead(404).end();
  });
  proxy.on("connect", (req, socket) => {
    asked.push(req.url ?? "");
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => proxy.close());
  const { home, manager, ended } = personWith(t, "mcp-login-proxy", { far: { url: "https://mcp.example.com/mcp" } });
  const address = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const { loginId } = await manager.start(home, "far", { ...env, HTTPS_PROXY: address, HTTP_PROXY: address });
  assert.equal((await ended(loginId)).state, "error");
  assert.equal(asked[0], "mcp.example.com:443");
});

test("a sign-in is saved beside the others: it waits for Pi's lock, takes one left behind, and never drops an entry", async (t) => {
  const { home } = personWith(t, "mcp-login-store", {});
  const file = join(home.piDir, "mcp-auth.json");
  const read = () => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const url = "https://mcp.example.com/mcp";
  const state = { serverUrl: url, tokens: { access_token: "a", token_type: "Bearer" } };

  const save = async (name: string) => signInStore(home, name, url).save(state);
  await Promise.all(["one", "two", "three", "four"].map(save));
  assert.deepEqual(Object.keys(read()).sort(), ["four", "one", "three", "two"].map((name) => `mcp__${name}|${url}`).sort());

  // A conversation's Pi holds the file: written only once it lets go.
  mkdirSync(`${file}.lock`);
  const saving = save("late");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(read()[`mcp__late|${url}`], undefined);
  // It died holding it.
  const old = new Date(Date.now() - 11_000);
  utimesSync(`${file}.lock`, old, old);
  await within(saving, 2_000, "the lock left behind");
  assert.ok(read()[`mcp__late|${url}`]);
  assert.equal(existsSync(`${file}.lock`), false);

  // An entry of an older Pi, by URL alone, goes to the first server that reads it, and signing out leaves the rest.
  writeFileSync(file, JSON.stringify({ [url]: state, other: state }));
  assert.deepEqual(await signInStore(home, "one", url).load(), state);
  assert.deepEqual(Object.keys(read()).sort(), [`mcp__one|${url}`, "other"]);
  assert.equal(await signInStore(home, "one", url).remove(), true);
  assert.deepEqual(Object.keys(read()), ["other"]);
});

type FsCall = (path: string, ...rest: unknown[]) => unknown;

/** `node:fs` with `method` as `replace` makes it, for the modules under test too. */
function patchFs(t: TestContext, method: "writeFileSync" | "statSync", replace: (original: FsCall) => FsCall): () => void {
  const mocked = t.mock.method(fs, method, replace(fs[method] as FsCall) as never);
  syncBuiltinESMExports();
  const restore = () => {
    mocked.mock.restore();
    syncBuiltinESMExports();
  };
  t.after(restore);
  return restore;
}

test("a sign-in another process stores just as the file is made is not wiped", async (t) => {
  const { home } = personWith(t, "mcp-login-first", {});
  const file = join(home.piDir, "mcp-auth.json");
  let raced = false;
  patchFs(t, "writeFileSync", (write) => (path, ...rest) => {
    if (path === file && !raced) {
      raced = true;
      write(file, JSON.stringify({ other: { serverUrl: "https://other.example.com" } }));
    }
    return write(path, ...rest);
  });
  const url = "https://mcp.example.com/mcp";
  await signInStore(home, "one", url).save({ serverUrl: url });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, "utf8"))).sort(), [`mcp__one|${url}`, "other"]);
});

test("two processes never hold the lock of the sign-ins at once", async (t) => {
  const { home } = personWith(t, "mcp-login-locks", {});
  const url = "https://mcp.example.com/mcp";
  const store = signInStore(home, "one", url);
  await store.save({ serverUrl: url });
  const file = join(home.piDir, "mcp-auth.json");
  // Beside the file itself, as Pi has it: the temporary folder is a link on a Mac.
  const lock = `${realpathSync(file)}.lock`;
  const old = new Date(Date.now() - 11_000);

  // One left behind: another waiter takes it over between this one's look and its own try.
  mkdirSync(lock);
  utimesSync(lock, old, old);
  let looks = 0;
  const restore = patchFs(t, "statSync", (stat) => (path, ...rest) => {
    const seen = stat(path, ...rest);
    if (path === lock && looks++ === 0) {
      rmdirSync(lock);
      mkdirSync(lock);
    }
    return seen;
  });
  let saved = false;
  const saving = (async () => {
    await store.save({ serverUrl: url, oauthState: "late" });
    saved = true;
  })();
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(looks > 1);
  assert.equal(saved, false, "the other one holds it");
  assert.ok(existsSync(lock));
  restore();
  rmdirSync(lock);
  await within(saving, 2_000, "the lock let go");
  assert.deepEqual(
    readdirSync(home.piDir).filter((name) => name.includes(".lock")),
    [],
  );

  // This one stood still for so long that another took its lock over: that one's stays.
  let refreshLock = "";
  await store.withRefreshLock(async () => {
    refreshLock = join(home.piDir, readdirSync(home.piDir).find((name) => name.endsWith(".lock"))!);
    rmdirSync(refreshLock);
    await new Promise((r) => setTimeout(r, 5));
    mkdirSync(refreshLock);
  });
  assert.ok(existsSync(refreshLock));
});

test("sign-ins that stay locked fail the sign-in, not only its refresh", async (t) => {
  const { home } = personWith(t, "mcp-login-busy", {});
  const url = "https://mcp.example.com/mcp";
  const store = signInStore(home, "one", url);
  await store.save({ serverUrl: url });
  const lock = join(home.piDir, "mcp-auth.json.lock");
  mkdirSync(lock);
  const later = new Date(Date.now() + 60_000);
  utimesSync(lock, later, later);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const loading = (async () => store.load())();
  t.mock.timers.tick(16_000);
  // Pi takes its own busy error for a refresh somebody else is making, and sends the person to the browser.
  await assert.rejects(loading, (error: unknown) => !(error instanceof McpRefreshLockBusyError));
});

test("a header or client secret reads as Pi reads it", () => {
  process.env.MCP_LOGIN_TEST = "v";
  assert.equal(configValue("a $MCP_LOGIN_TEST-$" + "{MCP_LOGIN_TEST}$$x$!y $ 5", "it"), "a v-v$x!y $ 5");
  assert.equal(configValue("!echo ' out '", "it"), "out");
  assert.throws(() => configValue("$MCP_LOGIN_NONE", "header"), /^Error: Failed to resolve header from environment variable: MCP_LOGIN_NONE$/);
  assert.throws(() => configValue("!true", "it"), /from shell command: true$/);
});
