// Real Pi E2E test for tool execution and gooko-bridge integration using the zero-quota scripted provider.
// Verifies that real `pi --mode rpc` invokes a real tool (`bash`), persists toolCall + toolResult + final assistant
// message in Pi's session JSONL, and projects every entry accurately into Gooko's SQLite store.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ConversationHost } from "../../src/conversations.ts";
import { ensurePersonPiDir } from "../../src/gooko/person.ts";
import { gookoHome, prepareHome } from "../../src/home.ts";
import type { ServerMessage } from "../../src/protocol.ts";
import { Store } from "../../src/store.ts";
import { within } from "../helpers.ts";

const SCRIPTED_EXT = fileURLToPath(new URL("../fixtures/scripted-provider-ext.ts", import.meta.url));

test("real Pi E2E tool loop: executes real bash tool, projects toolCall + toolResult + final assistant reply", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "gooko-e2e-tool-"));
  const home = gookoHome({ GOOKO_HOME: root });
  prepareHome(home);
  const store = new Store(join(root, "app.sqlite"));
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);

  const host = new ConversationHost(home, store, { model: "gooko-scripted/default", stopTimeoutMs: 5_000 });
  host.setHooks({
    launch: async () => ({
      args: ["--no-approve", "-e", SCRIPTED_EXT],
      appendSystemPrompt: "Scripted E2E tool test.",
    }),
  });

  const conv = "e2e-tool-conv";
  const owner = store.accounts.owner().id;
  ensurePersonPiDir(home, owner);
  host.create(conv, "session", repo, "E2E Tool", owner);

  const liveEvents: string[] = [];
  let resolveSettled!: () => void;
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve;
  });
  const unwatch = host.watchConversation(conv, (msg: ServerMessage) => {
    if (msg.t === "live") {
      const type = String((msg.event as { type?: unknown }).type ?? "");
      liveEvents.push(type);
      if (type === "agent_settled") resolveSettled();
    }
  });

  try {
    const ack = await host.command("tool-k1", conv, {
      type: "prompt",
      message: "Run check [TOOL:bash:echo GOOKO_REAL_PI_TOOL_OK]",
    });
    assert.deepEqual(ack, { t: "ack", key: "tool-k1", status: "accepted", disposition: "started" });
    await within(settled, 25_000, "the tool turn to settle");
    await new Promise((resolve) => setTimeout(resolve, 150));

    const entries = store.entries(conv, 100);
    const roles = entries.map((row) => (row.entry as { message?: { role?: string } }).message?.role);
    assert.ok(roles.includes("user"), `missing user entry: ${roles.join(",")}`);
    assert.ok(roles.includes("toolResult"), `missing toolResult entry: ${roles.join(",")}`);
    assert.equal(roles.at(-1), "assistant");

    const serialized = JSON.stringify(entries.map((r) => r.entry));
    assert.ok(serialized.includes("GOOKO_REAL_PI_TOOL_OK"), "real bash stdout missing from projected toolResult");
    assert.ok(serialized.includes("tool-done"), "post-tool assistant summary missing");
    assert.ok(liveEvents.includes("tool_execution_start"), "tool_execution_start live event missing");
    assert.ok(liveEvents.includes("tool_execution_end"), "tool_execution_end live event missing");

    const piIds = await host.sessionEntryIds(conv);
    assert.deepEqual(
      entries.map((r) => r.entryId),
      piIds,
    );
  } finally {
    unwatch();
    await host.drainAll(5_000);
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
