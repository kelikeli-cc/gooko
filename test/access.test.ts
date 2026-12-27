import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import WebSocket from "ws";
import { authorize, mayReadPath, type Principal, pathOwner, scopeResult } from "../src/access.ts";
import { ConversationHost } from "../src/conversations.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import { mainOf } from "../src/people.ts";
import { PROTOCOL_VERSION, type ServerMessage } from "../src/protocol.ts";
import { validateScheduleInput } from "../src/routines/scheduler.ts";
import { startServer } from "../src/server.ts";
import type { WireError } from "../src/shared/error-codes.ts";
import { ensureTlsIdentity } from "../src/tls.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore, zhError } from "./helpers.ts";

const owner = { userId: TEST_USER, role: "owner" as const };

function setup() {
  const dir = scratch("access-");
  const store = testStore(join(dir, "app.sqlite"));
  const member = store.accounts.createMember("Bob");
  const bob = { userId: member.id, role: "member" as const };
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: "s-owner", kind: "session", cwd: dir, title: "mine", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: "s-bob", kind: "session", cwd: dir, title: "hers", userId: member.id, ownerConversation: mainOf(member.id) });
  return { dir, store, bob };
}

test("someone else's conversation answers as if it did not exist; owner-only methods refuse members", () => {
  const { dir, store, bob } = setup();
  assert.throws(() => authorize(store, dir, bob, "conversations.history.getAround", { id: "s-owner" }), zhError(/找不到这个对话/));
  assert.throws(() => authorize(store, dir, owner, "sessions.get", { id: "s-bob" }), zhError(/找不到这个对话/));
  authorize(store, dir, bob, "conversations.markRead", { id: "s-bob" });
  authorize(store, dir, owner, "conversations.markRead", { id: "s-owner" });
  assert.throws(() => authorize(store, dir, bob, "sessions.rename", { id: "s-owner", title: "x" }), zhError(/找不到这个对话/));
  authorize(store, dir, bob, "sessions.rename", { id: "s-bob", title: "x" });
  assert.throws(() => authorize(store, dir, bob, "automation.update", {}), /admin/);
  authorize(store, dir, bob, "browser.openLogin", {});
  authorize(store, dir, bob, "mcp.save", { name: "x" });
  // Shared servers are the owner's: a member only chooses which of their conversations use one (a scopes-only save).
  authorize(store, dir, bob, "mcp.save", { name: "x", layer: "shared", scopesOnly: true });
  for (const method of ["mcp.save", "mcp.delete", "mcp.import"] as const) {
    assert.throws(() => authorize(store, dir, bob, method, { name: "x", layer: "shared", scopesOnly: method !== "mcp.save" }), /admin/);
  }
  assert.throws(() => authorize(store, dir, bob, "mcp.save", { name: "x", layer: "shared" }), /admin/);
  // Moving one out of the shared ones takes it from everyone.
  assert.throws(() => authorize(store, dir, bob, "mcp.save", { name: "x", previousName: "x", layer: "personal", previousLayer: "shared" }), /admin/);
  assert.throws(() => authorize(store, dir, bob, "members.list", {}), /admin/);
  assert.throws(() => authorize(store, dir, bob, "models.auth.list", {}), /admin/);
  assert.throws(() => authorize(store, dir, bob, "conversations.draft.save", { id: "shared" }), zhError(/找不到这个对话/));
});

test("devices and routines of someone else are not there", () => {
  const { dir, store, bob } = setup();
  const own = store.registerDevice("Mac");
  assert.throws(() => authorize(store, dir, bob, "devices.revoke", { id: own.device.id }), zhError(/找不到这台设备/));
  authorize(store, dir, owner, "devices.revoke", { id: own.device.id });
});

