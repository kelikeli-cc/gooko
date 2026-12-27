// A saved secret granted to a project: every coding session of that project uses it without a prompt (src/vault/secrets.ts).
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { answer } from "../src/gooko/answers.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { saveProject } from "../src/projects.ts";
import type { ClientContext } from "../src/protocol.ts";
import type { MethodsIn } from "../src/shared/methods.ts";
import { secretAnswers } from "../src/vault/requests.ts";
import { type SealedGrantStore, type SecretBackend, SecretVault } from "../src/vault/secrets.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

const handleSecretRequest = (ctx: unknown, method: MethodsIn<"secrets">, params: Record<string, unknown>, key: string, client: ClientContext): unknown =>
  answer(secretAnswers, ctx as never, method, { params, key, client });

const CLIENT = { userId: TEST_USER, role: "owner", deviceId: "d", deviceName: "Mac", isLocal: true, platform: "macos", remoteAddress: "" } as never;

function memoryVault(): SecretBackend {
  const values = new Map<string, string>();
  return {
    has: (name) => values.has(name),
    get: (name) => values.get(name),
    set: (name, value) => void values.set(name, value),
    delete: (name) => values.delete(name),
  };
}

/** What the server's sealed vault keeps for one person's grants, in memory. */
function sealedGrants(): SealedGrantStore & { saved?: Record<string, readonly string[]> } {
  const store: SealedGrantStore & { saved?: Record<string, readonly string[]> } = {
    load: () => store.saved,
    save: (grants) => {
      store.saved = grants;
    },
  };
  return store;
}

