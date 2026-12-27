// Whose things a request may name, over the whole table (src/shared/methods.ts): someone else's is answered like one
// that does not exist, whether `authorize` checks the id or the request's own code does.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { authorize } from "../src/access.ts";
import { ClientError, errorCode } from "../src/client-errors.ts";
import { ConversationHost } from "../src/conversations.ts";
import { Gooko } from "../src/gooko.ts";
import { mainOf } from "../src/people.ts";
import type { AssistantInfo, ClientContext, RequestMethod } from "../src/protocol.ts";
import { validateScheduleInput } from "../src/routines/scheduler.ts";
import { type IdKind, METHODS, type MethodSpec } from "../src/shared/methods.ts";
import { VaultKey } from "../src/vault/envelope.ts";
import { memoryKeyStore } from "../src/vault/master-key.ts";
import { SecretVaults } from "../src/vault/vaults.ts";
import { scratch, TEST_USER, testHome, testStore } from "./helpers.ts";

type Params = Record<string, unknown>;
const TABLE = Object.entries(METHODS) as [RequestMethod, MethodSpec][];
/** The ids a method names, without the `?` of an optional one. */
const idsOf = (spec: MethodSpec) => Object.entries(spec.ids ?? {}).map(([key, kind]) => ({ name: key.replace("?", ""), optional: key.endsWith("?"), kind }));

/** Alice, who owns the server, and Bob, a member: each with one of everything an id can name. */
async function household(t: TestContext) {
  const root = scratch("access-table");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const bob = store.accounts.createMember("Bob");
  const people = [TEST_USER, bob.id];
  const session = (userId: string) => `s-${userId}`;
  for (const userId of people) {
    store.upsertConversation({ id: mainOf(userId), kind: "main", cwd: root, title: "Gooko", userId, ownerConversation: mainOf(userId) });
    store.upsertConversation({ id: session(userId), kind: "session", cwd: root, title: "A task", userId, ownerConversation: mainOf(userId) });
  }
  const host = new ConversationHost(home, store, { model: "anthropic/claude-sonnet-4-6" });
  const secrets = new SecretVaults(home, store, new VaultKey(root, memoryKeyStore()));
  const gooko = new Gooko(home, store, host, { scheduler: false, autoGreet: false, secrets });
  t.after(async () => {
    await gooko.stop();
    store.close();
  });

  const as = (userId: string): ClientContext =>
    ({ userId, role: userId === TEST_USER ? "owner" : "member", language: "en", deviceId: `d-${userId}` }) as ClientContext;
  let key = 0;
  /** A request the way src/server.ts answers one: the access check, then the answer. */
  const ask = async (userId: string, method: RequestMethod, params: Params): Promise<Record<string, unknown>> => {
    authorize(store, root, as(userId), method, params);
    return (await gooko.handle(method, params, `k${++key}`, as(userId))) as Record<string, unknown>;
  };

  const own: Record<
    string,
    { readonly [kind in Exclude<IdKind, "handler">]: unknown } & Record<"assistant" | "skill" | "suggestion" | "login" | "request", string>
  > = {};
  for (const userId of people) {
    const project = `p-${userId}`;
    const folder = join(root, `repo-${userId}`);
    mkdirSync(folder);
    writeFileSync(join(folder, ".mcp.json"), JSON.stringify({ mcpServers: { [`docs-${userId}`]: { url: "https://docs.example.com/mcp" } } }));
    mkdirSync(join(root, "projects", project, "skills", "notes"), { recursive: true });
    writeFileSync(join(root, "projects", project, "project.json"), JSON.stringify({ user: userId, title: project, folders: [{ path: folder }] }));
    writeFileSync(join(root, "projects", project, "skills", "notes", "SKILL.md"), "---\nname: notes\ndescription: Notes.\n---\n\nTake notes.\n");
    const schedule = `r-${userId}`;
    store.upsertSchedule({
      ...validateScheduleInput({ userId, id: schedule, name: "r", kind: "cron", cronExpr: "0 9 * * *", prompt: "x" }),
      userId,
      nextRunAt: 1,
    });
    const file = (people.indexOf(userId) + 1).toString().repeat(64);
    store.files.upsertFile({ id: file, sniffedType: "image/png", size: 12 });
    store.files.insertRef({ fileId: file, conversationId: session(userId), entryId: "e", role: "markdown_media", name: "a.png", mediaType: "image/png" });
    const { assistant } = (await ask(userId, "save_assistant", { name: `Helper ${userId}` })) as { assistant: AssistantInfo };
    const suggested = store.suggestions.suggest({ userId, list: mainOf(userId), title: "Do it", sourceKind: "routine" });
    assert.ok("suggestion" in suggested && suggested.suggestion);
    const paired = store.redeemPairingCode(store.createPairingCode(userId, 60_000), "Mac");
    assert.ok(paired.ok);
    own[userId] = {
      conversation: session(userId),
      project,
      projectOrRemoved: project,
      schedule,
      scheduleOrNew: schedule,
      run: store.insertScheduleRun(schedule, Date.now()),
      device: paired.device.id,
      files: [{ id: file }],
      folders: [project],
      assistant: assistant.id,
      skill: `project:${project}:notes`,
      suggestion: suggested.suggestion.id,
      login: String((await ask(userId, "mcp_login_start", { name: "nowhere" })).loginId),
      request: secrets.for(userId).createPendingRequest({ conversationId: session(userId), name: "API_KEY" }).id,
    };
  }
  return { store, root, gooko, as, ask, secrets, alice: own[TEST_USER]!, bob: own[bob.id]!, bobId: bob.id };
}

