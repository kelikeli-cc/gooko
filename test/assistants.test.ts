import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  assistantConversationId,
  assistantDir,
  assistantSlugFromId,
  commitsSettled,
  deleteAssistant,
  listAssistants,
  memoryIndex,
  readAssistant,
  saveAssistant,
} from "../src/assistant.ts";

import { saveIdentity } from "../src/gooko/identity.ts";
import { isAutomationAllowed, shouldAutoGreetConversation } from "../src/gooko.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import { mcpLaunchArgs, saveMcpServer } from "../src/mcp.ts";
import { validateScheduleInput } from "../src/routines/scheduler.ts";
import { TEST_MAIN, TEST_USER, testStore, zhError } from "./helpers.ts";

const tempDirs: string[] = [];
function makeHome() {
  const dir = mkdtempSync(join(tmpdir(), "gooko-asst-test-"));
  tempDirs.push(dir);
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  return home;
}

afterEach(async () => {
  await commitsSettled();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("specialist assistants", () => {
  it("nobody starts with an assistant besides their Gooko; a new one gets an id Gooko makes up, which a rename never touches", async () => {
    const home = makeHome();
    assert.deepEqual(listAssistants(home), []);

    const first = saveAssistant(home, {
      userId: TEST_USER,
      name: "Research",
      description: "Deep research and summaries",
      model: "anthropic/claude-sonnet-4-5",
    });
    const id = first.assistant.id;
    assert.equal(first.created, true);
    assert.match(id, /^a[0-9a-f]{8}$/, "says nothing about the name");
    assert.equal(first.assistant.conversationId, assistantConversationId(TEST_USER, id));
    assert.equal(assistantSlugFromId(first.assistant.conversationId), id);
    assert.equal(first.assistant.model, "anthropic/claude-sonnet-4-5");
    assert.equal(first.assistant.avatar, undefined, "a look is only ever the one that was chosen");
    for (const file of ["assistant.json", "SOUL.md", "AGENTS.md", ".git"]) assert.ok(existsSync(join(first.dir, file)), file);
    assert.equal(memoryIndex(first.dir), "(no memories yet)");
    assert.match(readFileSync(join(first.dir, "AGENTS.md"), "utf8"), /^# Research\n/);

    // A rename keeps the id and the folder, and reaches the lines the template wrote the name into.
    const renamed = saveAssistant(home, { userId: TEST_USER, id, name: "Scout" });
    assert.equal(renamed.created, false);
    assert.equal(renamed.assistant.id, id);
    assert.equal(renamed.dir, first.dir);
    assert.equal(renamed.assistant.createdAt, first.assistant.createdAt);
    assert.match(renamed.assistant.soul, /^# Scout\n\nDeep research and summaries/);
    assert.match(readFileSync(join(first.dir, "AGENTS.md"), "utf8"), /^# Scout\n/);
    // Also when the app sends the impression back as it was, and a person's own words stay as written.
    const again = saveAssistant(home, { userId: TEST_USER, id, name: "Research Pro", soul: "# Scout\n\nAsk Scout to be thorough." });
    assert.equal(again.assistant.soul, "# Research Pro\n\nAsk Scout to be thorough.\n");

    // Names are how assistants are called, so each has its own (Gooko's too), whatever the case.
    assert.throws(() => saveAssistant(home, { userId: TEST_USER, name: "research pro" }), zhError(/已经有一位助手叫/));
    assert.throws(() => saveAssistant(home, { userId: TEST_USER, name: "Gooko" }), zhError(/已经有一位助手叫/));
    const writer = saveAssistant(home, { userId: TEST_USER, name: "Writer" });
    assert.throws(() => saveAssistant(home, { userId: TEST_USER, id: writer.assistant.id, name: "Research Pro" }), zhError(/已经有一位助手叫/));
    assert.throws(() => saveIdentity(home, TEST_USER, { name: "Writer" }), zhError(/已经有一位助手叫/));
    assert.notEqual(writer.assistant.id, id);
    assert.equal(listAssistants(home).length, 2);
    // Another person may use the same names.
    assert.equal(saveAssistant(home, { userId: "u-bob", name: "Writer" }).created, true);

    await commitsSettled();
    assert.equal(deleteAssistant(home, TEST_USER, id), true);
    assert.equal(readAssistant(home, TEST_USER, id), undefined);
    assert.equal(existsSync(assistantDir(home, TEST_USER, id)), false);
    assert.equal(deleteAssistant(home, TEST_USER, id), false);
  });

  it("an id names an existing assistant only: nobody chooses one for a new assistant", () => {
    const home = makeHome();
    for (const unknown of ["research", "biscuit", "main", "a1b2c3d4", "../evil", "Bad_Name"]) {
      assert.throws(() => saveAssistant(home, { userId: TEST_USER, id: unknown, name: "Test" }), zhError(/找不到这个助手/));
      assert.equal(readAssistant(home, TEST_USER, unknown), undefined);
      assert.equal(deleteAssistant(home, TEST_USER, unknown), false);
    }
    assert.deepEqual(listAssistants(home), []);
  });

  it("gives specialist assistants the same MCP launch args as main", () => {
    const home = makeHome();
    assert.deepEqual(mcpLaunchArgs(home, "assistant", {}), []);

    saveMcpServer(home, { name: "linear", transport: "http", url: "https://mcp.linear.app/mcp", enabled: true });
    saveMcpServer(home, { name: "slack-bot", transport: "http", url: "https://mcp.slack.com/mcp", enabled: true });
    saveMcpServer(home, { name: "disabled-srv", transport: "http", url: "https://mcp.example.com/mcp", enabled: false });

    const defaultScopes = {};
    assert.deepEqual(mcpLaunchArgs(home, "assistant", defaultScopes), mcpLaunchArgs(home, "main", defaultScopes));
    assert.deepEqual(mcpLaunchArgs(home, "assistant", defaultScopes), []);

    const scoped = { linear: { main: false, session: true, run: false } };
    assert.deepEqual(mcpLaunchArgs(home, "assistant", scoped), ["--exclude-tools", "mcp__linear__*"]);
    assert.deepEqual(mcpLaunchArgs(home, "assistant", scoped), mcpLaunchArgs(home, "main", scoped));
    assert.deepEqual(mcpLaunchArgs(home, "run", scoped), ["--no-mcp"]);
  });

  it("gives specialist assistants the same browser/computer automation access as main", () => {
    const enabledPolicy = { enabled: true, scopes: { main: true, session: false, run: false } };
    const mainOffPolicy = { enabled: true, scopes: { main: false, session: true, run: false } };
    const disabledPolicy = { enabled: false, scopes: { main: true, session: true, run: true } };

    assert.equal(isAutomationAllowed(enabledPolicy, "assistant"), true);
    assert.equal(isAutomationAllowed(enabledPolicy, "assistant"), isAutomationAllowed(enabledPolicy, "main"));
    assert.equal(isAutomationAllowed(mainOffPolicy, "assistant"), false);
    assert.equal(isAutomationAllowed(disabledPolicy, "assistant"), false);
  });

  it("persists ownerConversation, supports setOwnerConversation, and binds schedules to assistants", () => {
    const home = makeHome();
    const store = testStore(join(home.root, "server", "gooko.db"));
    store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: TEST_MAIN, kind: "main", cwd: home.root, title: "Gooko" });
    store.upsertConversation({
      userId: TEST_USER,
      id: "sess-1",
      kind: "session",
      cwd: home.root,
      title: "Fix bug",
      origin: "gooko",
      ownerConversation: assistantConversationId(TEST_USER, "biscuit"),
    });
    assert.equal(store.conversation("sess-1")?.ownerConversation, assistantConversationId(TEST_USER, "biscuit"));

    // Bidirectional delegation can record a specialist as the waiting owner of main.
    store.setOwnerConversation(TEST_MAIN, assistantConversationId(TEST_USER, "biscuit"));
    assert.equal(store.conversation(TEST_MAIN)?.ownerConversation, assistantConversationId(TEST_USER, "biscuit"));

    store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "sess-2", kind: "session", cwd: home.root, title: "Personal task" });
    assert.equal(store.conversation("sess-2")?.ownerConversation, TEST_MAIN);

    const input = validateScheduleInput({
      userId: TEST_USER,
      id: "daily-brief",
      name: "Daily Brief",
      kind: "cron",
      cronExpr: "0 9 * * *",
      assistant: "biscuit",
      prompt: "Summarize updates",
    });
    assert.equal(input.assistant, "biscuit");

    const saved = store.upsertSchedule(input);
    assert.equal(saved.assistant, "biscuit");
    assert.equal(store.getSchedule("daily-brief")?.assistant, "biscuit");

    store.clearScheduleAssistant(TEST_USER, "biscuit");
    assert.equal(store.getSchedule("daily-brief")?.assistant, undefined);
  });

  it("persists, clears, and validates assistant avatars and gates management tools to main", async () => {
    const home = makeHome();
    const starlight = { kind: "preset", id: "starlight" } as const;
    const pink = saveAssistant(home, { userId: TEST_USER, name: "Pip", description: "Site builder", avatar: starlight });
    const pip = pink.assistant.id;
    assert.deepEqual(pink.assistant.avatar, starlight);
    assert.deepEqual(readAssistant(home, TEST_USER, pip)?.avatar, starlight);

    // Partial update without avatar preserves existing preset.
    const preserved = saveAssistant(home, { userId: TEST_USER, id: pip, name: "Pip", description: "Updated" });
    assert.deepEqual(preserved.assistant.avatar, starlight);

    // Null (or the initials) goes back to the monogram, which is not stored.
    const cleared = saveAssistant(home, { userId: TEST_USER, id: pip, name: "Pip", avatar: null });
    assert.equal(cleared.assistant.avatar, undefined);
    saveAssistant(home, { userId: TEST_USER, id: pip, name: "Pip", avatar: { kind: "monogram" } });
    assert.equal(readAssistant(home, TEST_USER, pip)?.avatar, undefined);

    // A preset Gooko no longer ships, still in assistant.json, reads as the initials (and does not break the assistant);
    // a client cannot choose it anew.
    const retired = { kind: "preset", id: "retired" } as const;
    const configPath = join(assistantDir(home, TEST_USER, pip), "assistant.json");
    writeFileSync(configPath, JSON.stringify({ ...JSON.parse(readFileSync(configPath, "utf8")), avatar: retired }));
    assert.equal(readAssistant(home, TEST_USER, pip)?.name, "Pip");
    assert.equal(readAssistant(home, TEST_USER, pip)?.avatar, undefined);
    assert.equal(listAssistants(home).find((a) => a.id === pip)?.avatar, undefined);
    assert.throws(() => saveAssistant(home, { userId: TEST_USER, id: pip, name: "Pip", avatar: retired as never }), zhError(/头像设置无效/));
    // Saving it without an avatar writes the default back: nothing of the old preset is kept.
    saveAssistant(home, { userId: TEST_USER, id: pip, name: "Pip", description: "Again" });
    assert.equal(JSON.parse(readFileSync(configPath, "utf8")).avatar, undefined);

    // Gooko's picture is Gooko's own, and unknown presets are rejected.
    assert.throws(() => saveAssistant(home, { userId: TEST_USER, id: pip, name: "Pip", avatar: { kind: "preset", id: "gooko" } }), zhError(/只有默认助手/));
    assert.throws(
      () => saveAssistant(home, { userId: TEST_USER, id: pip, name: "Pip", avatar: { kind: "preset", id: "unknown" } as never }),
      zhError(/头像设置无效/),
    );

    assert.equal(shouldAutoGreetConversation({ kind: "assistant", status: "ready", hasMessages: false, busy: false, alreadyGreeted: false }), true);
    assert.equal(shouldAutoGreetConversation({ kind: "main", status: "ready", hasMessages: false, busy: false, alreadyGreeted: false }), true);
    assert.equal(shouldAutoGreetConversation({ kind: "assistant", status: "ready", hasMessages: true, busy: false, alreadyGreeted: false }), false);
    assert.equal(shouldAutoGreetConversation({ kind: "assistant", status: "ready", hasMessages: false, busy: true, alreadyGreeted: false }), false);
    assert.equal(shouldAutoGreetConversation({ kind: "assistant", status: "ready", hasMessages: false, busy: false, alreadyGreeted: true }), false);
    assert.equal(shouldAutoGreetConversation({ kind: "session", status: "ready", hasMessages: false, busy: false, alreadyGreeted: false }), false);
  });
});
