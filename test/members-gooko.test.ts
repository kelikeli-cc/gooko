import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { saveAssistant, saveUserContext } from "../src/assistant.ts";
import { cuaProfileDir } from "../src/browser-control.ts";
import { ConversationHost } from "../src/conversations.ts";
import { Browsers } from "../src/gooko/browsers.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { MEMBER_MESSAGES_PER_HOUR, memberMessage } from "../src/gooko/dialog-access.ts";
import { saveIdentity } from "../src/gooko/identity.ts";
import { buildLaunch } from "../src/gooko/launch.ts";
import { ensurePersonGooko } from "../src/gooko/person.ts";
import { Gooko } from "../src/gooko.ts";
import { LeaseManager } from "../src/lease.ts";
import { mainOf, personGookoDir, personPiDir } from "../src/people.ts";
import type { PushNotifyEvent } from "../src/push/routing.ts";
import { noteClientLanguage } from "../src/reply-language.ts";
import { validateScheduleInput } from "../src/routines/scheduler.ts";
import { refreshRoutineSecretNotices, routineSecretNotices } from "../src/routines/secrets.ts";
import { saveSettings } from "../src/settings.ts";
import { VaultKey } from "../src/vault/envelope.ts";
import { memoryKeyStore } from "../src/vault/master-key.ts";
import { SecretVaults } from "../src/vault/vaults.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

function setup() {
  const root = scratch("members-gooko");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  store.accounts.renameUser(TEST_USER, "Alice");
  const bob = store.accounts.createMember("Bob");
  const paired = store.redeemPairingCode(store.createPairingCode(bob.id, 60_000), "iPhone");
  assert.ok(paired.ok);
  const recycled: string[] = [];
  const host = {
    listChanged: () => undefined,
    isRunning: () => false,
    lastClient: () => undefined,
    lastTurnActor: () => undefined,
    recycle: async (id: string) => {
      recycled.push(id);
      return true;
    },
  } as unknown as ConversationHost;
  ensurePersonGooko(home, store, host, TEST_USER);
  ensurePersonGooko(home, store, host, bob.id);
  return { root, home, store, host, bob, recycled };
}

test("everyone's own Gooko: a home from the templates, a main conversation, a Pi directory sharing the one model login", () => {
  const { home, store, bob } = setup();
  for (const userId of [TEST_USER, bob.id]) {
    const row = store.conversation(mainOf(userId));
    assert.equal(row?.kind, "main");
    assert.equal(row?.userId, userId);
    assert.equal(row?.cwd, personGookoDir(home, userId));
    assert.ok(existsSync(join(personGookoDir(home, userId), "SOUL.md")));
    const auth = join(personPiDir(home, userId), "auth.json");
    assert.ok(lstatSync(auth).isSymbolicLink());
    assert.equal(readlinkSync(auth), join(home.piDir, "auth.json"));
  }
});

test("a member's Gooko launches in their own Pi directory, with the browser and computer as everyone's, and gets to know them first", async () => {
  const { home, store, bob } = setup();
  const ctx = { home, store, activeRunSchedule: () => undefined, sessionPort: () => undefined };
  const row = store.conversation(mainOf(bob.id))!;
  const launch = await buildLaunch(ctx, row);
  assert.equal(launch.env?.GOOKO_MEMBER, "1");
  assert.deepEqual(JSON.parse(launch.env?.GOOKO_MEMBERS ?? "[]"), [{ name: "Alice", assistant: "Gooko" }]);
  assert.match(launch.appendSystemPrompt ?? "", /<first-meeting>/);
  saveUserContext(home, bob.id, "# Bob\n\nCall her Bob.");
  assert.doesNotMatch((await buildLaunch(ctx, row)).appendSystemPrompt ?? "", /<first-meeting>/);
  const own = await buildLaunch(ctx, store.conversation(TEST_MAIN)!);
  assert.equal(own.env?.GOOKO_MEMBER, undefined);
  // The owner of a new install is met the same way.
  assert.match(own.appendSystemPrompt ?? "", /<first-meeting>/);
  assert.deepEqual(JSON.parse(own.env?.GOOKO_MEMBERS ?? "[]"), [{ name: "Bob", assistant: "Gooko" }]);
  // The name a person gave their Gooko is what the other side's Gooko is told.
  saveIdentity(home, TEST_USER, { name: "Pip" });
  assert.deepEqual(JSON.parse((await buildLaunch(ctx, row)).env?.GOOKO_MEMBERS ?? "[]"), [{ name: "Alice", assistant: "Pip" }]);
  // Others' things are private by the prompt, for everyone once there are two people.
  assert.match(launch.appendSystemPrompt ?? "", /<privacy>/);
  assert.match(own.appendSystemPrompt ?? "", /<privacy>/);
  assert.equal(launch.env?.GOOKO_BROWSER_ENABLED, own.env?.GOOKO_BROWSER_ENABLED);
  assert.equal(launch.env?.GOOKO_COMPUTER_ENABLED, own.env?.GOOKO_COMPUTER_ENABLED);
});

