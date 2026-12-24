import assert from "node:assert/strict";
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ConversationHost } from "../src/conversations.ts";
import { jsonLines } from "../src/jsonl.ts";
import { failingSignIns, ModelAuthLive } from "../src/model-auth/live.ts";
import { ModelAuthManager } from "../src/model-auth/manager.ts";
import { hostPiAuth, linkPiAuth, piLinkState, repairPiLink, unlinkPiAuth } from "../src/model-auth/pi-link.ts";
import { loadSettings, saveSettings } from "../src/settings.ts";
import { scratch, TEST_MAIN, testHome, testStore, zhError } from "./helpers.ts";

const authFile = (piDir: string) => join(piDir, "auth.json");
const readAuth = (piDir: string) => JSON.parse(readFileSync(authFile(piDir), "utf8")) as Record<string, { type: string; key?: string }>;

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test("an API key login asks for the key, stores it in Gooko's Pi directory and can be signed out", async () => {
  const home = testHome(scratch("model-auth-key"));
  const changes: (string | undefined)[] = [];
  const auth = new ModelAuthManager(home, (change) => changes.push(change.provider));
  const started = await auth.start("deepseek", "api_key");
  assert.equal(started.state, "waiting");
  assert.equal(started.prompt?.type, "secret");
  await assert.rejects(auth.answer(started.loginId, started.prompt!.id + 1, "sk-x"), zhError(/已经回答过/));
  const done = await auth.answer(started.loginId, started.prompt!.id, "sk-test-key");
  // Done once the key is saved; the model list is fetched after (through the test home's closed proxy port: a warning).
  assert.equal(done.state, "done");
  assert.deepEqual(changes, ["deepseek"]);
  assert.equal(readAuth(home.piDir).deepseek?.key, "sk-test-key");
  await until(() => !auth.status(started.loginId).refreshing, "the model list fetch");
  assert.ok(auth.status(started.loginId).warning);
  // What the app sees never carries the key.
  assert.doesNotMatch(JSON.stringify(auth.status(started.loginId)), /sk-test-key/);
  const listed = (await auth.providers()).find((p) => p.id === "deepseek");
  assert.equal(listed?.stored, "api_key");
  assert.equal(listed?.configured, true);
  await auth.logout("deepseek");
  assert.deepEqual(changes, ["deepseek", "deepseek"]);
  assert.equal(readAuth(home.piDir).deepseek, undefined);
  await assert.rejects(auth.logout("../x"), zhError(/没有这个模型服务商/));
});

test("signing in to a provider with nothing on the owner's model list puts its main models there; one with a model on keeps the choice", async () => {
  const home = testHome(scratch("model-auth-offer"));
  const auth = new ModelAuthManager(home, () => undefined);
  const signIn = async () => {
    const { loginId, prompt } = await auth.start("deepseek", "api_key");
    await auth.answer(loginId, prompt!.id, "sk-test-key");
    await until(() => !auth.status(loginId).refreshing, "the model list fetch");
    return auth.status(loginId).turnedOn;
  };
  // Without a list every model is offered: signing in must not start one.
  assert.equal(await signIn(), undefined);
  assert.deepEqual(loadSettings(home).models, []);

  saveSettings(home, { model: "anthropic/claude-opus-5-6", models: ["anthropic/claude-opus-5-6"] });
  const turnedOn = await signIn();
  const [first, ...added] = loadSettings(home).models;
  assert.equal(first, "anthropic/claude-opus-5-6");
  assert.equal(turnedOn, added.length);
  assert.ok(added.length > 0 && added.every((ref) => ref.startsWith("deepseek/")));

  saveSettings(home, { models: ["anthropic/claude-opus-5-6", added[0]] });
  assert.equal(await signIn(), undefined);
  assert.deepEqual(loadSettings(home).models, ["anthropic/claude-opus-5-6", added[0]]);
});

test("what a sign-in asks the person to do is told apart from its progress lines", async () => {
  const auth = new ModelAuthManager(testHome(scratch("model-auth-notice")), () => undefined);
  const vertex = await auth.start("google-vertex", "api_key");
  assert.equal(vertex.prompt?.type, "select");
  assert.equal(vertex.notice, undefined);
  const next = await auth.answer(vertex.loginId, vertex.prompt!.id, "adc");
  assert.match(next.notice ?? "", /gcloud auth application-default login/);
  auth.stop();
});

