import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ConversationHost } from "../src/conversations.ts";
import { FirstModel } from "../src/gooko/first-model.ts";
import { saveDefaultModel } from "../src/gooko/settings-requests.ts";
import { mainOf } from "../src/people.ts";
import { greetingLanguage, noteClientLanguage, noteOwnMessage } from "../src/reply-language.ts";
import { saveSettings } from "../src/settings.ts";
import { skipStep } from "../src/setup/status.ts";
import { scratch, TEST_USER, testHome, testStore } from "./helpers.ts";

const MODELS = [
  { provider: "anthropic", id: "claude-sonnet-5-5" },
  { provider: "deepseek", id: "deepseek-chat" },
];

function setup(name: string, { skipped = true, passes = true } = {}) {
  const home = testHome(scratch(name));
  const store = testStore(join(home.root, "app.sqlite"));
  saveSettings(home, { model: "anthropic/claude-sonnet-5-5", assistantModel: "anthropic/claude-sonnet-5-5" });
  if (skipped) skipStep(store, "model");
  const signedIn: string[] = [];
  const used: string[] = [];
  const tested: string[] = [];
  let pokes = 0;
  /** What happens while the server waits. */
  const during: { available?: () => void; use?: () => void } = {};
  const first: FirstModel = new FirstModel({
    home,
    store,
    signedIn: async () => signedIn,
    available: async () => {
      await during.available?.();
      return MODELS;
    },
    retryMs: 1,
    use: async (model) => {
      used.push(model);
      saveSettings(home, { model, assistantModel: model });
      await during.use?.();
    },
    poke: () => {
      pokes += 1;
    },
    stopped: () => false,
    test: async (_home, model) => {
      tested.push(model);
      const result = { at: Date.now(), model, ok: passes };
      mkdirSync(join(home.root, "server"), { recursive: true });
      writeFileSync(join(home.root, "server", "model-test.json"), JSON.stringify(result));
      return result;
    },
  });
  const changed = async () => {
    const before = pokes;
    first.changed();
    await new Promise((resolve) => setTimeout(resolve, 20));
    return pokes - before;
  };
  return { home, store, signedIn, used, tested, changed, during, first };
}

test("signed in later, in Settings, to another provider than the default's: its model becomes the default, is tested once and the greeting may go", async () => {
  const s = setup("first-model-later");
  await s.changed();
  assert.deepEqual([s.used, s.tested], [[], []], "nothing to do before a sign-in");
  s.signedIn.push("deepseek");
  assert.ok((await s.changed()) >= 2, "the greeting is asked for again once the test passed");
  assert.deepEqual([s.used, s.tested], [["deepseek/deepseek-chat"], ["deepseek/deepseek-chat"]]);
  await s.changed();
  assert.equal(s.tested.length, 1);
});

test("a default the sign-in reaches is kept, and a failed test is tried again only when something changes", async () => {
  const s = setup("first-model-kept", { passes: false });
  s.signedIn.push("anthropic");
  await s.changed();
  assert.deepEqual([s.used, s.tested], [[], ["anthropic/claude-sonnet-5-5"]]);
  await s.changed();
  assert.equal(s.tested.length, 2);
});

test("a model the owner picks while the server looks for one stays, and is the one tested", async () => {
  for (const when of ["available", "use"] as const) {
    const s = setup(`first-model-picked-${when}`);
    s.signedIn.push("deepseek");
    s.during[when] = () => {
      delete s.during[when];
      saveSettings(s.home, { model: "deepseek/mine", assistantModel: "deepseek/mine" });
      s.first.changed();
    };
    await s.changed();
    assert.deepEqual(s.used, when === "available" ? [] : ["deepseek/deepseek-chat"]);
    assert.deepEqual(s.tested, ["deepseek/mine"], when);
  }
});

test("a model list cut off by the restart a sign-in causes is asked for again", async () => {
  const s = setup("first-model-cut-off");
  s.signedIn.push("deepseek");
  s.during.available = () => {
    delete s.during.available;
    throw new Error("Pi exited (code 0, signal null). ");
  };
  await s.changed();
  assert.deepEqual(s.tested, ["deepseek/deepseek-chat"]);
});

test("the owner's model for tasks is taken before a recommendation when only the assistants' is out of reach", async () => {
  const s = setup("first-model-own");
  saveSettings(s.home, { model: "deepseek/mine" });
  s.signedIn.push("deepseek");
  await s.changed();
  assert.deepEqual([s.used, s.tested], [["deepseek/mine"], ["deepseek/mine"]]);
});

test("while first-run setup asks for the model itself, the server picks none", async () => {
  const s = setup("first-model-setup", { skipped: false });
  s.signedIn.push("deepseek");
  await s.changed();
  assert.deepEqual([s.used, s.tested], [[], []]);
});

test("a new default reaches the conversation also when its Pi restarts for the sign-in at that very moment", async () => {
  const home = testHome(scratch("first-model-restart"));
  const store = testStore(join(home.root, "app.sqlite"));
  const id = mainOf(TEST_USER);
  store.upsertConversation({
    id,
    kind: "main",
    cwd: home.root,
    title: "Gooko",
    userId: TEST_USER,
    ownerConversation: id,
    model: "anthropic/claude-sonnet-5-5",
  });
  saveSettings(home, { model: "anthropic/claude-sonnet-5-5", assistantModel: "anthropic/claude-sonnet-5-5" });
  let told = 0;
  const listChanged = () => {
    told += 1;
  };
  const setModel = () => Promise.reject(new Error("Pi exited (code 0, signal null). "));
  await saveDefaultModel({ home, store, host: { setModel, listChanged } as unknown as ConversationHost, assistants: () => [] }, "deepseek/deepseek-chat");
  assert.equal(store.conversation(id)?.model, "deepseek/deepseek-chat");
  assert.equal(told, 1);
  // One Pi refused stays out.
  const refuses = () => Promise.reject(new Error("set_model: Model not found"));
  await saveDefaultModel({ home, store, host: { setModel: refuses, listChanged } as unknown as ConversationHost, assistants: () => [] }, "deepseek/gone");
  assert.equal(store.conversation(id)?.model, "deepseek/deepseek-chat");
});

test("a first greeting speaks the app's language, and the person's own once they wrote", () => {
  const home = testHome(scratch("greeting-language"));
  const store = testStore(join(home.root, "app.sqlite"));
  assert.equal(greetingLanguage(home, store, TEST_USER), undefined);
  noteClientLanguage(store, TEST_USER, "zh-CN");
  assert.equal(greetingLanguage(home, store, TEST_USER), "Simplified Chinese");
  noteOwnMessage(store, TEST_USER, "main", "Please have a look at the build and tell me what is wrong with it.");
  assert.equal(greetingLanguage(home, store, TEST_USER), "English");
});
