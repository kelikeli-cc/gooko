// Conversation ids are path-safe (src/shared/conversation-ids.ts), and colon ids are refused before touching disk.
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { materializeAttachmentForPi } from "../src/files/blobs.ts";
import { prepareHome } from "../src/home.ts";
import { withScratch } from "../src/scratch.ts";
import { assistantConversationId, isConversationId, isLongTermId, isMainId, mainOf, parseAssistantConversationId } from "../src/shared/conversation-ids.ts";
import { scratch, TEST_USER, testHome, testStore } from "./helpers.ts";

test("conversation ids are path-safe, and say what they are", () => {
  for (const id of [mainOf("u5e6f7a8b"), assistantConversationId("u5e6f7a8b", "a9b8c7d6e"), "acme-app-fix-login-797216", "run-capture-004aaada"]) {
    assert.ok(isConversationId(id), id);
    assert.ok(!id.includes(":"), id);
  }
  assert.equal(mainOf("u5e6f7a8b"), "main_u5e6f7a8b");
  assert.equal(assistantConversationId("u5e6f7a8b", "a9b8c7d6e"), "assistant_u5e6f7a8b_a9b8c7d6e");
  assert.deepEqual(parseAssistantConversationId("assistant_u-test_pip"), { userId: "u-test", slug: "pip" });
  assert.equal(parseAssistantConversationId("assistant_pip"), undefined);
  assert.equal(parseAssistantConversationId("main_u5e6f7a8b"), undefined);
  // A session of a project called "main" is not anyone's Gooko: sessions never have `_`.
  assert.ok(!isMainId("main-fix-login-797216"));
  assert.ok(!isLongTermId("assistant-notes-1a2b3c"));
  assert.ok(isLongTermId("assistant_u1_pip") && isLongTermId("main_u1"));
  for (const bad of ["main:u5e6f7a8b", "assistant:u1:pip", "Main_u1", "a/b", "../x", "", "-x", "a.b"]) assert.ok(!isConversationId(bad), bad);
});

test("a colon id is refused where it would name a folder or a TMPDIR", (t) => {
  const root = scratch("ids-refused");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  t.after(() => store.close());
  const row = { kind: "main" as const, cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: mainOf(TEST_USER) };
  assert.throws(() => store.upsertConversation({ ...row, id: `main:${TEST_USER}` }), /Not a conversation id/);
  store.upsertConversation({ ...row, id: mainOf(TEST_USER) });
  assert.equal(materializeAttachmentForPi(home, "main:u1", "a".repeat(64), "a.png"), undefined);
  assert.throws(() => withScratch(home, "main:u1", { agent: {}, appendSystemPrompt: "" }), /would put ":" in TMPDIR/);
  assert.ok(!existsSync(join(home.sessionsDir, "main:u1")), "nothing made before refusing");
  const launch = withScratch(home, mainOf(TEST_USER), { agent: {}, appendSystemPrompt: "" });
  assert.equal(launch.env.TMPDIR, join(home.sessionsDir, mainOf(TEST_USER), "tmp"));
  assert.throws(
    () => withScratch({ ...home, root: "/tmp/a:b", sessionsDir: "/tmp/a:b/sessions" }, mainOf(TEST_USER), { agent: {}, appendSystemPrompt: "" }),
    /GOOKO_HOME/,
  );
  assert.throws(
    () => prepareHome({ ...home, root: join(root, "a:b"), piDir: join(root, "a:b", "pi"), sessionsDir: join(root, "a:b", "sessions") }),
    /GOOKO_HOME/,
  );
});
