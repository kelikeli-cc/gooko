// Settings for the memory switches (the owner's, host-wide) and the reply language (each person's own), through
// `save_settings` and back in the snapshot `get_settings` returns.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { authorize } from "../src/access.ts";
import { saveSettingsRequest, settingsSnapshot } from "../src/gooko/settings-requests.ts";
import { mainOf } from "../src/people.ts";
import { replyLanguageOf } from "../src/reply-language.ts";
import { loadPersonSettings, loadSettings } from "../src/settings.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

function setup() {
  const root = scratch("memory-reply-settings");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const bob = store.accounts.createMember("Bob");
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: mainOf(bob.id), kind: "main", cwd: root, title: "Gooko", userId: bob.id, ownerConversation: mainOf(bob.id) });
  const ctx = {
    home,
    store,
    host: { recycle: async () => undefined, setModel: async () => true, availableModels: async () => [] },
    assistants: () => [],
    modelsReady: () => undefined,
  } as never;
  return { root, home, store, bob, ctx };
}

const client = (userId: string, role: "owner" | "member") =>
  ({ userId, role, deviceId: "d", deviceName: "Mac", isLocal: true, platform: "mac", remoteAddress: "" }) as never;

test("the memory switches are the owner's: a member may not save them, the owner may", () => {
  const { home, store, bob } = setup();
  const member = { userId: bob.id, role: "member" as const };
  const owner = { userId: TEST_USER, role: "owner" as const };
  for (const key of ["memoryCapture", "memoryRecall", "memoryDream"]) {
    assert.throws(() => authorize(store, home.root, member, "save_settings", { [key]: { enabled: false } }), zhError(/只有管理员可以修改这项设置/));
    authorize(store, home.root, owner, "save_settings", { [key]: { enabled: false } });
  }
});

test("the owner turns each memory switch on and off; its model, thinking and other keys stay as written", async () => {
  const { root, home, ctx, bob } = setup();
  writeFileSync(
    join(root, "settings.json"),
    JSON.stringify({ memoryCapture: { model: "a/cheap", thinking: "low", note: "kept" }, memoryDream: { model: "a/dream", thinking: "minimal" } }),
  );
  assert.deepEqual(loadSettings(home).memoryCapture, { enabled: true, model: "a/cheap", thinking: "low" }, "on unless it says otherwise");

  await saveSettingsRequest(ctx, { memoryCapture: { enabled: false } }, client(TEST_USER, "owner"));
  assert.deepEqual(loadSettings(home).memoryCapture, { enabled: false, model: "a/cheap", thinking: "low" });
  const raw = JSON.parse(readFileSync(join(root, "settings.json"), "utf8")) as Record<string, Record<string, unknown>>;
  assert.equal(raw.memoryCapture!.note, "kept", "keys Settings does not know stay in the file");
  assert.deepEqual(loadSettings(home).memoryDream, { enabled: true, model: "a/dream", thinking: "minimal" }, "the others are untouched");

  await saveSettingsRequest(ctx, { memoryRecall: { enabled: false }, memoryDream: { enabled: false } }, client(TEST_USER, "owner"));
  assert.deepEqual(loadSettings(home).memoryRecall, { enabled: false });
  assert.deepEqual(loadSettings(home).memoryDream, { enabled: false, model: "a/dream", thinking: "minimal" });
  await saveSettingsRequest(ctx, { memoryCapture: { enabled: true } }, client(TEST_USER, "owner"));
  assert.deepEqual(loadSettings(home).memoryCapture, { enabled: true, model: "a/cheap", thinking: "low" });

  // Only `enabled`, and only a boolean: the background model is not chosen here.
  const refused = zhError(/只能设置 \{ enabled: true 或 false \}/);
  await assert.rejects(() => saveSettingsRequest(ctx, { memoryRecall: { enabled: "no" } }, client(TEST_USER, "owner")), refused);
  await assert.rejects(() => saveSettingsRequest(ctx, { memoryRecall: {} }, client(TEST_USER, "owner")), refused);
  await assert.rejects(() => saveSettingsRequest(ctx, { memoryCapture: { enabled: true, model: "b/other" } }, client(TEST_USER, "owner")), refused);
  await assert.rejects(() => saveSettingsRequest(ctx, { memoryDream: true }, client(TEST_USER, "owner")), /memoryDream must be a object/);
  assert.deepEqual(loadSettings(home).memoryCapture, { enabled: true, model: "a/cheap", thinking: "low" }, "a refused save changes nothing");
  assert.deepEqual(loadSettings(home).memoryRecall, { enabled: false });

  // Should a member's save get past access.ts, the request itself still refuses it.
  await assert.rejects(() => saveSettingsRequest(ctx, { memoryRecall: { enabled: true } }, client(bob.id, "member")), zhError(/只有管理员/));
  assert.equal(loadSettings(home).memoryRecall.enabled, false);
});