test("files: anything on the host but someone else's part; the owner never reads a member's", () => {
  const { dir, store, bob } = setup();
  const hers = join(dir, "scratch", "s-bob", "photo.png");
  const mine = join(dir, "sessions", "s-owner", "evidence", "shot.png");
  assert.equal(pathOwner(store, dir, hers), bob.userId);
  assert.equal(pathOwner(store, dir, mine), TEST_USER);
  assert.equal(pathOwner(store, dir, "/tmp/elsewhere.png"), undefined);
  assert.equal(mayReadPath(store, dir, bob.userId, hers), true);
  assert.equal(mayReadPath(store, dir, owner.userId, hers), false);
  // Written as a `file:` URL (as a Markdown link may), it is the same file.
  assert.equal(mayReadPath(store, dir, owner.userId, pathToFileURL(hers).href), false);
  assert.equal(mayReadPath(store, dir, bob.userId, mine), false);
  assert.equal(mayReadPath(store, dir, bob.userId, "/tmp/elsewhere.png"), true);
  assert.equal(mayReadPath(store, dir, owner.userId, "/tmp/elsewhere.png"), true);
  // The rest of Gooko's home (keys, database, settings) is the owner's; shared/ is everyone's.
  assert.equal(mayReadPath(store, dir, bob.userId, join(dir, "server", "tls", "key.pem")), false);
  assert.throws(() => authorize(store, dir, bob, "sessions.create", { title: "x", extraDirs: [join(dir, "server")] }), zhError(/附加目录不存在/));
  assert.equal(mayReadPath(store, dir, owner.userId, join(dir, "server", "app.sqlite")), true);
  assert.equal(mayReadPath(store, dir, bob.userId, join(dir, "shared", "skills", "x", "SKILL.md")), true);
  // A cached file by id: only someone whose conversation references it.
  const fid = "a".repeat(64);
  store.files.upsertFile({ id: fid, sniffedType: "image/png", size: 12 });
  store.files.insertRef({ fileId: fid, conversationId: "s-bob", entryId: "e1", role: "markdown_media", name: "photo.png", mediaType: "image/png" });
  assert.equal(store.files.owners(fid).includes(bob.userId), true);
  assert.equal(store.files.owners(fid).includes(owner.userId), false);
  assert.equal(store.files.owners("unknown").includes(bob.userId), false);
  assert.equal(store.files.owners("unknown").includes(owner.userId), false);
});

test("lists come back cut down to the caller's own", () => {
  const { store, bob } = setup();
  const result = scopeResult(store, bob, "conversations.search", {
    conversations: [{ id: "s-owner" }, { id: "s-bob" }],
    entities: [{ conversationId: "main" }],
    messages: [{ conversationId: "s-bob" }],
  }) as Record<string, unknown[]>;
  assert.deepEqual(result.conversations, [{ id: "s-bob" }]);
  assert.deepEqual(result.entities, []);
  assert.equal(result.messages?.length, 1);
  const devices = scopeResult(store, owner, "settings.get", {
    devices: [
      { id: "a", userId: TEST_USER },
      { id: "b", userId: bob.userId },
    ],
  }) as {
    devices: { id: string }[];
  };
  assert.deepEqual(
    devices.devices.map((d) => d.id),
    ["a"],
  );
});