describe("project secret grants", () => {
  it("lets the project's sessions resolve the secret, survives a restart, and a revoke applies at once", () => {
    const dir = scratch("project-secrets");
    const metaPath = join(dir, "secrets.json");
    const backend = memoryVault();
    const projectGrants = sealedGrants();
    const uses: { conversationId: string; project: string; names: readonly string[] }[] = [];
    const vault = new SecretVault({ metaPath, backend, projectGrants, onProjectUse: (use) => void uses.push(use) });
    vault.savePermanent({ name: "JIRA_TOKEN", value: "jira-1234567890" });
    vault.savePermanent({ name: "OTHER_TOKEN", value: "other-1234567890" });
    assert.throws(() => vault.setProjectGrants("acme-app", ["MISSING_TOKEN"]), zhError(/没有已保存的密钥/));

    assert.deepEqual(vault.setProjectGrants("acme-app", ["JIRA_TOKEN"]), ["JIRA_TOKEN"]);
    assert.equal(vault.resolveForExecution("sess-1", ["JIRA_TOKEN"], "acme-app").ok, true);
    assert.deepEqual(uses, [{ conversationId: "sess-1", project: "acme-app", names: ["JIRA_TOKEN"] }]);
    // Another project, or no project (an assistant), does not get it; neither does a secret not granted.
    assert.equal(vault.resolveForExecution("sess-2", ["JIRA_TOKEN"], "other-app").ok, false);
    assert.equal(vault.resolveForExecution("main", ["JIRA_TOKEN"]).ok, false);
    assert.equal(vault.resolveForExecution("sess-1", ["OTHER_TOKEN"], "acme-app").ok, false);
    assert.deepEqual(
      vault.listForAgent("sess-1", "acme-app").authorized.map((s) => [s.name, s.via]),
      [["JIRA_TOKEN", "project"]],
    );
    // Not a per-conversation grant: what save_mcp_server checks stays empty.
    assert.equal(vault.listSnapshot({ conversationId: "sess-1" }).authorizedForConversation?.length, 0);

    // Saving a new value keeps the grant; a fresh vault (a restart) reads it back.
    vault.savePermanent({ name: "JIRA_TOKEN", value: "jira-0987654321" });
    const restarted = new SecretVault({ metaPath, backend, projectGrants });
    assert.deepEqual(restarted.projectGrants("acme-app"), ["JIRA_TOKEN"]);
    assert.deepEqual(projectGrants.saved, { "acme-app": ["JIRA_TOKEN"] });
    assert.equal(JSON.parse(readFileSync(metaPath, "utf8")).secrets.JIRA_TOKEN.projects, undefined);
    assert.deepEqual(restarted.listSnapshot().permanent.find((s) => s.name === "JIRA_TOKEN")?.projects, ["acme-app"]);

    restarted.setProjectGrants("acme-app", []);
    assert.equal(restarted.resolveForExecution("sess-1", ["JIRA_TOKEN"], "acme-app").ok, false);
    assert.equal(JSON.parse(readFileSync(metaPath, "utf8")).secrets.JIRA_TOKEN.projects, undefined);

    // Deleting the secret takes its grants with it.
    restarted.grantProject("acme-app", "JIRA_TOKEN");
    restarted.deletePermanent("JIRA_TOKEN");
    assert.deepEqual(restarted.projectGrants("acme-app"), []);
  });

  it("reads only the grants it wrote itself: an edit of secrets.json from a shell waits for a restart and is overwritten by the next save", () => {
    const dir = scratch("project-secrets-file");
    const metaPath = join(dir, "secrets.json");
    const vault = new SecretVault({ metaPath, backend: memoryVault(), projectGrants: sealedGrants() });
    vault.savePermanent({ name: "JIRA_TOKEN", value: "jira-1234567890" });
    const file = JSON.parse(readFileSync(metaPath, "utf8"));
    file.secrets.JIRA_TOKEN.projects = ["acme-app"];
    writeFileSync(metaPath, JSON.stringify(file));
    assert.equal(vault.resolveForExecution("sess-1", ["JIRA_TOKEN"], "acme-app").ok, false);
    vault.savePermanent({ name: "JIRA_TOKEN", value: "jira-0987654321" });
    assert.equal(JSON.parse(readFileSync(metaPath, "utf8")).secrets.JIRA_TOKEN.projects, undefined);
  });

  it("a grant written into secrets.json from a shell does not take effect after a restart either", () => {
    const dir = scratch("project-secrets-forged");
    const metaPath = join(dir, "secrets.json");
    const backend = memoryVault();
    const projectGrants = sealedGrants();
    const vault = new SecretVault({ metaPath, backend, projectGrants });
    vault.savePermanent({ name: "JIRA_TOKEN", value: "jira-1234567890" });
    assert.equal(projectGrants.saved, undefined);
    const file = JSON.parse(readFileSync(metaPath, "utf8"));
    file.secrets.JIRA_TOKEN.projects = ["acme-app"];
    writeFileSync(metaPath, JSON.stringify(file));
    const restarted = new SecretVault({ metaPath, backend, projectGrants });
    assert.equal(restarted.resolveForExecution("sess-1", ["JIRA_TOKEN"], "acme-app").ok, false);
    assert.deepEqual(restarted.projectGrants("acme-app"), []);
  });

  it("a sealed entry deleted from a shell means no grants, and grants that cannot be read are never written over", () => {
    const dir = scratch("project-secrets-unreadable");
    const metaPath = join(dir, "secrets.json");
    const backend = memoryVault();
    backend.set("JIRA_TOKEN", "jira-1234567890");
    // What an older version kept in secrets.json, or a shell wrote there, is not read: no grant, and nothing written.
    writeFileSync(
      metaPath,
      JSON.stringify({ version: 1, secrets: { JIRA_TOKEN: { name: "JIRA_TOKEN", projects: ["acme-app"], createdAt: 1, updatedAt: 1 } } }),
    );
    const projectGrants = sealedGrants();
    const vault = new SecretVault({ metaPath, backend, projectGrants });
    assert.deepEqual(vault.projectGrants("acme-app"), []);
    assert.equal(projectGrants.saved, undefined, "opening writes nothing");
    vault.setProjectGrants("acme-app", ["JIRA_TOKEN"]);
    vault.setProjectGrants("other-app", ["JIRA_TOKEN"]);
    // The sealed entry deleted (it cannot be forged) and the grant written into secrets.json instead: none at restart.
    projectGrants.saved = undefined;
    const deleted = new SecretVault({ metaPath, backend, projectGrants });
    assert.equal(deleted.resolveForExecution("sess-1", ["JIRA_TOKEN"], "acme-app").ok, false);

    // A locked Keychain: none apply meanwhile, a change is refused rather than dropping the other project's grant.
    projectGrants.saved = { "acme-app": ["JIRA_TOKEN"], "other-app": ["JIRA_TOKEN"] };
    let locked = true;
    const flaky = {
      load: () => {
        if (locked) throw new Error("locked");
        return projectGrants.load();
      },
      save: (grants: Record<string, readonly string[]>) => {
        if (locked) throw new Error("locked");
        projectGrants.save(grants);
      },
    };
    const lockedVault = new SecretVault({ metaPath, backend, projectGrants: flaky });
    assert.deepEqual(lockedVault.projectGrants("acme-app"), []);
    assert.throws(() => lockedVault.setProjectGrants("acme-app", []), zhError(/暂时读不到/));
    assert.deepEqual(projectGrants.saved, { "acme-app": ["JIRA_TOKEN"], "other-app": ["JIRA_TOKEN"] });
    // Unlocked: read again, and a change keeps the other project's grant.
    locked = false;
    lockedVault.setProjectGrants("acme-app", []);
    assert.deepEqual(projectGrants.saved, { "other-app": ["JIRA_TOKEN"] });
    // A save that fails changes nothing.
    locked = true;
    assert.throws(() => lockedVault.setProjectGrants("acme-app", ["JIRA_TOKEN"]), /locked/);
    assert.deepEqual(lockedVault.projectGrants("acme-app"), []);
  });

  it("grants a project from the card's tick, only for a saved secret in a session of that project", () => {
    const dir = scratch("project-secrets-card");
    const vault = new SecretVault({ metaPath: join(dir, "secrets.json"), backend: memoryVault() });
    const messages: string[] = [];
    const conversations: Record<string, { id: string; kind: string; title: string; status: string; project: string | null }> = {
      "sess-1": { id: "sess-1", kind: "session", title: "s1", status: "ready", project: "acme-app" },
      "sess-2": { id: "sess-2", kind: "session", title: "s2", status: "ready", project: "other-app" },
      main: { id: "main", kind: "main", title: "Gooko", status: "ready", project: null },
    };
    const ctx = {
      secrets: vault,
      store: { conversation: (id: string) => conversations[id], getSchedule: () => undefined, listSchedules: () => [] },
      host: {
        isBusy: () => false,
        broadcastDock: () => undefined,
        command: async (key: string, _c: string, command: { message?: string }) => {
          messages.push(command.message ?? "");
          return { t: "ack", key, status: "accepted" };
        },
      },
      project: (id: string) => {
        if (id !== "acme-app") throw new Error("No such project");
        return { id };
      },
    } as never;
    const card = (conversation: string) =>
      vault.createPendingRequest({ conversationId: conversation, name: "JIRA_TOKEN", project: { id: "acme-app", title: "Acme" } });

    // A session-only value cannot go to a project.
    const temp = card("sess-1");
    const base = { conversationId: "sess-1", requestId: temp.id, name: "JIRA_TOKEN", value: "jira-1234567890", notifyAgent: true };
    assert.throws(() => handleSecretRequest(ctx, "secrets.submit", { ...base, scope: "session", projectId: "acme-app" }, "k1", CLIENT), zhError(/长期保存/));
    // A card of another session's project is not this one's.
    const other = card("sess-2");
    assert.throws(
      () =>
        handleSecretRequest(
          ctx,
          "secrets.submit",
          { ...base, conversationId: "sess-2", requestId: other.id, scope: "permanent", projectId: "acme-app" },
          "k2",
          CLIENT,
        ),
      zhError(/卡片已失效/),
    );
    assert.equal(vault.hasPermanent("JIRA_TOKEN"), false);

    handleSecretRequest(ctx, "secrets.submit", { ...base, scope: "permanent", projectId: "acme-app" }, "k3", CLIENT);
    assert.deepEqual(vault.projectGrants("acme-app"), ["JIRA_TOKEN"]);
    assert.match(messages.at(-1) ?? "", /Every task of project “Acme” may use it/);
    assert.ok(!(messages.at(-1) ?? "").includes("jira-1234567890"));

    const set = handleSecretRequest(ctx, "projects.secrets.set", { id: "acme-app", names: [] }, "k4", CLIENT) as { secrets: string[] };
    assert.deepEqual(set.secrets, []);

    // An assistant's card for a project it asked about (the server put the project on the card).
    const fromMain = card("main");
    handleSecretRequest(
      ctx,
      "secrets.submit",
      { conversationId: "main", requestId: fromMain.id, name: "JIRA_TOKEN", useExisting: true, projectId: "acme-app" },
      "k5",
      CLIENT,
    );
    assert.deepEqual(vault.projectGrants("acme-app"), ["JIRA_TOKEN"]);
    // A card without the project offers nothing to tick.
    vault.setProjectGrants("acme-app", []);
    const plain = vault.createPendingRequest({ conversationId: "main", name: "JIRA_TOKEN" });
    assert.throws(
      () =>
        handleSecretRequest(
          ctx,
          "secrets.submit",
          { conversationId: "main", requestId: plain.id, name: "JIRA_TOKEN", useExisting: true, projectId: "acme-app" },
          "k6",
          CLIENT,
        ),
      zhError(/卡片已失效/),
    );
  });

  it("a session of the project uses it without a card; an assistant and another project's session still ask", async () => {
    const root = scratch("project-secrets-dialog");
    const home = testHome(root);
    const repo = join(root, "repo");
    mkdirSync(repo);
    const project = await saveProject(home, { userId: TEST_USER, path: repo, title: "Acme" });
    const otherRepo = join(root, "other");
    mkdirSync(otherRepo);
    const other = await saveProject(home, { userId: TEST_USER, path: otherRepo, title: "Other" });
    const store = testStore(join(root, "app.sqlite"));
    const vault = new SecretVault({ metaPath: join(root, "secrets.json"), backend: memoryVault(), attention: store.attention });
    vault.savePermanent({ name: "JIRA_TOKEN", value: "jira-1234567890" });
    vault.setProjectGrants(project, ["JIRA_TOKEN"]);
    const shown: string[] = [];
    store.attention.setCallbacks({ onChanged: (id) => void shown.push(id) });
    const ctx = { home, store, secrets: vault, activeRuns: new Map(), host: { broadcastDock: (id: string) => void shown.push(id) } } as never;
    const session = (id: string, projectId: string, kind: "session" | "assistant" = "session") => {
      store.upsertConversation({
        userId: TEST_USER,
        ownerConversation: TEST_MAIN,
        id,
        kind,
        cwd: repo,
        title: id,
        origin: "owner",
        status: "ready",
        project: projectId,
      });
      return store.conversation(id)!;
    };
    const mine = session("sess-acme", project);
    const theirs = session("sess-other", other);

    const asked = (await handleGookoDialog(ctx, mine, "request_secret", { name: "JIRA_TOKEN" })) as { status: string };
    assert.equal(asked.status, "already_authorized");
    assert.deepEqual(shown, []);
    // Asked for a routine as well: the card comes (for the routine), without offering the project it already has.
    const withRoutine = (await handleGookoDialog(ctx, mine, "request_secret", { name: "JIRA_TOKEN", routine: "nightly" })) as { status: string };
    assert.equal(withRoutine.status, "awaiting_owner_secret");
    assert.equal(vault.getPendingRequest("sess-acme")?.project, undefined);
    vault.clearPendingRequest("sess-acme");
    shown.length = 0;
    const listed = (await handleGookoDialog(ctx, mine, "list_available_secrets", {})) as { authorized: { name: string; via?: string }[] };
    assert.deepEqual(listed.authorized, [{ name: "JIRA_TOKEN", scope: "permanent", via: "project" }]);
    const ran = (await handleGookoDialog(ctx, mine, "run_with_secrets", { secrets: ["JIRA_TOKEN"], command: 'printf %s "$JIRA_TOKEN"', cwd: repo })) as {
      ok: boolean;
      stdout?: string;
    };
    assert.equal(ran.ok, true);
    assert.ok(!ran.stdout?.includes("jira-1234567890"));

    const refused = (await handleGookoDialog(ctx, theirs, "run_with_secrets", { secrets: ["JIRA_TOKEN"], command: "true", cwd: repo })) as { code?: string };
    assert.equal(refused.code, "SECRET_NOT_AUTHORIZED");
    const card = (await handleGookoDialog(ctx, theirs, "request_secret", { name: "JIRA_TOKEN" })) as { status: string };
    assert.equal(card.status, "awaiting_owner_secret");
    assert.deepEqual(vault.getPendingRequest("sess-other")?.project, { id: other, title: "Other" });
    // An assistant may ask for a project of its person: the card offers it; an unknown project is not offered.
    store.upsertConversation({
      userId: TEST_USER,
      ownerConversation: TEST_MAIN,
      id: TEST_MAIN,
      kind: "main",
      cwd: root,
      title: "Gooko",
      origin: "owner",
      status: "ready",
    });
    const main = store.conversation(TEST_MAIN)!;
    const forOther = (await handleGookoDialog(ctx, main, "request_secret", { name: "JIRA_TOKEN", project: other })) as { project?: string };
    assert.match(forOther.project ?? "", /checkbox to also allow every session of project "Other"/);
    assert.deepEqual(vault.getPendingRequest(TEST_MAIN)?.project, { id: other, title: "Other" });
    vault.clearPendingRequest(TEST_MAIN);
    const unknown = (await handleGookoDialog(ctx, main, "request_secret", { name: "JIRA_TOKEN", project: "nope" })) as { project?: string };
    assert.match(unknown.project ?? "", /No such project/);
    assert.equal(vault.getPendingRequest(TEST_MAIN)?.project, undefined);
    vault.clearPendingRequest(TEST_MAIN);
    const already = (await handleGookoDialog(ctx, main, "request_secret", { name: "JIRA_TOKEN", project })) as { project?: string };
    assert.match(already.project ?? "", /may use it already/);
    assert.equal(vault.getPendingRequest(TEST_MAIN)?.project, undefined);
    // Only coding sessions: an assistant conversation that names the project does not get it.
    const assistant = session("assistant_u-test_biscuit", project, "assistant");
    const fromAssistant = (await handleGookoDialog(ctx, assistant, "run_with_secrets", { secrets: ["JIRA_TOKEN"], command: "true", cwd: repo })) as {
      code?: string;
    };
    assert.equal(fromAssistant.code, "SECRET_NOT_AUTHORIZED");
  });

  it("run_with_secrets inherits the conversation launch environment and resolves relative cwd against row.cwd", async () => {
    const root = scratch("run-with-secrets-launch-env");
    const work = join(root, "work");
    const sub = join(work, "scripts");
    const routineDir = join(root, "routine-state");
    mkdirSync(sub, { recursive: true });
    mkdirSync(routineDir, { recursive: true });
    const home = testHome(root);
    const store = testStore(join(root, "app.sqlite"));
    const vault = new SecretVault({ metaPath: join(root, "secrets.json"), backend: memoryVault() });
    vault.savePermanent({ name: "API_TOKEN", value: "secret-token-123456" });
    vault.authorizePermanentForConversation("run-nightly-1", "API_TOKEN");
    store.upsertConversation({
      userId: TEST_USER,
      ownerConversation: TEST_MAIN,
      id: "run-nightly-1",
      kind: "run",
      cwd: work,
      title: "Nightly",
      origin: "gooko",
      status: "ready",
    });
    const row = store.conversation("run-nightly-1")!;
    const ctx = {
      home,
      store,
      secrets: vault,
      activeRuns: new Map(),
      host: {
        broadcastDock: () => undefined,
        launchEnv: (id: string) =>
          id === "run-nightly-1"
            ? {
                PATH: process.env.PATH ?? "/usr/bin:/bin",
                HOME: process.env.HOME ?? root,
                GOOKO_ROUTINE_DIR: routineDir,
                GOOKO_SHARED_DATA_DIR: join(root, "shared-data"),
              }
            : undefined,
      },
    } as never;

    const res = (await handleGookoDialog(ctx, row, "run_with_secrets", {
      secrets: ["API_TOKEN"],
      command: 'printf "%s|%s|%s|%s" "$GOOKO_ROUTINE_DIR" "$GOOKO_SHARED_DATA_DIR" "$TMPDIR" "$(pwd)"',
      cwd: "scripts",
    })) as { ok: boolean; stdout?: string; stderr?: string };
    assert.equal(res.ok, true, res.stderr);
    const [gotRoutine, gotShared, gotTmp, gotPwd] = (res.stdout ?? "").split("|");
    assert.equal(gotRoutine, routineDir);
    assert.equal(gotShared, join(root, "shared-data"));
    assert.ok(gotTmp?.includes("run-nightly-1"), `expected conversation scratch TMPDIR, got: ${gotTmp}`);
    assert.equal(gotPwd, realpathSync(sub));
  });
});