test("the settings snapshot carries the memory switches for everyone, and each person's own reply language", async () => {
  const { home, store, ctx, bob } = setup();
  await saveSettingsRequest(ctx, { memoryDream: { enabled: false } }, client(TEST_USER, "owner"));
  for (const id of [TEST_USER, bob.id]) {
    const snap = settingsSnapshot(home, store, id, { devices: [] });
    assert.deepEqual(snap.settings.memoryDream, { enabled: false });
    assert.deepEqual(snap.settings.memoryCapture, { enabled: true });
    assert.deepEqual(snap.settings.memoryRecall, { enabled: true });
    assert.equal("replyLanguage" in snap, false, "automatic: nothing stored, nothing sent");
  }
  await saveSettingsRequest(ctx, { replyLanguage: "Simplified Chinese" }, client(bob.id, "member"));
  assert.equal(settingsSnapshot(home, store, bob.id, { devices: [] }).replyLanguage, "Simplified Chinese");
  assert.equal("replyLanguage" in settingsSnapshot(home, store, TEST_USER, { devices: [] }), false);
  // Said, so an app shows these controls to this server and not to one from before them.
  assert.deepEqual(settingsSnapshot(home, store, TEST_USER, { devices: [] }).saves, ["memory", "replyLanguage"]);
});

test("a person saves only their own reply language; empty or null goes back to the one they write in", async () => {
  const { home, store, ctx, bob } = setup();
  // A member may save it (with their other personal settings), not only the owner.
  authorize(store, home.root, { userId: bob.id, role: "member" }, "save_settings", { replyLanguage: "German", userContext: "x" });

  await saveSettingsRequest(ctx, { replyLanguage: "  Simplified   Chinese " }, client(bob.id, "member"));
  assert.equal(loadPersonSettings(home, bob.id).replyLanguage, "Simplified Chinese", "one line, as the assistant's tool saves it");
  assert.equal(replyLanguageOf(home, store, bob.id), "Simplified Chinese");
  assert.equal(loadPersonSettings(home, TEST_USER).replyLanguage, undefined, "nobody else's changes");

  await saveSettingsRequest(ctx, { replyLanguage: "Japanese" }, client(TEST_USER, "owner"));
  assert.equal(loadPersonSettings(home, TEST_USER).replyLanguage, "Japanese", "the owner's is their own too");
  assert.equal(JSON.stringify(loadSettings(home)).includes("Japanese"), false, "not in the instance's settings");
  assert.equal(loadPersonSettings(home, bob.id).replyLanguage, "Simplified Chinese");

  await saveSettingsRequest(ctx, { replyLanguage: "" }, client(bob.id, "member"));
  assert.equal(loadPersonSettings(home, bob.id).replyLanguage, undefined);
  await saveSettingsRequest(ctx, { replyLanguage: null }, client(TEST_USER, "owner"));
  assert.equal(loadPersonSettings(home, TEST_USER).replyLanguage, undefined);

  await assert.rejects(() => saveSettingsRequest(ctx, { replyLanguage: 3 }, client(bob.id, "member")), /replyLanguage must be a string/);
  // Left out: left as it is.
  await saveSettingsRequest(ctx, { replyLanguage: "French" }, client(bob.id, "member"));
  await saveSettingsRequest(ctx, { routinesPaused: false }, client(bob.id, "member"));
  assert.equal(loadPersonSettings(home, bob.id).replyLanguage, "French");
});