test("a question that may be left blank takes a blank answer (Copilot: github.com); a key may not be blank", async () => {
  const home = testHome(scratch("model-auth-blank"));
  const auth = new ModelAuthManager(home, () => undefined);
  const copilot = await auth.start("github-copilot", "oauth");
  assert.equal(copilot.prompt?.type, "text");
  // Past the question, it goes to GitHub, through the test home's closed proxy port.
  await auth.answer(copilot.loginId, copilot.prompt!.id, "");
  await until(() => auth.status(copilot.loginId).state === "error", "the sign-in to reach the network");
  const key = await auth.start("deepseek", "api_key");
  await assert.rejects(auth.answer(key.loginId, key.prompt!.id, " "), zhError(/请输入内容/));
  auth.stop();
});

test("an answer holding U+2028 reaches the sign-in whole, and a line of the worker's comes back whole", async () => {
  // readline ends a line at U+2028 too, which JSON.stringify leaves raw: the key arrived as two lines that do not parse.
  const home = testHome(scratch("model-auth-u2028"));
  const auth = new ModelAuthManager(home, () => undefined);
  const started = await auth.start("deepseek", "api_key");
  const key = "sk-test\u2028key\u2029end";
  const done = await auth.answer(started.loginId, started.prompt!.id, key);
  assert.equal(done.state, "done");
  assert.equal(readAuth(home.piDir).deepseek?.key, key);
  await until(() => !auth.status(started.loginId).refreshing, "the model list fetch");

  const lines: string[] = [];
  const read = jsonLines((line) => lines.push(line));
  const record = Buffer.from(`${JSON.stringify({ t: "prompt", text: "粘贴\u2028地址" })}\r\n\n${JSON.stringify({ t: "done" })}\n`);
  // Cut inside a Chinese character and inside the U+2028.
  for (const cut of [
    [0, 23],
    [23, 30],
    [30, record.length],
  ])
    read(record.subarray(cut[0], cut[1]));
  assert.deepEqual(
    lines.map((line) => JSON.parse(line)),
    [{ t: "prompt", text: "粘贴\u2028地址" }, { t: "done" }],
  );
});

test("what is listed as signed in is what a conversation's Pi would see: not the server's own environment", async () => {
  const home = testHome(scratch("model-auth-env"));
  const saved = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "sk-from-the-shell";
  try {
    const listed = (await new ModelAuthManager(home, () => undefined).providers()).find((p) => p.id === "deepseek");
    assert.equal(listed?.configured, false);
  } finally {
    if (saved === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = saved;
  }
});

test("the sign-ins read once are there at once, also later and on a new install, and read again after a change", async (t) => {
  const home = testHome(scratch("model-auth-list"));
  const auth = new ModelAuthManager(home, () => undefined);
  const quick = async () => {
    const started = performance.now();
    const list = await auth.providers();
    return { list, ms: performance.now() - started };
  };
  // Reading writes the empty sign-in file a new install lacks; that is no change.
  assert.ok((await quick()).list.length > 0);
  // A worker takes longer to start than this.
  assert.ok((await quick()).ms < 150);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 10 * 60_000);
  assert.ok((await quick()).ms < 150, "an old list is answered while it is read again");
  t.mock.restoreAll();
  writeFileSync(authFile(home.piDir), JSON.stringify({ deepseek: { type: "api_key", key: "sk-test-key" } }));
  assert.equal((await quick()).list.find((p) => p.id === "deepseek")?.configured, true);
});

test("a login can be cancelled, and a new one ends the one before", async () => {
  const home = testHome(scratch("model-auth-cancel"));
  const auth = new ModelAuthManager(home, () => undefined);
  const first = await auth.start("deepseek", "api_key");
  const second = await auth.start("groq", "api_key");
  assert.throws(() => auth.status(first.loginId), zhError(/已结束/));
  assert.equal((await auth.cancel(second.loginId)).state, "cancelled");
  assert.equal(auth.current()?.state, "cancelled");
  await assert.rejects(auth.start("deepseek", "password"), zhError(/没有这种登录方式/));
  auth.stop();
});