const NOBODYS: Record<Exclude<IdKind, "handler">, unknown> = {
  conversation: "s-nobody",
  project: "p-nobody",
  projectOrRemoved: "p-nobody",
  schedule: "r-nobody",
  scheduleOrNew: "r-nobody",
  run: 999_999,
  device: "d-nobody",
  files: [{ id: "f".repeat(64) }],
  folders: ["/nowhere"],
};

/** What came of it, to compare two answers: the ids asked for are told apart by nothing but themselves. */
const outcome = async (run: () => unknown, id: unknown): Promise<string> => {
  let said: unknown;
  try {
    said = { answer: await run() };
  } catch (error) {
    said = { code: errorCode(error), text: error instanceof ClientError ? error.text : String(error) };
  }
  return JSON.stringify(said).replaceAll(String(id), "ID");
};

test("an id `authorize` checks: missing, of another form, or someone else's", async (t) => {
  const { store, root, as, alice, bob, bobId } = await household(t);
  const code = (method: RequestMethod, params: Params) => {
    try {
      authorize(store, root, as(bobId), method, params);
      return undefined;
    } catch (error) {
      assert.ok(error instanceof ClientError, `${method}: ${error}`);
      return `${error.code}: ${error.message}`;
    }
  };
  for (const [method, spec] of TABLE) {
    if (spec.access === "owner") {
      assert.match(code(method, {}) ?? "", /^forbidden: /, `${method} is the admin's`);
      continue;
    }
    const mine = Object.fromEntries(idsOf(spec).map(({ name, kind }) => [name, kind === "handler" ? "x" : bob[kind]]));
    assert.equal(code(method, mine), undefined, `${method} with one's own`);
    for (const { name, kind, optional } of idsOf(spec)) {
      for (const nothing of [undefined, null, ""]) {
        assert.equal(code(method, { ...mine, [name]: nothing }), optional ? undefined : `invalid_params: ${name} is required`, `${method} without ${name}`);
      }
      if (kind === "handler") continue;
      assert.match(code(method, { ...mine, [name]: { not: "an id" } }) ?? "", /^invalid_params: /, `${method}: ${name} of another form`);
      const theirs = code(method, { ...mine, [name]: alice[kind] });
      assert.match(theirs ?? "", /^not_found: /, `${method}: another person's ${name}`);
      const nobodys = code(method, { ...mine, [name]: NOBODYS[kind] });
      if (kind === "folders") continue; // a folder of nobody's may be anyone's
      if (kind === "projectOrRemoved" || kind === "scheduleOrNew") assert.equal(nobodys, undefined, `${method}: a ${name} there is not`);
      else assert.equal(theirs, nobodys, `${method}: another person's ${name} must not be told from none`);
    }
  }
});

