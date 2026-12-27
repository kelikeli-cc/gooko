import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { MemoryAttentionBackend } from "../src/attention/backend.ts";
import { AttentionStore } from "../src/attention/store.ts";
import { answer } from "../src/gooko/answers.ts";
import type { ClientContext } from "../src/protocol.ts";
import type { MethodsIn } from "../src/shared/methods.ts";
import { executeCommandWithSecrets, secretShell } from "../src/vault/exec.ts";
import { secretAnswers } from "../src/vault/requests.ts";
import { redactSecrets, type SecretBackend, SecretVault, validateSecretName, validateSecretValue } from "../src/vault/secrets.ts";
import { zhError } from "./helpers.ts";

const handleSecretRequest = (ctx: unknown, method: MethodsIn<"secrets">, params: Record<string, unknown>, key: string, client: ClientContext): unknown =>
  answer(secretAnswers, ctx as never, method, { params, key, client });

const CLIENT = { userId: "u-test", role: "owner", deviceId: "d", deviceName: "Mac", isLocal: true, platform: "mac", remoteAddress: "" } as never;

function makeMemoryKeychain(): SecretBackend & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    has: (name) => store.has(name),
    get: (name) => store.get(name),
    set: (name, value) => {
      store.set(name, value);
    },
    delete: (name) => store.delete(name),
  };
}