test("a cancel that comes while the key is being saved says signed in, not cancelled", async () => {
  // The worker saves within a few milliseconds of the answer; one of these lands in between.
  for (const delay of [0, 1, 2, 3, 4, 5]) {
    const home = testHome(scratch(`model-auth-late-cancel-${delay}`));
    const auth = new ModelAuthManager(home, () => undefined);
    const login = await auth.start("deepseek", "api_key");
    const answered = auth.answer(login.loginId, login.prompt!.id, "sk-test-key");
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const { state } = await auth.cancel(login.loginId);
    await answered;
    const saved = existsSync(authFile(home.piDir)) && "deepseek" in readAuth(home.piDir);
    assert.equal(state, saved ? "done" : "cancelled", `after ${delay} ms`);
    auth.stop();
  }
});

function linkSetup(name: string) {
  const root = scratch(name);
  const home = testHome(join(root, "gooko"));
  const userHome = join(root, "user");
  mkdirSync(join(userHome, ".pi", "agent"), { recursive: true });
  writeFileSync(hostPiAuth(userHome), '{"anthropic":{"type":"api_key","key":"host"}}');
  mkdirSync(home.piDir, { recursive: true });
  writeFileSync(authFile(home.piDir), '{"openai":{"type":"api_key","key":"own"}}', { mode: 0o600 });
  return { home, userHome };
}

test("this Mac's Pi sign-ins: linked, Gooko's own kept aside and put back", async () => {
  const root = scratch("model-auth-link-none");
  const bare = testHome(join(root, "gooko"));
  assert.deepEqual(piLinkState(bare, join(root, "user")), { available: false, linked: false, dangling: false });
  await assert.rejects(linkPiAuth(bare, join(root, "user")), zhError(/没有可用的 Pi 登录/));

  // That Pi was opened but nobody signed in: offering it would do nothing.
  mkdirSync(join(root, "user", ".pi", "agent"), { recursive: true });
  writeFileSync(hostPiAuth(join(root, "user")), "{}");
  assert.equal(piLinkState(bare, join(root, "user")).available, false);

  const { home, userHome } = linkSetup("model-auth-link");
  assert.deepEqual(await linkPiAuth(home, userHome), { available: true, linked: true, dangling: false });
  assert.ok(lstatSync(authFile(home.piDir)).isSymbolicLink());
  assert.equal(readAuth(home.piDir).anthropic?.key, "host");
  assert.equal(statSync(join(home.piDir, "auth.json.before-pi-link")).mode & 0o777, 0o600);
  assert.deepEqual(await unlinkPiAuth(home, userHome), { available: true, linked: false, dangling: false });
  assert.equal(readAuth(home.piDir).openai?.key, "own");
  assert.ok(!lstatSync(authFile(home.piDir)).isSymbolicLink());
});

test("the link waits for Pi's lock on the sign-in files, and a gone file sends Gooko back to its own", async () => {
  const { home, userHome } = linkSetup("model-auth-link-lock");
  // A Pi process in the middle of a refresh holds the lock on the host's file.
  const lock = `${hostPiAuth(userHome)}.lock`;
  mkdirSync(lock);
  setTimeout(() => rmSync(lock, { recursive: true }), 300);
  const started = Date.now();
  await linkPiAuth(home, userHome);
  assert.ok(Date.now() - started >= 250, "linked while a Pi process held the lock");
  rmSync(hostPiAuth(userHome));
  assert.deepEqual(piLinkState(home, userHome), { available: true, linked: true, dangling: true });
  assert.equal(await repairPiLink(home, userHome), true);
  assert.equal(readAuth(home.piDir).openai?.key, "own");
  assert.equal(await repairPiLink(home, userHome), false);
});

test("two unlinks at once put Gooko's own sign-ins back once, and a link cut short does not block the next", async () => {
  const { home, userHome } = linkSetup("model-auth-link-twice");
  await linkPiAuth(home, userHome);
  const lock = `${hostPiAuth(userHome)}.lock`;
  mkdirSync(lock);
  setTimeout(() => rmSync(lock, { recursive: true }), 300);
  await Promise.all([unlinkPiAuth(home, userHome), unlinkPiAuth(home, userHome)]);
  assert.equal(readAuth(home.piDir).openai?.key, "own");
  // Stopped between keeping Gooko's file aside and swapping in the link: the kept name is the same file.
  linkSync(authFile(home.piDir), join(home.piDir, "auth.json.before-pi-link"));
  assert.equal((await linkPiAuth(home, userHome)).linked, true);
  await unlinkPiAuth(home, userHome);
  assert.equal(readAuth(home.piDir).openai?.key, "own");
});

