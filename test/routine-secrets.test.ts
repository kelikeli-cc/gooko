import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { assistantConversationId } from "../src/assistant.ts";
import { answer } from "../src/gooko/answers.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import type { ClientContext, RoutineSecretNotice, ScheduleInfo } from "../src/protocol.ts";
import { type ScheduleInput, validateScheduleInput } from "../src/routines/scheduler.ts";
import { allowRoutineSecrets, missingRoutineSecrets, routineRev, routineSecretNotices } from "../src/routines/secrets.ts";
import type { MethodsIn } from "../src/shared/methods.ts";
import { secretAnswers } from "../src/vault/requests.ts";
import { type SecretBackend, SecretVault } from "../src/vault/secrets.ts";
import { TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

const handleSecretRequest = (ctx: unknown, method: MethodsIn<"secrets">, params: Record<string, unknown>, key: string, client: ClientContext): unknown =>
  answer(secretAnswers, ctx as never, method, { params, key, client });

const CLIENT = { userId: TEST_USER, role: "owner", deviceId: "d", deviceName: "Mac", isLocal: true, platform: "mac", remoteAddress: "" } as never;

function memoryKeychain(): SecretBackend {
  const store = new Map<string, string>();
  return {
    has: (name) => store.has(name),
    get: (name) => store.get(name),
    set: (name, value) => void store.set(name, value),
    delete: (name) => store.delete(name),
  };
}

describe("routine secrets", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-routine-secrets-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  let n = 0;

  function setup() {
    n += 1;
    const store = testStore(join(dir, `app-${n}.sqlite`));
    const vault = new SecretVault({ metaPath: join(dir, `secrets-${n}.json`), backend: memoryKeychain() });
    const broadcasts: { conversation: string; notices: readonly RoutineSecretNotice[] }[] = [];
    const messages: string[] = [];
    const saveSchedule = (input: ScheduleInput): ScheduleInfo => {
      const row = validateScheduleInput(input);
      store.upsertSchedule(row);
      return store.getSchedule(row.id)!;
    };
    const ctx = {
      store,
      secrets: vault,
      saveSchedule,
      host: {
        isBusy: () => false,
        broadcastDock: (conversation: string) => void broadcasts.push({ conversation, notices: routineSecretNotices({ store, secrets: vault }, conversation) }),
        command: async (key: string, _conversation: string, command: { message?: string }) => {
          messages.push(command.message ?? "");
          return { t: "ack", key, status: "accepted" };
        },
      },
    };
    store.upsertConversation({
      userId: TEST_USER,
      ownerConversation: TEST_MAIN,
      id: "main",
      kind: "main",
      cwd: dir,
      title: "Gooko",
      origin: "gooko",
      status: "ready",
    });
    const routine = saveSchedule({
      userId: TEST_USER,
      id: "nightly-check",
      name: "夜间巡检",
      kind: "manual",
      prompt: 'Call run_with_secrets with secrets ["EXAMPLE_TOKEN"] and report.',
      precheckScript: 'curl -fsS -H "Authorization: Bearer $OTHER_TOKEN" https://example.com',
    });
    store.setScheduleEditedIn(routine.id, "main");
    return { store, vault, ctx, broadcasts, messages, routine };
  }

  it("finds saved secrets a routine names in its prompt or script without being allowed to use them", () => {
    const schedule = { prompt: "use $API_TOKEN and MY_API_TOKEN_2", precheckScript: 'echo "$DEPLOY_KEY"', secrets: ["DEPLOY_KEY"] };
    assert.deepEqual(missingRoutineSecrets(schedule, ["API_TOKEN", "DEPLOY_KEY", "TOKEN", "UNUSED"]), ["API_TOKEN"]);
    assert.deepEqual(missingRoutineSecrets({ ...schedule, secrets: ["DEPLOY_KEY", "API_TOKEN"] }, ["API_TOKEN", "DEPLOY_KEY"]), []);
    assert.deepEqual(missingRoutineSecrets({ prompt: "", precheckScript: "echo $B_KEY $A_KEY" }, ["B_KEY", "A_KEY"]), ["A_KEY", "B_KEY"]);
  });

  it("lists a notice for the conversation that edited the routine, until the owner allows the secret", () => {
    const { store, vault, ctx, broadcasts } = setup();
    assert.deepEqual(routineSecretNotices(ctx, "main"), []);
    vault.savePermanent({ name: "EXAMPLE_TOKEN", value: "tok-1234567890" });
    assert.deepEqual(routineSecretNotices(ctx, "main"), [{ routine: "nightly-check", name: "夜间巡检", secrets: ["EXAMPLE_TOKEN"] }]);
    assert.deepEqual(routineSecretNotices(ctx, "assistant_other"), []);

    const saved = allowRoutineSecrets(ctx, "nightly-check", ["EXAMPLE_TOKEN"]);
    assert.deepEqual(saved.secrets, ["EXAMPLE_TOKEN"]);
    assert.equal(store.getSchedule("nightly-check")?.editedIn, "main");
    assert.deepEqual(routineSecretNotices(ctx, "main"), []);
    assert.deepEqual(broadcasts.at(-1), { conversation: "main", notices: [] });

    assert.throws(() => allowRoutineSecrets(ctx, "nightly-check", ["NOT_IN_KEYCHAIN"]), zhError(/没有已保存的密钥/));
    assert.throws(() => allowRoutineSecrets(ctx, "gone", ["EXAMPLE_TOKEN"]), zhError(/找不到这个定时任务/));
  });

  it("saving from the card with the routine ticked stores the secret and allows the routine in one step", () => {
    const { store, vault, ctx, messages, routine } = setup();
    const req = vault.createPendingRequest({
      conversationId: "main",
      name: "EXAMPLE_TOKEN",
      routine: { id: routine.id, name: routine.name, rev: routineRev(routine) },
    });
    assert.deepEqual(req.routine, { id: "nightly-check", name: "夜间巡检", rev: routineRev(routine) });
    const params = {
      conversationId: "main",
      requestId: req.id,
      name: "EXAMPLE_TOKEN",
      value: "tok-1234567890",
      scope: "permanent",
      scheduleId: "nightly-check",
    };
    handleSecretRequest(ctx as never, "secrets.submit", params, "k1", CLIENT);
    assert.equal(vault.hasPermanent("EXAMPLE_TOKEN"), true);
    assert.deepEqual(store.getSchedule("nightly-check")?.secrets, ["EXAMPLE_TOKEN"]);
    assert.equal(vault.getPendingRequest("main"), undefined);
    assert.ok(messages[0]?.includes("Scheduled task “夜间巡检” may use it"));
    assert.ok(!messages[0]?.includes("tok-1234567890"));

    // A secret saved already, authorized from the card with the routine ticked.
    vault.savePermanent({ name: "OTHER_TOKEN", value: "other-1234567890" });
    const stale = { conversationId: "main", name: "OTHER_TOKEN", useExisting: true, scope: "permanent", scheduleId: "nightly-check" };
    // No card on screen offers this routine (expired or replaced): the tick is refused.
    assert.throws(() => handleSecretRequest(ctx as never, "secrets.submit", stale, "k2", CLIENT), zhError(/已失效/));
    assert.deepEqual(store.getSchedule("nightly-check")?.secrets, ["EXAMPLE_TOKEN"]);
    vault.createPendingRequest({ conversationId: "main", name: "OTHER_TOKEN", routine: { id: routine.id, name: routine.name, rev: routineRev(routine) } });
    handleSecretRequest(
      ctx as never,
      "secrets.submit",
      { conversationId: "main", name: "OTHER_TOKEN", useExisting: true, scope: "permanent", scheduleId: "nightly-check" },
      "k3",
      CLIENT,
    );
    assert.deepEqual(store.getSchedule("nightly-check")?.secrets, ["EXAMPLE_TOKEN", "OTHER_TOKEN"]);
  });

  it("leaves the routine alone when the box is not ticked, and tells the assistant so", () => {
    const { store, vault, ctx, messages, routine } = setup();
    const req = vault.createPendingRequest({
      conversationId: "main",
      name: "EXAMPLE_TOKEN",
      routine: { id: routine.id, name: routine.name, rev: routineRev(routine) },
    });
    handleSecretRequest(
      ctx as never,
      "secrets.submit",
      { conversationId: "main", requestId: req.id, name: "EXAMPLE_TOKEN", value: "tok-1234567890", scope: "permanent" },
      "k1",
      CLIENT,
    );
    assert.equal(store.getSchedule("nightly-check")?.secrets, undefined);
    assert.ok(messages[0]?.includes("Scheduled task “夜间巡检” may not use it yet"));
    assert.deepEqual(routineSecretNotices(ctx, "main"), [{ routine: "nightly-check", name: "夜间巡检", secrets: ["EXAMPLE_TOKEN"] }]);
  });

  it("refuses a missing routine or a session-only secret, and stores nothing", () => {
    const { store, vault, ctx } = setup();
    const base = { conversationId: "main", name: "EXAMPLE_TOKEN", value: "tok-1234567890" };
    assert.throws(
      () => handleSecretRequest(ctx as never, "secrets.submit", { ...base, scope: "permanent", scheduleId: "gone" }, "k1", CLIENT),
      zhError(/找不到这个定时任务/),
    );
    for (const scope of ["session", "hour"]) {
      assert.throws(
        () => handleSecretRequest(ctx as never, "secrets.submit", { ...base, scope, scheduleId: "nightly-check" }, `k-${scope}`, CLIENT),
        zhError(/长期保存/),
      );
    }
    assert.equal(vault.hasPermanent("EXAMPLE_TOKEN"), false);
    assert.deepEqual(vault.listForAgent("main").authorized, []);
    assert.equal(store.getSchedule("nightly-check")?.secrets, undefined);
  });

  it("refuses the tick when the routine was edited after the card appeared, before storing anything", () => {
    const { store, vault, ctx, routine } = setup();
    const req = vault.createPendingRequest({
      conversationId: "main",
      name: "EXAMPLE_TOKEN",
      routine: { id: routine.id, name: routine.name, rev: routineRev({ ...routine, prompt: "the prompt the card was shown for" }) },
    });
    const params = { conversationId: "main", requestId: req.id, name: "EXAMPLE_TOKEN", value: "tok-1234567890", scope: "permanent", scheduleId: routine.id };
    assert.throws(() => handleSecretRequest(ctx as never, "secrets.submit", params, "k1", CLIENT), zhError(/已修改/));
    assert.equal(vault.hasPermanent("EXAMPLE_TOKEN"), false);
    assert.equal(store.getSchedule(routine.id)?.secrets, undefined);
  });

  it("a routine that cannot be saved does not make the stored secret look refused", () => {
    const { store, vault, ctx, routine } = setup();
    const req = vault.createPendingRequest({
      conversationId: "main",
      name: "EXAMPLE_TOKEN",
      routine: { id: routine.id, name: routine.name, rev: routineRev(routine) },
    });
    const broken = { ...ctx, saveSchedule: () => assert.fail("没有这个项目：gone") };
    const params = { conversationId: "main", requestId: req.id, name: "EXAMPLE_TOKEN", value: "tok-1234567890", scope: "permanent", scheduleId: routine.id };
    assert.throws(() => handleSecretRequest(broken as never, "secrets.submit", params, "k1", CLIENT), zhError(/密钥已保存.*没有这个项目/));
    assert.equal(vault.hasPermanent("EXAMPLE_TOKEN"), true);
    assert.equal(vault.getPendingRequest("main"), undefined);
    assert.equal(store.getSchedule(routine.id)?.secrets, undefined);
  });

  it("request_secret offers only a routine the asking conversation may manage", async () => {
    const { store, vault, ctx, routine } = setup();
    const dialog = { ...ctx, home: testHome(join(dir, `home-${n}`)), host: { ...ctx.host, broadcastDock: () => undefined } } as never;
    const ask = async (conversation: string, routineId?: string) => {
      const kind = conversation === "main" ? "main" : "assistant";
      store.upsertConversation({
        userId: TEST_USER,
        ownerConversation: TEST_MAIN,
        id: conversation,
        kind,
        cwd: dir,
        title: conversation,
        origin: "gooko",
        status: "ready",
      });
      const input = { name: "EXAMPLE_TOKEN", suggestedScope: "permanent", ...(routineId ? { routine: routineId } : {}) };
      await handleGookoDialog(dialog, store.conversation(conversation)!, "request_secret", input);
      return vault.getPendingRequest(conversation)?.routine;
    };
    assert.deepEqual(await ask(TEST_MAIN, routine.id), { id: "nightly-check", name: "夜间巡检", rev: routineRev(routine) });
    assert.equal(await ask(TEST_MAIN, "gone"), undefined);
    assert.equal(await ask(TEST_MAIN), undefined);
    // A specialist may ask only for a routine of its own.
    assert.equal(await ask(assistantConversationId(TEST_USER, "biscuit"), routine.id), undefined);
    const moved = ctx.saveSchedule({ ...routine, assistant: "biscuit" });
    assert.deepEqual(await ask(assistantConversationId(TEST_USER, "biscuit"), routine.id), { id: "nightly-check", name: "夜间巡检", rev: routineRev(moved) });
    assert.equal(store.getSchedule(routine.id)?.secrets, undefined);
  });
});