describe("SecretVault & output redaction", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-secrets-test-"));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("validates env-safe secret names and blocks reserved host variables", () => {
    assert.equal(validateSecretName("  EXAMPLE_TOKEN  "), "EXAMPLE_TOKEN");
    assert.equal(validateSecretName("my_api_key_2"), "my_api_key_2");
    assert.throws(() => validateSecretName("1INVALID"));
    assert.throws(() => validateSecretName("BAD-NAME"));
    assert.throws(() => validateSecretName("A"));
    assert.throws(() => validateSecretName("PATH"));
    assert.throws(() => validateSecretName("GOOKO_SECRET"));
    assert.throws(() => validateSecretName("DYLD_INSERT_LIBRARIES"));
    assert.throws(() => validateSecretName("HTTP_PROXY"));
    assert.throws(() => validateSecretName("ZDOTDIR"));
    assert.throws(() => validateSecretName("BASH_ENV"));
    assert.throws(() => validateSecretValue("   \n  "));
    assert.throws(() => validateSecretValue("abc\0def"));
    assert.equal(validateSecretValue("\n  keep-me  \n"), "  keep-me  ");
  });

  it("redacts raw, URL-encoded, Base64, JSON-escaped, and multiline secrets while avoiding short-secret false positives", () => {
    const token = "sk-live=abc/def+12345";
    const url = encodeURIComponent(token);
    const b64 = Buffer.from(token, "utf8").toString("base64");
    const b64NoPad = b64.replace(/=+$/, "");
    const pem = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ\n-----END PRIVATE KEY-----";

    const log = [
      `Ansible build ok`,
      `raw=${token}`,
      `url=${url}`,
      `b64=${b64}`,
      `b64nopad=${b64NoPad}`,
      `pem_line=MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ`,
      `header=-----BEGIN PRIVATE KEY-----`,
    ].join("\n");

    const res = redactSecrets(log, [
      { name: "SHORT_PIN", value: "sib" }, // < 8 chars: must NOT corrupt "Ansible"
      { name: "API_TOKEN", value: token },
      { name: "SSH_KEY", value: pem },
    ]);

    assert.ok(res.text.includes("Ansible build ok"), "short secret must not corrupt normal words");
    assert.ok(!res.text.includes(token));
    assert.ok(!res.text.includes(url));
    assert.ok(!res.text.includes(b64));
    assert.ok(!res.text.includes(b64NoPad));
    assert.ok(!res.text.includes("MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ"));
    assert.ok(res.text.includes("-----BEGIN PRIVATE KEY-----"), "generic PEM header marker should not be globally masked");
    assert.ok(res.text.includes("[REDACTED:API_TOKEN]"));
    assert.ok(res.text.includes("[REDACTED:SSH_KEY]"));
    assert.equal(res.redactedCount >= 5, true);
  });

  it("redacts a secret inside a longer Base64, Base64url or hex run, whatever comes before it", () => {
    // `curl -u bob:$TOKEN` prints the Base64 of "bob:<token>": the token's encoding there depends on how many bytes
    // come first. Every prefix length 0-5 covers each of the three byte alignments twice; the tail moves its end.
    const token = "fake+token/with~mixed>bytes?";
    const secrets = [{ name: "API_TOKEN", value: token }];
    for (const encoding of ["base64", "base64url", "hex"] as const) {
      for (const prefix of ["", "b", "bo", "bob", "bob:", "alice"]) {
        for (const tail of ["", "!", "!!", "@example.com"]) {
          const blob = Buffer.from(`${prefix}${token}${tail}`).toString(encoding);
          for (const encoded of encoding === "hex" ? [blob, blob.toUpperCase()] : [blob]) {
            const res = redactSecrets(`Authorization: Basic ${encoded}`, secrets);
            const where = `${encoding} after ${JSON.stringify(prefix)}, before ${JSON.stringify(tail)}`;
            assert.equal(res.redactedCount, 1, where);
            // Around the mark, only the prefix and tail and the few characters that share bits with them.
            const left = res.text.slice("Authorization: Basic ".length).replace("[REDACTED:API_TOKEN]", "");
            assert.ok(left.length <= encoded.length - 2 * token.length * (encoding === "hex" ? 1 : 2 / 3) + 4, where);
          }
        }
      }
    }
    // The shortest secret redacted (8 characters) still gives cores long enough to use; ordinary text is left alone.
    const short = [{ name: "PIN8", value: "q7#Lm2!x" }];
    for (const prefix of ["", "b", "bo"]) {
      const blob = Buffer.from(`${prefix}q7#Lm2!x tail`).toString("base64");
      assert.ok(redactSecrets(blob, short).text.includes("[REDACTED:PIN8]"), `8 characters after ${prefix.length} bytes`);
    }
    const ordinary = [
      `Authorization: Basic ${Buffer.from("bob:ordinary-password").toString("base64")}`,
      Buffer.from("a long run of ordinary bytes that holds no secret at all").toString("base64"),
      Buffer.from("deadbeef cafe 0123456789abcdef").toString("hex"),
      "commit 3f2a9c1d8e7b6a5f4e3d2c1b0a9f8e7d6c5b4a3f",
    ].join("\n");
    assert.deepEqual(redactSecrets(ordinary, [...secrets, ...short]), { text: ordinary, redactedCount: 0, redactedNames: [] });
  });

  it("isolates temporary secrets per conversation, honors 1-hour expiry, and never writes values to secrets.json", () => {
    let now = 1_000_000;
    const kc = makeMemoryKeychain();
    const metaPath = join(dir, "secrets-iso.json");
    const vault = new SecretVault({ metaPath, backend: kc, now: () => now });

    vault.saveTemporary({ conversationId: "conv-a", name: "TEMP_KEY", value: "temp-super-secret-value", scope: "hour", label: "Temp" });
    vault.savePermanent({ name: "PERM_KEY", value: "perm-super-secret-value", label: "Permanent" });

    // Metadata file must never contain any plaintext secret values.
    const metaRaw = readFileSync(metaPath, "utf8");
    assert.ok(metaRaw.includes("PERM_KEY"));
    assert.ok(!metaRaw.includes("perm-super-secret-value"));
    assert.ok(!metaRaw.includes("temp-super-secret-value"));

    // conv-a can resolve TEMP_KEY, conv-b cannot.
    const rA = vault.resolveForExecution("conv-a", ["TEMP_KEY"]);
    assert.equal(rA.ok, true);
    const rB = vault.resolveForExecution("conv-b", ["TEMP_KEY"]);
    assert.equal(rB.ok, false);

    // Permanent key requires explicit authorization per conversation.
    const unauth = vault.resolveForExecution("conv-a", ["PERM_KEY"]);
    assert.equal(unauth.ok, false);
    vault.authorizePermanentForConversation("conv-a", "PERM_KEY");
    const auth = vault.resolveForExecution("conv-a", ["PERM_KEY"]);
    assert.equal(auth.ok, true);

    // After 1 hour, temporary key expires automatically.
    now += 60 * 60 * 1000 + 1;
    const expired = vault.resolveForExecution("conv-a", ["TEMP_KEY"]);
    assert.equal(expired.ok, false);
  });

  it("executes runWithSecrets with scoped env injection and redacts leaked stdout and stderr", async () => {
    const kc = makeMemoryKeychain();
    const vault = new SecretVault({ metaPath: join(dir, "secrets-run.json"), backend: kc });
    const secretVal = "gooko_secret_9876543210_xyz";
    vault.saveTemporary({ conversationId: "main", name: "DEMO_SECRET", value: secretVal, scope: "session" });

    // Unauthorized secret fails cleanly before spawning anything.
    const blocked = await vault.runWithSecrets({
      conversationId: "main",
      secrets: ["MISSING_SECRET"],
      command: "echo hi",
      cwd: dir,
      baseEnv: process.env,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, "SECRET_NOT_AUTHORIZED");
    assert.deepEqual(blocked.missing, ["MISSING_SECRET"]);

    // Authorized secret is injected into child env, and accidental stdout/stderr prints are redacted.
    const run = await vault.runWithSecrets({
      conversationId: "main",
      secrets: ["DEMO_SECRET"],
      command: 'len=$(printf "%s" "$DEMO_SECRET" | wc -c | tr -d " "); echo "len=$len leak=$DEMO_SECRET"; echo "err=$DEMO_SECRET" >&2',
      cwd: dir,
      baseEnv: process.env,
    });
    assert.equal(run.ok, true);
    assert.equal(run.exitCode, 0);
    assert.equal(run.redacted, true);
    assert.deepEqual(run.secretsUsed, ["DEMO_SECRET"]);
    assert.ok(run.stdout?.includes(`len=${secretVal.length}`));
    assert.ok(run.stdout?.includes("leak=[REDACTED:DEMO_SECRET]"));
    assert.ok(!run.stdout?.includes(secretVal));
    assert.ok(run.stderr?.includes("err=[REDACTED:DEMO_SECRET]"));
    assert.ok(!run.stderr?.includes(secretVal));
  });

  it("cuts a command's long output between characters", async () => {
    const vault = new SecretVault({ metaPath: join(dir, "secrets-long.json"), backend: makeMemoryKeychain() });
    vault.saveTemporary({ conversationId: "main", name: "DEMO_SECRET", value: "gooko_secret_9876543210_xyz", scope: "session" });
    const run = await vault.runWithSecrets({
      conversationId: "main",
      secrets: ["DEMO_SECRET"],
      command: `"${process.execPath}" -e 'process.stdout.write("x" + "你".repeat(20000))'`,
      cwd: dir,
      baseEnv: process.env,
    });
    assert.equal(run.truncated, true);
    assert.match(run.stdout ?? "", /^x你+$/);
  });

  it("tracks pending secret requests with saved-secret detection and clears on cancel/revoke", () => {
    const kc = makeMemoryKeychain();
    kc.set("EXISTING_KEY", "already-there-123456");
    const vault = new SecretVault({ metaPath: join(dir, "secrets-req.json"), backend: kc });

    const req = vault.createPendingRequest({
      conversationId: "main",
      name: "EXISTING_KEY",
      reason: "Call media API",
    });
    assert.equal(req.existsInKeychain, true);
    assert.equal(req.suggestedScope, "permanent");
    assert.equal(vault.getPendingRequest("main")?.id, req.id);

    const cleared = vault.clearPendingRequest("main", req.id);
    assert.equal(cleared?.id, req.id);
    assert.equal(vault.getPendingRequest("main"), undefined);
  });

  it("silently expires pending secret requests after 24 hours", () => {
    let now = 10_000_000;
    const kc = makeMemoryKeychain();
    const vault = new SecretVault({ metaPath: join(dir, "secrets-ttl.json"), backend: kc, now: () => now });

    const req = vault.createPendingRequest({ conversationId: "main", name: "EXPIRE_KEY" });
    now += 23 * 60 * 60 * 1000;
    assert.equal(vault.getPendingRequest("main")?.id, req.id);

    now += 60 * 60 * 1000;
    assert.equal(vault.getPendingRequest("main"), undefined);
    assert.equal(vault.clearPendingRequest("main", req.id), undefined);
  });

  it("wakes the exact requesting conversation on submit/cancel and stays silent on proactive manual injection", () => {
    const kc = makeMemoryKeychain();
    const attention = new AttentionStore(new MemoryAttentionBackend(), { scheduleTimer: false });
    const vault = new SecretVault({ metaPath: join(dir, "secrets-wake.json"), backend: kc, attention });
    const dispatched: { key: string; conversation: string; command: { type: string; message?: string }; actor?: unknown }[] = [];
    const broadcasts: { conversation: string; pending: unknown }[] = [];
    let busy = false;
    attention.setCallbacks({ onChanged: (conversation) => broadcasts.push({ conversation, pending: vault.getPendingRequest(conversation) }) });

    const ctx = {
      secrets: vault,
      store: {
        conversation: (id: string) => (id === "assistant_biscuit" || id === "sess-1" ? { id, title: id } : undefined),
      },
      host: {
        isBusy: () => busy,
        broadcastDock: (conversation: string) => {
          broadcasts.push({ conversation, pending: vault.getPendingRequest(conversation) });
        },
        command: async (key: string, conversation: string, command: { type: string; message?: string }, _client?: unknown, actor?: unknown) => {
          dispatched.push({ key, conversation, command, actor });
          return { t: "ack", key, status: "accepted" };
        },
      },
    } as never;

    // 1. Answering a pending request on a specialist wakes THAT conversation (key first, conversation second).
    const req = vault.createPendingRequest({ conversationId: "assistant_biscuit", name: "API_TOKEN" });
    handleSecretRequest(
      ctx,
      "secrets.submit",
      { conversationId: "assistant_biscuit", requestId: req.id, name: "API_TOKEN", value: "tok-1234567890", scope: "session", notifyAgent: true },
      "k1",
      CLIENT,
    );
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0]?.key, "secret-k1");
    assert.equal(dispatched[0]?.conversation, "assistant_biscuit");
    assert.equal(dispatched[0]?.command.type, "prompt");
    assert.deepEqual(dispatched[0]?.actor, { kind: "owner", continuation: true });
    assert.ok(dispatched[0]?.command.message?.includes("API_TOKEN"));
    assert.ok(!dispatched[0]?.command.message?.includes("tok-1234567890"));
    assert.equal(broadcasts.at(-1)?.pending, undefined);

    // 2. Cancelling a pending request on a busy coding session wakes THAT session with follow_up.
    busy = true;
    const req2 = vault.createPendingRequest({ conversationId: "sess-1", name: "DEPLOY_KEY" });
    handleSecretRequest(ctx, "secrets.requests.cancel", { conversationId: "sess-1", requestId: req2.id }, "k2", CLIENT);
    assert.equal(dispatched.length, 2);
    assert.equal(dispatched[1]?.key, "secret-cancel-k2");
    assert.equal(dispatched[1]?.conversation, "sess-1");
    assert.equal(dispatched[1]?.command.type, "follow_up");
    assert.deepEqual(dispatched[1]?.actor, { kind: "owner", continuation: true });
    assert.ok(dispatched[1]?.command.message?.includes("DEPLOY_KEY"));

    // 3. Proactive manual injection (+ menu, no requestId, no pending request) authorizes silently without waking.
    busy = false;
    handleSecretRequest(ctx, "secrets.submit", { conversationId: "sess-1", name: "EXTRA_KEY", value: "extra-1234567890", scope: "hour" }, "k3", CLIENT);
    assert.equal(dispatched.length, 2);
    assert.equal(vault.resolveForExecution("sess-1", ["EXTRA_KEY"]).ok, true);
  });

  it("shows several prompts one after another and wakes the agent once, when the last one is handled", () => {
    const kc = makeMemoryKeychain();
    const attention = new AttentionStore(new MemoryAttentionBackend(), { scheduleTimer: false });
    const vault = new SecretVault({ metaPath: join(dir, "secrets-queue.json"), backend: kc, attention });
    const dispatched: { key: string; message?: string }[] = [];
    const broadcasts: ({ id: string; more?: number } | undefined)[] = [];
    attention.setCallbacks({ onChanged: (conversation) => broadcasts.push(vault.getPendingRequest(conversation)) });
    const ctx = {
      secrets: vault,
      store: { conversation: (id: string) => (id === "sess-1" ? { id, title: id, status: "ready" } : undefined) },
      host: {
        isBusy: () => false,
        broadcastDock: (conversation: string) => broadcasts.push(vault.getPendingRequest(conversation)),
        command: async (key: string, _conversation: string, command: { message?: string }) => {
          dispatched.push({ key, message: command.message });
          return { t: "ack", key, status: "accepted" };
        },
      },
    } as never;

    const a = vault.createPendingRequest({ conversationId: "sess-1", name: "KEY_A" });
    const b = vault.createPendingRequest({ conversationId: "sess-1", name: "KEY_B" });
    const c = vault.createPendingRequest({ conversationId: "sess-1", name: "KEY_C" });
    assert.deepEqual(vault.getPendingRequest("sess-1"), { ...a, more: 2 });
    // Asking again for a waiting name replaces that prompt in its place.
    const b2 = vault.createPendingRequest({ conversationId: "sess-1", name: "KEY_B", label: "B again" });
    assert.equal(vault.findPendingRequest("sess-1", b.id), undefined);
    assert.equal(vault.findPendingRequest("sess-1", undefined, "KEY_B")?.id, b2.id);

    const submit = (req: { id: string; name: string }, key: string) =>
      handleSecretRequest(
        ctx,
        "secrets.submit",
        { conversationId: "sess-1", requestId: req.id, name: req.name, value: "value-1234567890", scope: "session", notifyAgent: true },
        key,
        CLIENT,
      );
    submit(a, "q1");
    assert.deepEqual(broadcasts.at(-1), { ...b2, more: 1 });
    handleSecretRequest(ctx, "secrets.requests.cancel", { conversationId: "sess-1", requestId: b2.id }, "q2", CLIENT);
    assert.deepEqual(broadcasts.at(-1), c);
    assert.equal(dispatched.length, 0);
    submit(c, "q3");
    assert.equal(broadcasts.at(-1), undefined);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0]?.key, "secret-q3");
    const message = dispatched[0]?.message ?? "";
    assert.ok(message.includes("KEY_A") && message.includes("Providing the secret `KEY_B` was cancelled") && message.includes("KEY_C"));
    assert.ok(!message.includes("value-1234567890"));
  });

  it("preserves unrelated pending requests on manual inject, ignores stale cancels, and blocks archived conversations", () => {
    const kc = makeMemoryKeychain();
    const attention = new AttentionStore(new MemoryAttentionBackend(), { scheduleTimer: false });
    const vault = new SecretVault({ metaPath: join(dir, "secrets-guard.json"), backend: kc, attention });
    const broadcasts: { conversation: string; pending: unknown }[] = [];
    const dispatched: string[] = [];
    attention.setCallbacks({ onChanged: (conversation) => broadcasts.push({ conversation, pending: vault.getPendingRequest(conversation) }) });

    const ctx = {
      secrets: vault,
      store: {
        conversation: (id: string) =>
          id === "sess-1" ? { id, title: id, status: "ready" } : id === "arch-1" ? { id, title: id, status: "archived" } : undefined,
      },
      host: {
        isBusy: () => false,
        broadcastDock: (conversation: string) => {
          broadcasts.push({ conversation, pending: vault.getPendingRequest(conversation) });
        },
        command: async (key: string) => {
          dispatched.push(key);
          return { t: "ack", key, status: "accepted" };
        },
      },
    } as never;

    const reqA = vault.createPendingRequest({ conversationId: "sess-1", name: "WANTED_KEY" });
    // Manual inject of a different key must NOT clear or wake reqA.
    handleSecretRequest(ctx, "secrets.submit", { conversationId: "sess-1", name: "OTHER_KEY", value: "other-val-123456", scope: "session" }, "m1", CLIENT);
    assert.equal(vault.getPendingRequest("sess-1")?.id, reqA.id);
    assert.equal(dispatched.length, 0);

    // Stale cancel with wrong requestId must NOT hide reqA.
    handleSecretRequest(ctx, "secrets.requests.cancel", { conversationId: "sess-1", requestId: "sec-stale" }, "m2", CLIENT);
    assert.equal(vault.getPendingRequest("sess-1")?.id, reqA.id);
    assert.equal((broadcasts.at(-1)?.pending as { id?: string } | undefined)?.id, reqA.id);
    assert.equal(dispatched.length, 0);

    // Archived conversations cannot receive new secrets.
    assert.throws(() =>
      handleSecretRequest(ctx, "secrets.submit", { conversationId: "arch-1", name: "OTHER_KEY", value: "val-123456", scope: "session" }, "m3", CLIENT),
    );
  });

  it("deletes a saved secret and isolates temporary-only revoke", async () => {
    const kc = makeMemoryKeychain();
    const vault = new SecretVault({ metaPath: join(dir, "secrets-managed.json"), backend: kc });

    vault.savePermanent({ name: "MANAGED_KEY", value: "managed-secret-1234" });
    vault.authorizePermanentForConversation("main", "MANAGED_KEY");
    vault.saveTemporary({ conversationId: "main", name: "TEMP_ONLY", value: "temp-secret-1234", scope: "session" });
    // Only a saved secret can be allowed: nothing is imported from elsewhere any more.
    assert.throws(() => vault.authorizePermanentForConversation("main", "NOT_SAVED"), zhError(/没有已保存的密钥/));

    // Temporary-only revoke removes TEMP_ONLY without revoking permanent authorizations.
    vault.revokeConversation(undefined, undefined, { temporaryOnly: true });
    assert.equal(vault.resolveForExecution("main", ["TEMP_ONLY"]).ok, false);
    assert.equal(vault.resolveForExecution("main", ["MANAGED_KEY"]).ok, true);

    vault.deletePermanent("MANAGED_KEY");
    assert.equal(kc.has("MANAGED_KEY"), false);
    assert.equal(vault.resolveForExecution("main", ["MANAGED_KEY"]).ok, false);

    // NUL byte in resolved secret fails cleanly without leaking plaintext.
    const nulRes = await executeCommandWithSecrets({
      command: "echo hi",
      cwd: dir,
      baseEnv: process.env,
      resolved: [{ name: "BAD_SECRET", value: "top-secret-\0-leak" }],
    });
    assert.equal(nulRes.ok, false);
    assert.equal(nulRes.code, "INVALID_ARGS");
    assert.ok(!nulRes.error?.includes("top-secret"));
  });

  it("persists permanent conversation reuse grants via the sealed grant store while keeping temporary & ephemeral grants RAM-only", () => {
    const kc = makeMemoryKeychain();
    const metaPath = join(dir, "secrets-restart.json");
    let savedGrants: Record<string, readonly string[]> = {};
    const grantStore = {
      load: () => savedGrants,
      save: (grants: Record<string, readonly string[]>) => {
        savedGrants = grants;
      },
    };
    const first = new SecretVault({ metaPath, backend: kc, conversationGrants: grantStore });

    first.savePermanent({ name: "API_TOKEN", value: "perm-secret-123456" });
    first.authorizePermanentForConversation("chat-eval-1", "API_TOKEN");
    first.authorizePermanentForConversation("run-ephemeral-1", "API_TOKEN", undefined, { persist: false });
    first.saveTemporary({ conversationId: "chat-eval-1", name: "TEMP_TOKEN", value: "temp-secret-123456", scope: "session" });
    assert.deepEqual(savedGrants, { "chat-eval-1": ["API_TOKEN"] }, "ephemeral routine grants stay out of persisted store");

    // Tampering with unauthenticated secrets.json must NOT grant secrets across restarts.
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { version: number; secrets: Record<string, Record<string, unknown>> };
    meta.secrets.API_TOKEN!.conversations = ["hijacked-conv"];
    writeFileSync(metaPath, JSON.stringify(meta));

    // Simulate a server restart: new SecretVault reading the same sealed grant store & vault backend.
    const restarted = new SecretVault({ metaPath, backend: kc, conversationGrants: grantStore });
    assert.equal(restarted.resolveForExecution("chat-eval-1", ["API_TOKEN"]).ok, true);
    assert.deepEqual(restarted.listSnapshot({ conversationId: "chat-eval-1" }).authorizedForConversation, ["API_TOKEN"]);
    assert.equal(restarted.resolveForExecution("hijacked-conv", ["API_TOKEN"]).ok, false, "unauthenticated secrets.json tamper ignored");
    assert.equal(restarted.resolveForExecution("run-ephemeral-1", ["API_TOKEN"]).ok, false, "ephemeral grant does not survive restart");
    assert.equal(restarted.resolveForExecution("chat-eval-1", ["TEMP_TOKEN"]).ok, false, "temporary secrets stay RAM-only");

    // Archiving / revoking clears the persisted grant so the next restart does not resurrect it.
    restarted.revokeConversation("chat-eval-1");
    assert.deepEqual(savedGrants, {});
    const afterRevoke = new SecretVault({ metaPath, backend: kc, conversationGrants: grantStore });
    assert.equal(afterRevoke.resolveForExecution("chat-eval-1", ["API_TOKEN"]).ok, false);
    assert.deepEqual(afterRevoke.listSnapshot({ conversationId: "chat-eval-1" }).authorizedForConversation, []);
  });
});