test("each device is sent only its person's conversations, drafts and presence", async () => {
  const { dir, store, bob } = setup();
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const host = new ConversationHost(home, store, { model: "anthropic/claude-sonnet-4-6" });
  const tls = ensureTlsIdentity(join(dir, "tls"));
  const ownDevice = store.registerDevice("Mac");
  const paired = store.redeemPairingCode(store.createPairingCode(bob.userId, 60_000), "iPhone");
  assert.ok(paired.ok);
  const port = 18000 + Math.floor(Math.random() * 20000);
  const server = await startServer({ host, store, tls, port, bind: "127.0.0.1", homeRoot: dir });
  const hello = (token: string) =>
    new Promise<{ ws: WebSocket; welcome: Extract<ServerMessage, { t: "welcome" }> }>((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${port}`, { rejectUnauthorized: false });
      ws.once("message", (raw) => resolve({ ws, welcome: JSON.parse(String(raw)) }));
      ws.on("open", () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL_VERSION, token, platform: "ios" })));
      ws.on("error", reject);
    });
  try {
    const mine = await hello(ownDevice.token);
    const hers = await hello(paired.token);
    assert.deepEqual(mine.welcome.conversations.map((c) => c.id).sort(), [TEST_MAIN, "s-owner"]);
    assert.deepEqual(
      hers.welcome.conversations.map((c) => c.id),
      ["s-bob"],
    );
    assert.equal(hers.welcome.self?.user?.role, "member");
    assert.deepEqual(
      hers.welcome.onlineDevices?.map((d) => d.deviceId),
      [paired.device.id],
    );
    // Subscribing to someone else's conversation is like subscribing to none.
    const refused = new Promise<ServerMessage>((resolve) => hers.ws.once("message", (raw) => resolve(JSON.parse(String(raw)))));
    hers.ws.send(JSON.stringify({ t: "subscribe", conversation: TEST_MAIN }));
    assert.equal((await refused).t, "error");
    // A command into someone else's conversation fails without running.
    const ack = new Promise<ServerMessage>((resolve) => hers.ws.once("message", (raw) => resolve(JSON.parse(String(raw)))));
    hers.ws.send(JSON.stringify({ t: "command", key: "k1", conversation: "s-owner", command: { type: "prompt", message: "hi" } }));
    const answer = await ack;
    assert.equal(answer.t === "ack" && answer.status, "failed");
    // Later lists too: a new conversation reaches its person's device only.
    const nextList = (ws: WebSocket) =>
      new Promise<string[]>((resolve) => {
        const on = (raw: unknown) => {
          const message = JSON.parse(String(raw)) as ServerMessage;
          if (message.t !== "conversations") return;
          ws.off("message", on);
          resolve(message.conversations.map((c) => c.id).sort());
        };
        ws.on("message", on);
      });
    const [mineNext, hersNext] = [nextList(mine.ws), nextList(hers.ws)];
    store.upsertConversation({ id: "s-owner-2", kind: "session", cwd: dir, title: "new", userId: TEST_USER, ownerConversation: TEST_MAIN });
    host.listChanged();
    store.upsertConversation({ id: "s-bob-2", kind: "session", cwd: dir, title: "new", userId: bob.userId, ownerConversation: mainOf(bob.userId) });
    host.listChanged();
    assert.deepEqual(await mineNext, [TEST_MAIN, "s-owner", "s-owner-2"]);
    assert.deepEqual(await hersNext, ["s-bob", "s-bob-2"]);
    mine.ws.close();
    hers.ws.close();
  } finally {
    await server.close();
  }
});

test("projects: each person's own; a member may make their own but not reach another's", () => {
  const { dir, store, bob } = setup();
  mkdirSync(join(dir, "projects", "site"), { recursive: true });
  writeFileSync(join(dir, "projects", "site", "project.json"), JSON.stringify({ user: TEST_USER, title: "Site", folders: [{ path: dir }] }));
  authorize(store, dir, owner, "projects.get", { id: "site" });
  assert.throws(() => authorize(store, dir, bob, "projects.get", { id: "site" }), zhError(/找不到这个项目/));
  // Another person's project is invisible to requests that take `project`.
  assert.throws(() => authorize(store, dir, bob, "projects.get", { id: "site" }), zhError(/找不到这个项目/));
  assert.throws(() => authorize(store, dir, bob, "sessions.create", { projectId: "site" }), zhError(/找不到这个项目/));
  authorize(store, dir, bob, "projects.save", { path: dir });
  authorize(store, dir, bob, "sessions.create", { title: "no project" });
});

test("a request cannot pair an id of the caller's with someone else's: every id it names is checked", () => {
  const { dir, store, bob } = setup();
  const project = (id: string, user: string) => {
    mkdirSync(join(dir, "projects", id), { recursive: true });
    writeFileSync(join(dir, "projects", id, "project.json"), JSON.stringify({ user, title: id, folders: [{ path: dir }] }));
  };
  project("site", TEST_USER);
  project("garden", bob.userId);
  const routine = (id: string, userId: string) =>
    store.upsertSchedule({ ...validateScheduleInput({ userId, id, name: id, kind: "cron", cronExpr: "0 * * * *", prompt: "x" }), userId });
  routine("mine", TEST_USER);
  routine("hers", bob.userId);
  const ownerRun = store.insertScheduleRun("mine", Date.now());

  // projects.get, .save and .remove name a project by `id`; a `project` of hers next to it does not let it through.
  for (const method of ["projects.get", "projects.save", "projects.remove"] as const) {
    assert.throws(() => authorize(store, dir, bob, method, { project: "garden", id: "site" }), zhError(/找不到这个项目/), method);
  }
  authorize(store, dir, bob, "projects.save", { id: "garden" });
  // A routine of someone else is not there to be saved over, by id, nor pointed at their project.
  assert.throws(() => authorize(store, dir, bob, "schedules.save", { id: "mine", name: "x" }), zhError(/找不到这个定时任务/));
  assert.throws(() => authorize(store, dir, bob, "schedules.save", { name: "x", projectId: "site" }), zhError(/找不到这个项目/));
  authorize(store, dir, bob, "schedules.save", { id: "hers", name: "x", projectId: "garden" });
  authorize(store, dir, bob, "schedules.save", { id: "new-one", name: "x" });
  // A run is checked by its own routine, whatever `id` says.
  assert.throws(() => authorize(store, dir, bob, "schedules.runs.get", { id: "hers", runId: ownerRun }), zhError(/找不到这条运行记录/));
  authorize(store, dir, owner, "schedules.runs.get", { id: "mine", runId: ownerRun });
  // Search inside someone else's conversation; extra folders of someone else, by project id or path.
  assert.throws(
    () => authorize(store, dir, bob, "conversations.search", { query: "x", scope: "conversation", conversationId: "s-owner" }),
    zhError(/找不到这个对话/),
  );
  assert.throws(() => authorize(store, dir, bob, "sessions.create", { title: "x", extraDirs: ["site"] }), zhError(/附加目录不存在/));
  assert.throws(() => authorize(store, dir, bob, "sessions.create", { title: "x", extraDirs: [join(dir, "users", TEST_USER)] }), zhError(/附加目录不存在/));
  authorize(store, dir, bob, "sessions.create", { title: "x", extraDirs: ["garden", join(dir, "users", bob.userId)] });
});

test("files in a person's part of Gooko's home are theirs alone, the owner's included", () => {
  const { dir, store, bob } = setup();
  mkdirSync(join(dir, "projects", "garden"), { recursive: true });
  writeFileSync(join(dir, "projects", "garden", "project.json"), JSON.stringify({ user: bob.userId, title: "garden", folders: [] }));
  assert.equal(pathOwner(store, dir, join(dir, "users", bob.userId, "USER.md")), bob.userId);
  assert.equal(pathOwner(store, dir, join(dir, "users", "nobody", "USER.md")), "");
  assert.equal(pathOwner(store, dir, join(dir, "projects", "garden", "setup.sh")), bob.userId);
  assert.equal(mayReadPath(store, dir, owner.userId, join(dir, "users", bob.userId, "pi", "mcp.json")), false);
  assert.equal(mayReadPath(store, dir, owner.userId, join(dir, "projects", "garden", "setup.sh")), false);
  assert.equal(mayReadPath(store, dir, bob.userId, join(dir, "users", bob.userId, "USER.md")), true);
  // By the real path: a link in her part that leads into someone else's is theirs.
  mkdirSync(join(dir, "users", bob.userId), { recursive: true });
  mkdirSync(join(dir, "users", TEST_USER), { recursive: true });
  symlinkSync(join(dir, "users", TEST_USER), join(dir, "users", bob.userId, "peek"));
  assert.equal(mayReadPath(store, dir, bob.userId, join(dir, "users", bob.userId, "peek", "USER.md")), false);
  // Searching by a removed project (its archived sessions) is not refused as someone else's.
  authorize(store, dir, owner, "conversations.search", { query: "x", projectId: "removed" });
  assert.throws(() => authorize(store, dir, owner, "conversations.search", { query: "x", projectId: "garden" }), zhError(/找不到这个项目/));
  assert.equal(mayReadPath(store, dir, owner.userId, join(dir, "users", TEST_USER, "USER.md")), true);
});

test("worktrees (a project's, a session's own) are their people's; repos and the rest of the host are everyone's", () => {
  const { dir, store, bob } = setup();
  // Repos and worktrees live on the host, outside Gooko's home.
  const host = scratch("access-host-");
  const repo = join(host, "repo");
  const project = (id: string, user: string, worktrees: string) => {
    mkdirSync(join(dir, "projects", id), { recursive: true });
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(dir, "projects", id, "project.json"), JSON.stringify({ user, title: id, folders: [{ path: repo }], worktrees }));
  };
  // Both point a project at the same repo; each has their own worktrees.
  project("site", TEST_USER, join(host, "wt", "site"));
  project("site-bob", bob.userId, join(host, "wt", "site-bob"));
  const adHoc = join(host, "wt", "ad-hoc", bob.userId, "fix-x");
  store.upsertConversation({
    id: "s-adhoc",
    kind: "session",
    cwd: adHoc,
    title: "x",
    userId: bob.userId,
    ownerConversation: mainOf(bob.userId),
    workspaces: [{ name: "x", repo, path: adHoc, worktree: true, branch: "fix-x" }],
  } as never);

  const canRead = (who: Principal, path: string) => mayReadPath(store, dir, who.userId, path);
  assert.equal(canRead(bob, join(repo, "README.md")), true);
  assert.equal(canRead(owner, join(repo, "README.md")), true);
  assert.equal(canRead(bob, join(host, "wt", "site-bob", "a", "file.ts")), true);
  assert.equal(canRead(owner, join(host, "wt", "site-bob", "a", "file.ts")), false);
  assert.equal(canRead(bob, join(host, "wt", "site", "a", "file.ts")), false);
  assert.equal(canRead(bob, join(adHoc, "notes.md")), true);
  assert.equal(canRead(owner, join(adHoc, "notes.md")), false);
  assert.equal(canRead(owner, "/etc/hosts"), true);
  assert.equal(canRead(bob, "/etc/hosts"), true);
  // A member's project at a parent folder does not lock anyone out of what is under it.
  mkdirSync(join(dir, "projects", "everything"), { recursive: true });
  writeFileSync(
    join(dir, "projects", "everything", "project.json"),
    JSON.stringify({ user: bob.userId, title: "all", folders: [{ path: dir }], worktrees: join(host, "wt", "everything") }),
  );
  assert.equal(canRead(owner, join(repo, "README.md")), true);
  authorize(store, dir, bob, "devices.createPairing", {});
});

test("a draft's files: one's own, unless a newer draft is there and it is not kept anyway", async (t) => {
  const { dir, store, bob } = setup();
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const host = new ConversationHost(home, store, { model: "anthropic/claude-sonnet-4-6" });
  const port = 18000 + Math.floor(Math.random() * 20000);
  const server = await startServer({ host, store, tls: ensureTlsIdentity(join(dir, "tls")), port, bind: "127.0.0.1", homeRoot: dir });
  t.after(() => server.close());
  const paired = store.redeemPairingCode(store.createPairingCode(bob.userId, 60_000), "iPhone");
  assert.ok(paired.ok);
  const ws = new WebSocket(`wss://127.0.0.1:${port}`, { rejectUnauthorized: false });
  t.after(() => ws.close());
  const next = (type: string) =>
    new Promise<ServerMessage>((resolve) => {
      const on = (raw: unknown) => {
        const message = JSON.parse(String(raw)) as ServerMessage;
        if (message.t !== type) return;
        ws.off("message", on);
        resolve(message);
      };
      ws.on("message", on);
    });
  const welcome = next("welcome");
  ws.on("open", () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL_VERSION, token: paired.token, platform: "ios" })));
  await welcome;
  const save = async (params: Record<string, unknown>) => {
    const answer = next("response");
    ws.send(JSON.stringify({ t: "request", key: "d", method: "conversations.draft.save", params: { id: "s-bob", text: "hi", ...params } }));
    return (await answer) as { result?: { applied: boolean }; error?: WireError };
  };
  const theirs = "b".repeat(64);
  store.files.upsertFile({ id: theirs, sniffedType: "image/png", size: 12 });
  store.files.insertRef({ fileId: theirs, conversationId: "s-owner", entryId: "e1", role: "markdown_media", name: "a.png", mediaType: "image/png" });
  const now = Date.now();
  assert.equal((await save({ updatedAt: now })).result?.applied, true);
  // A device that was away sends what it wrote before; the file it had attached was cleaned up since.
  assert.equal((await save({ updatedAt: now - 60_000, fileIds: [{ id: "c".repeat(64) }] })).result?.applied, false);
  assert.match((await save({ updatedAt: now + 1, fileIds: [{ id: theirs }] })).error?.message ?? "", /File not found/);
});
