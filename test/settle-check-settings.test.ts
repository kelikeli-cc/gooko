// The settle check's setting (`settleCheck` in settings.json): off unless written as on, the owner's to switch, in the
// settings snapshot, and what a session's bridge is answered for `settle_check`, read at each call.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { authorize } from "../src/access.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { saveSettingsRequest, settingsSnapshot } from "../src/gooko/settings-requests.ts";
import { loadSettings } from "../src/settings.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

function setup() {
  const root = scratch("settle-check-settings");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const bob = store.accounts.createMember("Bob");
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: "s1", kind: "session", cwd: root, title: "Fix", userId: TEST_USER, ownerConversation: TEST_MAIN });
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

const write = (root: string, value: unknown) => writeFileSync(join(root, "settings.json"), JSON.stringify(value));

test("settleCheck is off unless enabled is written as true; its model and thinking are kept when valid", () => {
  const { root, home } = setup();
  assert.deepEqual(loadSettings(home).settleCheck, { enabled: false });
  for (const enabled of [undefined, false, "true", 1, null]) {
    write(root, { settleCheck: { enabled } });
    assert.equal(loadSettings(home).settleCheck.enabled, false, String(enabled));
  }
  write(root, { settleCheck: true });
  assert.deepEqual(loadSettings(home).settleCheck, { enabled: false });
  write(root, { settleCheck: { enabled: true, model: "acme/small", thinking: "medium" } });
  assert.deepEqual(loadSettings(home).settleCheck, { enabled: true, model: "acme/small", thinking: "medium" });
  write(root, { settleCheck: { enabled: true, model: "no-provider", thinking: "extreme" } });
  assert.deepEqual(loadSettings(home).settleCheck, { enabled: true });
  // The memory switches stay on unless written as off.
  assert.equal(loadSettings(home).memoryDream.enabled, true);
});

test("the owner switches the settle check; its model and thinking stay; a member may not", async () => {
  const { root, home, store, ctx, bob } = setup();
  write(root, { settleCheck: { model: "acme/small", thinking: "low", note: "kept" } });
  await saveSettingsRequest(ctx, { settleCheck: { enabled: true } }, client(TEST_USER, "owner"));
  assert.deepEqual(loadSettings(home).settleCheck, { enabled: true, model: "acme/small", thinking: "low" });
  const raw = JSON.parse(readFileSync(join(root, "settings.json"), "utf8")) as Record<string, Record<string, unknown>>;
  assert.equal(raw.settleCheck!.note, "kept");
  await saveSettingsRequest(ctx, { settleCheck: { enabled: false } }, client(TEST_USER, "owner"));
  assert.equal(loadSettings(home).settleCheck.enabled, false);

  await assert.rejects(
    () => saveSettingsRequest(ctx, { settleCheck: { enabled: true, model: "b/other" } }, client(TEST_USER, "owner")),
    zhError(/只能设置 \{ enabled: true 或 false \}/),
  );
  assert.throws(
    () => authorize(store, home.root, { userId: bob.id, role: "member" }, "settings.update", { settleCheck: { enabled: true } }),
    zhError(/只有管理员可以修改这项设置/),
  );
  await assert.rejects(() => saveSettingsRequest(ctx, { settleCheck: { enabled: true } }, client(bob.id, "member")), zhError(/只有管理员/));
  assert.equal(loadSettings(home).settleCheck.enabled, false);

  // Everyone sees it in Settings.
  for (const id of [TEST_USER, bob.id])
    assert.deepEqual(settingsSnapshot(home, store, id, { devices: [] }).settings.settleCheck, { enabled: false, model: "acme/small", thinking: "low" });
});

test("a session's bridge is answered settle_check from the settings at each call; other conversations are refused", async () => {
  const { root, home, store } = setup();
  const ask = (id: string) => handleGookoDialog({ home, store } as never, store.conversation(id)!, "settle_check", {});
  assert.deepEqual(await ask("s1"), { enabled: false });
  write(root, { settleCheck: { enabled: true, thinking: "minimal" } });
  assert.deepEqual(await ask("s1"), { enabled: true, thinking: "minimal" });
  await assert.rejects(() => ask(TEST_MAIN), /only for/);
});
