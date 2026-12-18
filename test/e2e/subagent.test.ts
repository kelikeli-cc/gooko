// Real Pi E2E for the `subagent` tool: a real `pi --mode rpc` with the zero-quota scripted provider runs a coding
// session, whose Gooko bridge registers the subagent as in production. Its child turns go through Pi's own
// `modelRegistry.streamSimple` and its own tools: the contract test/subagent.test.ts fakes (`makeFakePi`), checked
// against the Pi that is installed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ConversationHost } from "../../src/conversations.ts";
import { ensurePersonPiDir } from "../../src/gooko/person.ts";
import { gookoHome, prepareHome } from "../../src/home.ts";
import type { ServerMessage } from "../../src/protocol.ts";
import { Store } from "../../src/store.ts";
import { tmpRoot, within } from "../helpers.ts";

const SCRIPTED_EXT = fileURLToPath(new URL("../fixtures/scripted-provider-ext.ts", import.meta.url));

interface ToolResultEntry {
  readonly role: "toolResult";
  readonly toolName: string;
  readonly isError?: boolean;
  readonly content: readonly { readonly type: string; readonly text?: string }[];
  readonly details?: {
    readonly ok: boolean;
    readonly model?: string;
    readonly toolCalls: readonly { readonly name: string; readonly status: "ok" | "error"; readonly error?: string }[];
  };
}

const subagentCall = (label: string, task: string, type?: "general" | "explore") => `[TOOLJSON:subagent:${JSON.stringify({ label, task, type })}]`;

test("real Pi E2E subagent: reads real files in its own context, runs in parallel, general runs bash, explore cannot write", { timeout: 90_000 }, async () => {
  const root = mkdtempSync(join(tmpRoot(), "gooko-e2e-subagent-"));
  const home = gookoHome({ GOOKO_HOME: root });
  prepareHome(home);
  const store = new Store(join(root, "app.sqlite"));
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "alpha.txt"), "ALPHA_FILE_MARKER\n");
  writeFileSync(join(repo, "beta.txt"), "BETA_FILE_MARKER\n");

  const host = new ConversationHost(home, store, { model: "gooko-scripted/default", stopTimeoutMs: 5_000 });
  host.setHooks({
    launch: async () => ({ args: ["--no-approve", "-e", SCRIPTED_EXT], appendSystemPrompt: "Scripted E2E subagent test." }),
  });
  const conv = "e2e-subagent-conv";
  const owner = store.accounts.owner().id;
  ensurePersonPiDir(home, owner);
  host.create(conv, "session", repo, "E2E Subagent", owner);

  let settledTurns = 0;
  let onSettled: (() => void) | undefined;
  const unwatch = host.watchConversation(conv, (msg: ServerMessage) => {
    if (msg.t === "live" && (msg.event as { type?: unknown }).type === "agent_settled") {
      settledTurns += 1;
      onSettled?.();
    }
  });
  const turn = async (key: string, message: string) => {
    const before = settledTurns;
    const settled = new Promise<void>((resolve) => {
      onSettled = () => {
        if (settledTurns > before) resolve();
      };
    });
    const ack = await host.command(key, conv, { type: "prompt", message });
    assert.deepEqual(ack, { t: "ack", key, status: "accepted", disposition: "started" });
    await within(settled, 30_000, key);
    await new Promise((resolve) => setTimeout(resolve, 150));
  };
  const subagentResults = (): ToolResultEntry[] =>
    store
      .entries(conv, 200)
      .map((row) => (row.entry as { message?: ToolResultEntry }).message)
      .filter((m): m is ToolResultEntry => m?.role === "toolResult" && m.toolName === "subagent");
  const textOf = (entry: ToolResultEntry) => entry.content.flatMap((part) => (part.text ? [part.text] : [])).join("\n");

  try {
    // 1. One subagent reads a real file with its own `read` tool and hands the evidence back to the parent turn.
    await turn("sub-1", `Research ${subagentCall("alpha", "READ_FILE:alpha.txt")}`);
    const [first] = subagentResults();
    assert.ok(first, "subagent toolResult missing");
    assert.equal(first.isError, false);
    assert.equal(first.details?.ok, true);
    assert.equal(first.details?.model, "gooko-scripted/default");
    assert.deepEqual(
      first.details?.toolCalls.map((call) => [call.name, call.status]),
      [["read", "ok"]],
    );
    assert.match(textOf(first), /seen: .*ALPHA_FILE_MARKER/);
    const lastReply = JSON.stringify(store.entries(conv, 200).at(-1)?.entry);
    assert.match(lastReply, /ALPHA_FILE_MARKER/, "the parent's final reply quotes what its subagent found");

    // 2. Two subagents in one assistant message both run and each returns only its own file.
    await turn("sub-2", `Compare ${subagentCall("alpha", "READ_FILE:alpha.txt")} ${subagentCall("beta", "READ_FILE:beta.txt")}`);
    const pair = subagentResults().slice(1);
    assert.equal(pair.length, 2);
    const pairText = pair.map(textOf);
    assert.ok(pair.every((entry) => entry.details?.ok === true));
    assert.equal(pairText.filter((text) => /ALPHA_FILE_MARKER/.test(text) && !/BETA_FILE_MARKER/.test(text)).length, 1);
    assert.equal(pairText.filter((text) => /BETA_FILE_MARKER/.test(text) && !/ALPHA_FILE_MARKER/.test(text)).length, 1);

    // 3. A general subagent (the default) runs its own bash in the conversation's directory.
    const made = join(repo, "MADE_BY_SUBAGENT");
    await turn("sub-3", `Try ${subagentCall("bash", `TRY_BASH:touch ${made}`)}`);
    const ran = subagentResults().at(-1);
    assert.ok(ran);
    assert.deepEqual(
      ran.details?.toolCalls.map((call) => [call.name, call.status]),
      [["bash", "ok"]],
    );
    assert.equal(existsSync(made), true, "a general subagent's bash did not run");

    // 4. An explore subagent has no write tool: the call is refused inside its pool and nothing is written.
    const marker = join(repo, "SHOULD_NOT_EXIST");
    await turn("sub-4", `Try ${subagentCall("write", `TRY_WRITE:${marker}`, "explore")}`);
    const refused = subagentResults().at(-1);
    assert.ok(refused);
    assert.deepEqual(
      refused.details?.toolCalls.map((call) => [call.name, call.status]),
      [["write", "error"]],
    );
    assert.equal(existsSync(marker), false, "an explore subagent wrote a file");

    // Gooko's projection still matches Pi's own session file after nested child runs.
    assert.deepEqual(
      store.entries(conv, 200).map((row) => row.entryId),
      await host.sessionEntryIds(conv),
    );
  } finally {
    unwatch();
    await host.drainAll(5_000);
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