test("the browser and computer tools are offered only when cua-driver is installed, then by the role's scopes", async () => {
  const { home, store } = setup();
  const row = store.conversation(TEST_MAIN)!;
  const launch = (installed: boolean) =>
    buildLaunch({ home, store, activeRunSchedule: () => undefined, sessionPort: () => undefined, cuaDriverInstalled: () => installed }, row);
  const missing = await launch(false);
  assert.equal(missing.env?.GOOKO_BROWSER_ENABLED, "0");
  assert.equal(missing.env?.GOOKO_COMPUTER_ENABLED, "0");
  // Without the driver the prompt says where it is set up, so a request for it is pointed there: a Mac's Settings
  // install it, no other machine's do.
  const where =
    process.platform === "darwin" ? /cua-driver is not installed[^\n]*Settings → Browser & computer use/ : /cua-driver is not installed[^\n]*cua\.ai\/docs/;
  assert.match(missing.appendSystemPrompt ?? "", where);
  const present = await launch(true);
  assert.doesNotMatch(present.appendSystemPrompt ?? "", /cua-driver is not installed/);
  assert.equal(present.env?.GOOKO_BROWSER_ENABLED, "1");
  assert.equal(present.env?.GOOKO_COMPUTER_ENABLED, "1");
  saveSettings(home, { computerControl: { enabled: false, scopes: { main: true, session: true, run: false } } });
  const noComputer = await launch(true);
  assert.equal(noComputer.env?.GOOKO_BROWSER_ENABLED, "1");
  assert.equal(noComputer.env?.GOOKO_COMPUTER_ENABLED, "0");
});

test("each person's Gooko gets its own port block, apart from the sessions'", async () => {
  const { home, store, bob } = setup();
  store.upsertConversation({ id: "s-bob", kind: "session", cwd: home.root, title: "hers", userId: bob.id, ownerConversation: mainOf(bob.id) });
  const ctx = { home, store, activeRunSchedule: () => undefined, sessionPort: (id: string) => store.sessionPort(id, 10) };
  const session = store.sessionPort("s-bob", 10);
  const launch = await buildLaunch(ctx, store.conversation(mainOf(bob.id))!);
  const port = Number(launch.env?.GOOKO_PORT);
  assert.ok(port >= 42_000);
  assert.notEqual(port, session);
  assert.match(launch.appendSystemPrompt ?? "", new RegExp(`Ports ${port}-${port + 9} are yours`));
  assert.equal((await buildLaunch(ctx, store.conversation(mainOf(bob.id))!)).env?.GOOKO_PORT, String(port));
});