test("an id a request looks up itself: another person's does nothing and is answered like none", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() }); // two answers are compared: no clock between them
  const { store, ask, secrets, alice, bob, bobId } = await household(t);
  const conversation = bob.conversation;
  const task = String(alice.conversation);
  const schedule = { name: "n", kind: "cron", cronExpr: "0 9 * * *", prompt: "x" };
  const skill = { scope: "assistant", name: "mine", description: "d", body: "b" };
  const { candidates } = (await ask(TEST_USER, "discover_mcp", {})) as { candidates: { id: string; name: string }[] };
  const server = candidates.find((c) => c.name === `docs-${TEST_USER}`)?.id;
  const { skills } = (await ask(TEST_USER, "list_skills", {})) as { skills: { id: string }[] };
  assert.ok(server && skills.some((s) => s.id === alice.skill), "what the cases name is there for Alice");
  /** Looked up in the conversation the request names, which is the caller's by then; the lookup has its own test. */
  const inConversation = new Set(["update_queue itemId", "update_queue itemIds", "stop_job jobId"]);
  /** Answered by src/server.ts itself: test/access.test.ts. */
  const onConnection = new Set(["save_draft fileIds"]);
  /** Per method and id: Alice's, what else the request needs from Bob, and one like it that nobody has. */
  type Case = readonly [theirs: string | readonly string[], rest: Params, nobodys?: string];
  const cases: Partial<Record<RequestMethod, Record<string, Case>>> = {
    task_done: { id: [task, {}] },
    task_reopen: { id: [task, {}] },
    task_park: { id: [task, { until: Date.now() + 3_600_000 }] },
    task_unpark: { id: [task, {}] },
    suggestion_accept: { id: [alice.suggestion, {}] },
    suggestion_dismiss: { id: [alice.suggestion, { reason: "irrelevant" }] },
    save_assistant: { id: [alice.assistant, { name: "Mine now" }] },
    delete_assistant: { id: [alice.assistant, {}] },
    save_schedule: { assistant: [alice.assistant, schedule] },
    get_skill: { id: [alice.skill, {}, "project:p-nobody:notes"] },
    save_skill: { previousId: [alice.skill, skill, "project:p-nobody:notes"] },
    delete_skill: { id: [alice.skill, {}, "project:p-nobody:notes"] },
    toggle_skill: { id: [alice.skill, { enabled: false }, "project:p-nobody:notes"] },
    import_mcp: { ids: [[server], {}] },
    mcp_login_complete: { loginId: [alice.login, { redirectUrl: "http://127.0.0.1:1/callback" }] },
    mcp_login_status: { loginId: [alice.login, {}] },
    mcp_login_cancel: { loginId: [alice.login, {}] },
    submit_secret: { requestId: [alice.request, { conversation, name: "API_KEY", value: "a-secret-value", scope: "session", notifyAgent: false }] },
    cancel_secret_request: { requestId: [alice.request, { conversation, notifyAgent: false }] },
  };
  // These say nothing of an id they do not know: what waited may have gone meanwhile.
  const quiet = new Set<RequestMethod>(["import_mcp", "mcp_login_status", "mcp_login_cancel", "submit_secret", "cancel_secret_request"]);
  const alices = async () =>
    JSON.stringify([
      store.conversation(task),
      store.tasks.get(task),
      store.suggestions.get(alice.suggestion),
      await ask(TEST_USER, "list_skills", {}),
      await ask(TEST_USER, "list_schedules", {}),
      await ask(TEST_USER, "assistant_profile", { conversation: `assistant_${TEST_USER}_${alice.assistant}` }),
      await ask(TEST_USER, "mcp_login_status", { loginId: alice.login }),
      secrets.for(TEST_USER).findPendingRequest(task, alice.request, "API_KEY"),
    ]);
  const before = await alices();
  for (const [method, spec] of TABLE) {
    if (spec.access === "owner") continue;
    for (const { name, kind } of idsOf(spec)) {
      if (kind !== "handler") continue;
      if (inConversation.has(`${method} ${name}`) || onConnection.has(`${method} ${name}`)) continue;
      const found = cases[method]?.[name];
      assert.ok(found, `${method} looks up ${name} itself: say here what it does with another person's`);
      const [theirs, rest, other = "nobodys"] = found;
      const nobodys = Array.isArray(theirs) ? [other] : other;
      const answers = [
        await outcome(() => ask(bobId, method, { ...rest, [name]: theirs }), theirs),
        await outcome(() => ask(bobId, method, { ...rest, [name]: nobodys }), nobodys),
      ];
      assert.equal(answers[0], answers[1], `${method}: another person's ${name} must not be told from none`);
      if (!quiet.has(method)) assert.match(answers[0] ?? "", /^\{"code":"(not_found|conflict)"/, `${method} with an unknown ${name}`);
      assert.equal(await alices(), before, `${method} changed what is another person's`);
    }
  }
});

test("while the server is about to restart, a request that starts or changes something is refused, and the rest still works", async (t) => {
  const { gooko, ask, alice } = await household(t);
  const conversation = alice.conversation;
  gooko.setHold(true);
  for (const [method, spec] of TABLE) {
    if (spec.whileRestarting === "allow") continue;
    assert.notEqual(spec.area, "connection", `${method}: src/server.ts answers it and refuses nothing`);
    const params = Object.fromEntries(idsOf(spec).map(({ name, kind }) => [name, kind === "handler" ? "x" : alice[kind]]));
    await assert.rejects(ask(TEST_USER, method, params), (error) => errorCode(error) === "restarting", method);
  }
  await assert.rejects(ask(TEST_USER, "session_run_script", { conversation, action: "start" }), (error) => errorCode(error) === "restarting");
  await assert.rejects(ask(TEST_USER, "model_auth", { action: "start", provider: "x", method: "oauth" }), (error) => errorCode(error) === "restarting");
  // What is running can still be stopped, and a sign-in called off.
  await ask(TEST_USER, "session_run_script", { conversation, action: "stop" });
  await ask(TEST_USER, "mcp_login_cancel", { loginId: alice.login });
  await ask(TEST_USER, "mark_read", { conversation });
});