test("a subscription login that fails two checks in a row leaves one note in the owner's main conversation", async () => {
  const home = testHome(scratch("model-auth-check"));
  const store = testStore(join(home.root, "app.sqlite"));
  mkdirSync(join(home.root, "server"), { recursive: true });
  mkdirSync(home.piDir, { recursive: true });
  // Expired, and its refresh cannot reach the provider (the test home's proxy is a closed port).
  writeFileSync(authFile(home.piDir), JSON.stringify({ anthropic: { type: "oauth", access: "a", refresh: "r", expires: 1 } }));
  const notes: { conversation: string; text: string }[] = [];
  const host = { forgetModels: () => undefined, list: () => [], recycle: async () => true, listChanged: () => undefined } as unknown as ConversationHost;
  const push = { notify: async () => 0 };
  const live = new ModelAuthLive({ home, store, host, push }, (conversation, _subject, text) => notes.push({ conversation, text }));
  await live.check();
  assert.equal(notes.length, 0, "one failed check (a Mac just awake, offline) is not reported");
  await live.check();
  await live.check();
  assert.equal(notes.length, 1);
  assert.equal(notes[0]?.conversation, TEST_MAIN);
  assert.match(notes[0]?.text ?? "", /Anthropic/);
  assert.deepEqual(failingSignIns(home), ["anthropic"]);
  // Another sign-in file (the Pi link) ends it, and so does signing out (or in again).
  live.manager.linkChanged();
  assert.deepEqual(failingSignIns(home), []);
  await live.check();
  await live.check();
  assert.deepEqual(failingSignIns(home), ["anthropic"]);
  await live.manager.logout("anthropic");
  assert.deepEqual(failingSignIns(home), []);
  live.stop();
});

test("a reply refused for an expired login is told once at once, and holds that provider until the sign-ins change", async () => {
  const home = testHome(scratch("model-auth-expired"));
  const store = testStore(join(home.root, "app.sqlite"));
  mkdirSync(join(home.root, "server"), { recursive: true });
  mkdirSync(home.piDir, { recursive: true });
  const signIns = authFile(home.piDir);
  writeFileSync(signIns, JSON.stringify({ anthropic: { type: "oauth", access: "a", refresh: "r", expires: 1 } }));
  const began = Date.now();
  utimesSync(signIns, new Date(began - 60_000), new Date(began - 60_000));
  const notes: string[] = [];
  const pushes: string[] = [];
  const host = { forgetModels: () => undefined, list: () => [], recycle: async () => true, listChanged: () => undefined } as unknown as ConversationHost;
  const row = { id: TEST_MAIN, kind: "main" as const };
  const push = { notify: async (event: { body: string }) => pushes.push(event.body) };
  const live = new ModelAuthLive({ home, store, host, push }, (_conversation, _subject, text) => notes.push(text));
  const reply = (detail: string, timestamp = began) => ({
    type: "message",
    message: { role: "assistant", stopReason: "error", provider: "anthropic", timestamp, errorMessage: `OAuth refresh failed for anthropic: ${detail}` },
  });
  const expired = 'HTTP request failed. status=400; body={"error": "invalid_grant", "error_description": "Refresh token expired"}';

  live.stored(row, [reply("fetch failed: connect ECONNREFUSED 192.168.1.2:7890")]);
  assert.equal(live.holds("anthropic/claude"), false, "offline is not expired");

  live.stored(row, [reply(expired)]);
  live.stored(row, [reply(expired)]);
  await until(() => notes.length > 0, "the note");
  assert.equal(notes.length, 1);
  assert.deepEqual(pushes, notes);
  assert.deepEqual(failingSignIns(home), ["anthropic"]);
  assert.equal(live.holds("anthropic/claude"), true);
  assert.equal(live.holds("openai/gpt"), false);

  // Signed in from a terminal: the server only sees the file change. A late failure of the old login changes nothing.
  utimesSync(signIns, new Date(began + 1_000), new Date(began + 1_000));
  assert.equal(live.holds("anthropic/claude"), false);
  live.stored(row, [reply(expired)]);
  assert.equal(live.holds("anthropic/claude"), false);
  live.stop();
});