describe("the shell a secret-scoped command runs in", { skip: process.platform === "win32" }, () => {
  const on =
    (...paths: string[]) =>
    (path: string) =>
      paths.includes(path);

  it("is the account's login shell, as a login shell, where it exists", () => {
    assert.deepEqual(secretShell("echo hi", "/bin/zsh", on("/bin/zsh", "/bin/bash")), { shell: "/bin/zsh", args: ["-lc", "echo hi"] });
    assert.deepEqual(secretShell("echo hi", "/opt/homebrew/bin/bash", on("/opt/homebrew/bin/bash", "/bin/zsh")), {
      shell: "/opt/homebrew/bin/bash",
      args: ["-lc", "echo hi"],
    });
  });

  it("falls back to zsh, then bash, then sh when the login shell is missing or does not take POSIX commands", () => {
    assert.equal(secretShell("true", "/usr/bin/zsh", on("/bin/zsh", "/bin/bash")).shell, "/bin/zsh");
    assert.equal(secretShell("true", "/usr/local/bin/fish", on("/usr/local/bin/fish", "/bin/zsh")).shell, "/bin/zsh");
    assert.deepEqual(secretShell("true", "/bin/zsh", on("/bin/bash")), { shell: "/bin/bash", args: ["-lc", "true"] });
    assert.deepEqual(secretShell("true", undefined, on()), { shell: "/bin/sh", args: ["-c", "true"] });
  });

  it("runs a command on this host with the secret in its environment", async () => {
    const res = await executeCommandWithSecrets({
      command: 'test "$PROBE_SECRET" = probe-value-1234 && echo matched',
      cwd: tmpdir(),
      baseEnv: process.env,
      resolved: [{ name: "PROBE_SECRET", value: "probe-value-1234" }],
    });
    assert.equal(res.ok, true, res.stderr);
    assert.match(res.stdout ?? "", /matched/);
  });
});
