import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { McpLoginManager } from "../src/mcp/runtime.ts";
import { scratch, testHome } from "./helpers.ts";

// A stand-in for `pi mcp login`: prints a sign-in link, waits for the browser, and exits 0 when stopped – the case
// where only the cancelled flag keeps the login from reading as signed in.
// The handler goes in before the link: the manager may stop it the moment it reads the link.
const FAKE_PI = `
process.on("SIGTERM", () => {
  require("node:fs").writeFileSync(process.env.FAKE_PI_STOPPED, "");
  process.exit(0);
});
process.stdout.write("Open https://auth.example.com/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A1%2Fcb\\n");
setInterval(() => {}, 1000);
`;

test("closing a sign-in that hasn't finished cancels it, and it stays cancelled", async () => {
  const root = scratch("mcp-login");
  const cli = join(root, "fake-pi.cjs");
  const stopped = join(root, "stopped");
  writeFileSync(cli, FAKE_PI);
  const home = testHome(root);
  const manager = new McpLoginManager(cli);
  const signedIn: string[] = [];
  manager.onSignedIn = (_dir, server) => signedIn.push(server);

  const started = await manager.start(home, "linear", { ...process.env, FAKE_PI_STOPPED: stopped }, { language: "en" });
  assert.equal(started.state, "waiting");
  assert.match(started.authUrl ?? "", /^https:\/\/auth\.example\.com\//);

  assert.equal(manager.cancel(join(root, "someone-else"), started.loginId), false, "only the person who started it");
  assert.equal(manager.cancel(home.piDir, started.loginId), true);
  assert.deepEqual(manager.status(home.piDir, started.loginId), { state: "error", authUrl: started.authUrl, message: "Sign-in cancelled" });

  // The child exits 0 on SIGTERM; it still isn't a sign-in.
  for (let i = 0; i < 100 && !existsSync(stopped); i += 1) await new Promise((r) => setTimeout(r, 50));
  assert.ok(existsSync(stopped), "the child was stopped");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(manager.status(home.piDir, started.loginId).state, "error");
  assert.equal(manager.status(home.piDir, started.loginId).message, "Sign-in cancelled");
  assert.deepEqual(signedIn, []);
  assert.equal(manager.cancel(home.piDir, started.loginId), false, "already over");
});

// A stand-in for `pi mcp login` that finds it can connect: it exits 0 without showing a sign-in link (Pi also prints a
// line about it, deliberately left out here: the outcome is read from the link and the stored sign-in, not the words).
const FAKE_PI_CONNECTED = `process.stdout.write("ok\\n"); process.exit(0);`;

test("a login that ends without a sign-in link: signed in only when Pi has a sign-in stored for it", async () => {
  for (const stored of [false, true]) {
    const root = scratch("mcp-login-connected");
    const cli = join(root, "fake-pi.cjs");
    writeFileSync(cli, FAKE_PI_CONNECTED);
    const home = testHome(root);
    mkdirSync(home.piDir, { recursive: true });
    writeFileSync(join(home.piDir, "mcp.json"), JSON.stringify({ mcpServers: { linear: { url: "https://mcp.example.com/mcp" } } }));
    if (stored) {
      writeFileSync(join(home.piDir, "mcp-auth.json"), JSON.stringify({ "mcp__linear|https://mcp.example.com/mcp": { tokens: { access_token: "t" } } }));
    }
    const manager = new McpLoginManager(cli);
    const signedIn: string[] = [];
    manager.onSignedIn = (_dir, server) => signedIn.push(server);
    const started = await manager.start(home, "linear", process.env, { language: "en" });
    for (let i = 0; i < 100 && manager.status(home.piDir, started.loginId).state === "starting"; i += 1) await new Promise((r) => setTimeout(r, 20));
    const status = manager.status(home.piDir, started.loginId, "en");
    if (stored) assert.deepEqual([status.state, status.message], ["done", "Signed in"]);
    else assert.deepEqual([status.state, status.message], ["error", "This integration doesn’t require signing in"]);
    assert.deepEqual(signedIn, ["linear"]);
    manager.stop();
  }
});

// A stand-in for `pi mcp login` that waits on a loopback listener like Pi's and exits 0 once the callback with the
// right state arrives there; its stdin is not read (Pi reads a paste only from a terminal).
const FAKE_PI_LOOPBACK = `
const http = require("node:http");
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname !== "/callback" || url.searchParams.get("state") !== "s1") { res.writeHead(400).end(); return; }
  res.writeHead(200).end("ok");
  server.close(() => process.exit(0));
  server.closeAllConnections(); // as Pi's callback server does once the sign-in ends
});
server.listen(0, "127.0.0.1", () => {
  const redirect = "http://127.0.0.1:" + server.address().port + "/callback";
  process.stdout.write('Sign in to MCP server "linear" in your browser:\\nhttps://auth.example.com/authorize?state=s1&redirect_uri=' + encodeURIComponent(redirect) + "\\n");
});
`;

test("a pasted callback URL reaches the sign-in's loopback listener, and a wrong one says why", async () => {
  const root = scratch("mcp-login-loopback");
  const cli = join(root, "fake-pi.cjs");
  writeFileSync(cli, FAKE_PI_LOOPBACK);
  const home = testHome(root);
  const manager = new McpLoginManager(cli);
  const started = await manager.start(home, "linear", process.env, { language: "en" });
  assert.equal(started.state, "waiting");
  const redirect = new URL(new URL(started.authUrl!).searchParams.get("redirect_uri")!);

  // The listener refuses a callback of another sign-in: the login keeps waiting for the right one.
  await assert.rejects(manager.complete(home.piDir, started.loginId, `${redirect.href}?code=c&state=other`, "en"), /HTTP 400/);
  assert.equal(manager.status(home.piDir, started.loginId, "en").message, "Waiting for browser sign-in");

  const done = await manager.complete(home.piDir, started.loginId, `${redirect.href}?code=c&state=s1`, "en");
  assert.deepEqual(done, { state: "done", message: "Signed in" });
  manager.stop();
});