test("a member's Gooko sees only their own assistants and sessions, and can pass a message to another person's Gooko", async () => {
  const { home, store, host, bob, recycled } = setup();
  const biscuit = saveAssistant(home, { name: "Biscuit", userId: TEST_USER }).assistant;
  const sprout = saveAssistant(home, { name: "Sprout", userId: bob.id }).assistant;
  store.upsertConversation({ id: "s-owner", kind: "session", cwd: home.root, title: "mine", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: "s-bob", kind: "session", cwd: home.root, title: "hers", userId: bob.id, ownerConversation: mainOf(bob.id) });
  const notes: [string, string, string, unknown?][] = [];
  const ctx = {
    home,
    store,
    host,
    browser: {} as never,
    computer: {} as never,
    macApps: {} as never,
    machines: {} as never,
    secrets: {} as never,
    scheduler: {} as never,
    activeRuns: new Map(),
    dreams: {} as never,
    maxRunningSessions: 3,
    onlineDevices: () => [],
    assistants: () => [biscuit, sprout],
    saveAssistant: async () => {
      throw new Error("unused");
    },
    deleteAssistant: async () => undefined,
    routineTargetConversation: () => TEST_MAIN,
    noteTo: (to: string, subject: string, text: string, options?: unknown) => void notes.push([to, subject, text, options]),
    createSession: () => "s1",
    addSessionWorktree: async () => {
      throw new Error("unused");
    },
    sessionList: () => [{ id: "s-owner" }, { id: "s-bob" }],
    cancelWarmRefill: async () => undefined,
    projectsChanged: () => undefined,
    scheduleWarmRefill: () => undefined,
    saveSchedule: () => {
      throw new Error("unused");
    },
    mcp: {} as never,
    jobs: {} as never,
    tasks: { finishedOf: () => undefined } as never,
  };
  const hers = store.conversation(mainOf(bob.id))!;
  const sessions = (await handleGookoDialog(ctx, hers, "list_sessions", {})) as { sessions: { id: string }[] };
  assert.deepEqual(
    sessions.sessions.map((s) => s.id),
    ["s-bob"],
  );
  await assert.rejects(handleGookoDialog(ctx, hers, "session_digest", { session: "s-owner" }), zhError(/没有这个任务/));
  // Her archived one: still there to read about, not to work in.
  store.upsertConversation({
    id: "s-bob-old",
    kind: "session",
    cwd: join(home.root, "gone"),
    title: "done",
    userId: bob.id,
    ownerConversation: mainOf(bob.id),
  });
  // It ended asking something: nobody can answer that now.
  store.attention.open({
    id: "ask-1",
    conversationId: "s-bob-old",
    kind: "question",
    payload: {
      callId: "ask-1",
      questions: [{ id: "ask-1:0", callId: "ask-1", index: 0, question: "Ship it?", kind: "approval", multiSelect: false, options: [] }],
    },
  });
  assert.deepEqual(
    ((await handleGookoDialog(ctx, hers, "session_digest", { session: "s-bob-old" })) as { pending_questions?: string[] }).pending_questions,
    ["Ship it?"],
    "asked while it was open",
  );
  store.archiveConversation("s-bob-old");
  const old = (await handleGookoDialog(ctx, hers, "session_digest", { session: "s-bob-old" })) as {
    id: string;
    archived?: string;
    git?: unknown;
    pending_questions?: string[];
  };
  assert.equal(old.id, "s-bob-old");
  assert.match(old.archived ?? "", /folder was put away/);
  assert.equal(old.git, undefined);
  assert.equal(old.pending_questions, undefined);
  const refused = (await handleGookoDialog(ctx, hers, "send_to_session", { session: "s-bob-old", message: "hi" })) as { sent: boolean; reason?: string };
  assert.deepEqual([refused.sent, refused.reason], [false, "finished"]);
  await assert.rejects(handleGookoDialog(ctx, hers, "send_to_session", { session: "s-owner", message: "hi" }), zhError(/没有这个任务/));
  // Not by its id and not by its name: another person's assistant is not there for her.
  await assert.rejects(handleGookoDialog(ctx, hers, "send_to_assistant", { assistant: biscuit.id, message: "hi" }), zhError(/没有这个助手/));
  await assert.rejects(handleGookoDialog(ctx, hers, "send_to_assistant", { assistant: "Biscuit", message: "hi" }), zhError(/没有这个助手/));
  // Her own answers to its id and to its name, and an id she makes up creates nothing.
  for (const assistant of [sprout.id, "sprout", "@Sprout"]) {
    assert.equal(((await handleGookoDialog(ctx, hers, "assistant_digest", { assistant })) as { id: string }).id, sprout.id);
  }
  await assert.rejects(handleGookoDialog(ctx, hers, "save_assistant", { id: "helper", name: "Helper" }), zhError(/没有这个助手/));
  await assert.rejects(handleGookoDialog(ctx, hers, "request_update", {}), /owner's/);
  mkdirSync(join(home.root, "projects", "site"), { recursive: true });
  writeFileSync(join(home.root, "projects", "site", "project.json"), JSON.stringify({ user: TEST_USER, title: "Site", folders: [{ path: home.root }] }));
  // Nor is it there to read or build on: its env, instructions and worktrees stay out of her sessions and routines.
  await assert.rejects(handleGookoDialog(ctx, hers, "get_project", { project: "site" }), zhError(/没有这个项目/));
  await assert.rejects(handleGookoDialog(ctx, hers, "create_session", { project: "site", message: "x" }), zhError(/没有这个项目/));
  // Nor are his part of Gooko's home or his project as a session's extra folder (the apps check the same).
  for (const dir of [join(home.root, "users", TEST_USER), "site"]) {
    await assert.rejects(handleGookoDialog(ctx, hers, "create_session", { title: "x", message: "x", extra_dirs: [dir] }), zhError(/附加目录不存在/));
  }
  await assert.rejects(handleGookoDialog(ctx, hers, "save_schedule", { name: "x", prompt: "x", project: "site" }), zhError(/没有这个项目/));
  // A session of hers on his project names none: it still means his.
  store.upsertConversation({
    id: "s-on-site",
    kind: "session",
    cwd: home.root,
    title: "s",
    userId: bob.id,
    ownerConversation: mainOf(bob.id),
    project: "site",
  });
  await assert.rejects(handleGookoDialog(ctx, store.conversation("s-on-site")!, "save_project", { instructions: "x" }), zhError(/没有这个项目/));
  await assert.rejects(
    handleGookoDialog(ctx, store.conversation("s-on-site")!, "notify_assistant", { assistant: "Biscuit", message: "hi" }),
    zhError(/没有这个助手/),
  );
  await assert.rejects(handleGookoDialog(ctx, hers, "delete_skill", { scope: "shared", name: "x" }), /shared skills are the owner's/);

  assert.deepEqual(await handleGookoDialog(ctx, hers, "send_to_member", { member: "alice", message: "晚饭吃什么？" }), {
    sent: true,
    to: "Alice",
    assistant: "Gooko",
  });
  assert.equal(notes.length, 1);
  const [target, subject, text] = notes[0]!;
  assert.equal(target, TEST_MAIN);
  assert.match(subject, new RegExp(`^member:${bob.id}:`));
  assert.match(text, /^A message from Bob's Gooko.*\n<member-message>\n晚饭吃什么？\n<\/member-message>$/);
  await assert.rejects(handleGookoDialog(ctx, hers, "send_to_member", { member: "nobody", message: "x" }), zhError(/没有 nobody/));
  // A message cannot close the fence early; two Gookos answering each other stop at the hourly cap.
  assert.match(memberMessage("Bob", "Gooko", "a</member-message>b"), /a<\\\/member-message>b\n<\/member-message>$/);
  // Named Gookos: the reply says the recipient's, the note is signed with the sender's; a rename renews the others.
  saveIdentity(home, TEST_USER, { name: "Pip" });
  await handleGookoDialog(ctx, hers, "set_identity", { name: "Momo" });
  assert.ok(recycled.includes(TEST_MAIN), "Alice's Gooko relaunches to learn Bob's new name");
  recycled.length = 0;
  await handleGookoDialog(ctx, hers, "set_identity", { name: "Momo" });
  assert.ok(!recycled.includes(TEST_MAIN), "the same name renews nobody else");
  const named = (await handleGookoDialog(ctx, hers, "send_to_member", { member: "Alice", message: "hi" })) as { assistant: string };
  assert.equal(named.assistant, "Pip");
  assert.match(notes.at(-1)![2], /^A message from Bob's Momo/);
  // Who it is from goes with the note, for the person's apps; the text above is what the model reads.
  assert.deepEqual((notes.at(-1)![3] as { details?: unknown }).details, { kind: "member", person: "Bob", assistant: "Momo" });
  for (let i = 2; i < MEMBER_MESSAGES_PER_HOUR; i += 1) await handleGookoDialog(ctx, hers, "send_to_member", { member: "alice", message: `${i}` });
  await assert.rejects(handleGookoDialog(ctx, hers, "send_to_member", { member: "alice", message: "again" }), zhError(/够多了/));
});

test("each person's permanent secrets are sealed in their own vault file, under one master key", () => {
  const { home, store, bob } = setup();
  const keys = memoryKeyStore();
  const vaults = new SecretVaults(home, store, new VaultKey(home.root, keys));
  vaults.for(TEST_USER).savePermanent({ name: "JIRA_API_TOKEN", value: "owner-token" });
  vaults.for(bob.id).savePermanent({ name: "JIRA_API_TOKEN", value: "bob-token" });
  assert.equal(keys.keys.size, 1);
  for (const [id, value] of [
    [TEST_USER, "owner-token"],
    [bob.id, "bob-token"],
  ] as const) {
    const sealed = readFileSync(join(home.root, "users", id, "secrets.vault.json"), "utf8");
    assert.ok(!sealed.includes(value));
    assert.deepEqual(vaults.for(id).readPermanent(["JIRA_API_TOKEN"]), [{ name: "JIRA_API_TOKEN", value }]);
  }
  assert.deepEqual(vaults.for(bob.id).knownPermanentNames(), ["JIRA_API_TOKEN"]);
  assert.ok(existsSync(join(home.root, "users", bob.id, "secrets.json")));
  assert.equal(vaults.ofConversation(mainOf(bob.id)), vaults.for(bob.id));
});

test("project grants are sealed in the server's vault, not in secrets.json, and only for the person's own projects", () => {
  const { home, store, bob } = setup();
  for (const [id, user] of [
    ["site", TEST_USER],
    ["blog", bob.id],
  ] as const) {
    mkdirSync(join(home.root, "projects", id), { recursive: true });
    writeFileSync(join(home.root, "projects", id, "project.json"), JSON.stringify({ user, title: id, folders: [{ path: home.root }] }));
  }
  const keys = memoryKeyStore();
  const vaults = new SecretVaults(home, store, new VaultKey(home.root, keys));
  // Opening a vault writes nothing: the master key is made once something is saved.
  assert.deepEqual(vaults.for(TEST_USER).projectGrants("site"), []);
  assert.equal(existsSync(join(home.root, "server", "secrets.vault.json")), false);
  vaults.for(TEST_USER).savePermanent({ name: "JIRA_API_TOKEN", value: "owner-token" });
  vaults.for(TEST_USER).setProjectGrants("site", ["JIRA_API_TOKEN"]);
  vaults.for(TEST_USER).setProjectGrants("blog", ["JIRA_API_TOKEN"]);
  const meta = readFileSync(join(home.root, "users", TEST_USER, "secrets.json"), "utf8");
  assert.ok(!meta.includes("site"), meta);
  assert.ok(!readFileSync(join(home.root, "server", "secrets.vault.json"), "utf8").includes("JIRA_API_TOKEN"));
  vaults.dispose();

  const restarted = new SecretVaults(home, store, new VaultKey(home.root, keys));
  assert.deepEqual(restarted.for(TEST_USER).projectGrants("site"), ["JIRA_API_TOKEN"]);
  // Bob's project is not the owner's: a grant to it is dropped when the grants are read back, and for good.
  assert.deepEqual(restarted.for(TEST_USER).projectGrants("blog"), []);
  restarted.dispose();
  writeFileSync(join(home.root, "projects", "blog", "project.json"), JSON.stringify({ user: TEST_USER, title: "blog", folders: [{ path: home.root }] }));
  const again = new SecretVaults(home, store, new VaultKey(home.root, keys));
  assert.deepEqual(again.for(TEST_USER).projectGrants("blog"), [], "not back with a project of the same id");
  assert.deepEqual(again.for(TEST_USER).projectGrants("site"), ["JIRA_API_TOKEN"]);
});

test("a disabled person's routines do not come due, and notices of one person's routines use their vault only", () => {
  const { store, bob } = setup();
  const routine = (id: string, userId: string, prompt: string) =>
    store.upsertSchedule({
      ...validateScheduleInput({ userId, id, name: id, kind: "cron", cronExpr: "0 * * * *", prompt }),
      userId,
      nextRunAt: 1,
    });
  routine("mine", TEST_USER, "uses $OWNER_TOKEN");
  routine("hers", bob.id, "uses $BOB_TOKEN");
  store.setScheduleEditedIn("mine", TEST_MAIN);
  store.setScheduleEditedIn("hers", mainOf(bob.id));
  assert.deepEqual(
    store
      .dueSchedules(Date.now())
      .map((s) => s.id)
      .sort(),
    ["hers", "mine"],
  );
  store.accounts.setUserStatus(bob.id, "disabled");
  assert.deepEqual(
    store.dueSchedules(Date.now()).map((s) => s.id),
    ["mine"],
  );

  const told: [string, string[]][] = [];
  const bobVault = { knownPermanentNames: () => ["BOB_TOKEN", "OWNER_TOKEN"], hasPermanent: () => true };
  const host = {
    broadcastDock: (id: string) => void told.push([id, routineSecretNotices({ store, secrets: bobVault }, id).flatMap((n) => [...n.secrets])]),
  };
  refreshRoutineSecretNotices({ store, secrets: bobVault, host }, bob.id);
  assert.deepEqual(told, [[mainOf(bob.id), ["BOB_TOKEN"]]]);
});

test("everyone has their own managed browser: their cua-driver profile and lease", () => {
  const { home, store, bob } = setup();
  const driver = { installed: () => false, call: async () => ({ ok: true, text: "" }), end: async () => undefined };
  const browsers = new Browsers(home, store, new LeaseManager(), driver);
  assert.equal(browsers.for(bob.id).status().profileDir, cuaProfileDir(bob.id));
  assert.notEqual(browsers.for(TEST_USER).profileDir, browsers.for(bob.id).profileDir);
  assert.equal(browsers.for(bob.id), browsers.for(bob.id));
  assert.throws(() => browsers.for("nobody"), zhError(/找不到这个成员/));
  const people = browsers.computerPeople(() => true);
  assert.equal(people.sessionLabel(`browser:${bob.id}`), "Bob · Browser");
});

// macOS's own password dialog, found by its process name.
test("a password dialog holding a person's browser is told to them, once in a while", { skip: process.platform !== "darwin" }, async (t) => {
  const { home, store, bob } = setup();
  saveIdentity(home, bob.id, { name: "Sprout" });
  // A stand-in for macOS's password dialog: a process of that name, its window on screen as the driver lists it.
  const bin = join(home.root, "bin");
  mkdirSync(bin, { recursive: true });
  // Node under that name (a copy of a system binary would be killed by macOS for its signature).
  symlinkSync(process.execPath, join(bin, "SecurityAgent"));
  const agent = spawn(join(bin, "SecurityAgent"), ["-e", "setTimeout(() => {}, 30_000)"], { stdio: "ignore" });
  t.after(() => agent.kill("SIGKILL"));
  const seen = () => spawnSync("pgrep", ["-x", "SecurityAgent"], { encoding: "utf8" }).stdout.split("\n").includes(String(agent.pid));
  for (let i = 0; i < 100 && !seen(); i += 1) await sleep(50);
  assert.ok(seen(), "the stand-in is found by its name");
  const driver = {
    installed: () => true,
    call: async (_key: string, tool: string, args: Record<string, unknown>) => {
      if (tool === "browser_prepare") return { ok: false, text: "Chrome did not open a window in time" };
      if (tool === "list_windows" && args.pid === agent.pid) return { ok: true, text: "", data: { windows: [{ window_id: 1, is_on_screen: true }] } };
      return { ok: true, text: "" };
    },
    end: async () => undefined,
  };
  const pushed: PushNotifyEvent[] = [];
  const browsers = new Browsers(home, store, new LeaseManager(), driver, () => ({ notify: async (event: PushNotifyEvent) => pushed.push(event) }));
  noteClientLanguage(store, bob.id, "zh-CN");
  const tried = await browsers.for(bob.id).callTool(mainOf(bob.id), "open", { url: "https://example.com" }, home.root);
  assert.equal(tried.code, "SYSTEM_DIALOG_WAITING");
  assert.match(tried.error ?? "", /Keychain.*Do not try to type the password/);
  assert.equal(pushed.length, 1);
  assert.deepEqual(
    { ...pushed[0]!, body: undefined },
    { userId: bob.id, conversationId: mainOf(bob.id), conversationKind: "main", senderId: "main", title: "Sprout", body: undefined, kind: "reply" },
  );
  assert.match(pushed[0]!.body, /钥匙串/);
  // Asked again soon: the same answer, nobody told twice.
  assert.equal((await browsers.for(bob.id).callTool(mainOf(bob.id), "open", { url: "https://example.com" }, home.root)).code, "SYSTEM_DIALOG_WAITING");
  assert.equal(pushed.length, 1);
  // From a session: told as the session's own notices are.
  store.upsertConversation({ id: "s-bob-web", kind: "session", cwd: home.root, title: "Fix the login", userId: bob.id, ownerConversation: mainOf(bob.id) });
  const again = new Browsers(home, store, new LeaseManager(), driver, () => ({ notify: async (event: PushNotifyEvent) => pushed.push(event) }));
  await again.for(bob.id).callTool("s-bob-web", "open", { url: "https://example.com" }, home.root);
  assert.deepEqual(
    { ...pushed[1]!, body: undefined },
    { userId: bob.id, conversationId: "s-bob-web", conversationKind: "session", senderId: "session", title: "Fix the login", body: undefined, kind: "reply" },
  );
  // A driver that cannot list windows (it is what fails): its own error, nobody told.
  const failing = {
    ...driver,
    call: async (key: string, tool: string, args: Record<string, unknown>) =>
      tool === "list_windows" ? { ok: false, text: "driver down" } : driver.call(key, tool, args),
  };
  const down = new Browsers(home, store, new LeaseManager(), failing, () => ({ notify: async (event: PushNotifyEvent) => pushed.push(event) }));
  assert.equal((await down.for(bob.id).callTool(mainOf(bob.id), "open", { url: "https://example.com" }, home.root)).code, "BROWSER_UNAVAILABLE");
  assert.equal(pushed.length, 2);
  // Without the dialog, the browser is just unavailable.
  agent.kill("SIGKILL");
  await new Promise((resolve) => agent.once("exit", resolve));
  assert.equal((await browsers.for(bob.id).callTool(mainOf(bob.id), "open", { url: "https://example.com" }, home.root)).code, "BROWSER_UNAVAILABLE");
});

test("when who uses this Gooko changes, every conversation's process is renewed (send_to_member, <privacy>)", async () => {
  const root = scratch("members-recycle");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const host = new ConversationHost(home, store, { model: "test/mock" });
  const recycled: string[] = [];
  host.recycle = async (id: string) => {
    recycled.push(id);
    return true;
  };
  const gooko = new Gooko(home, store, host, { scheduler: false, autoGreet: false });
  try {
    const bob = store.accounts.createMember("Bob");
    assert.equal(recycled.length, 0, "an invite alone changes nobody's launch");
    assert.ok(store.redeemPairingCode(store.createPairingCode(bob.id, 60_000), "iPhone").ok);
    assert.ok(recycled.includes(TEST_MAIN), "the owner's Gooko learns about Bob");
    recycled.length = 0;
    store.accounts.renameUser(bob.id, "Bob");
    assert.equal(recycled.length, 0, "nothing changed");
    store.accounts.renameUser(bob.id, "Robert");
    assert.ok(recycled.includes(TEST_MAIN));
    recycled.length = 0;
    store.accounts.setUserStatus(bob.id, "disabled");
    assert.ok(recycled.includes(TEST_MAIN));
  } finally {
    await gooko.stop();
    await gooko.dispose();
    store.close();
  }
});
