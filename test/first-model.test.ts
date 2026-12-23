import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { FirstModel } from "../src/gooko/first-model.ts";
import { greetingLanguage, noteClientLanguage, noteOwnMessage } from "../src/reply-language.ts";
import { saveSettings } from "../src/settings.ts";
import { skipStep } from "../src/setup/status.ts";
import { scratch, TEST_USER, testHome, testStore } from "./helpers.ts";

const MODELS = [
  { provider: "anthropic", id: "claude-sonnet-5-5" },
  { provider: "deepseek", id: "deepseek-flash" },
  { provider: "groq", id: "llama" },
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
  const during: { fetched?: () => void | Promise<void>; available?: () => void; use?: () => void } = {};
  const first: FirstModel = new FirstModel({
    home,
    store,
    signedIn: async () => signedIn,
    modelsFetched: async () => during.fetched?.(),
    available: async () => {
      await during.available?.();
      return MODELS;
    },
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
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
  const changed = async () => {
    const before = pokes;
    first.changed();
    await settled();
    return pokes - before;
  };
  return { home, store, signedIn, used, tested, changed, settled, during, first };
}

test("signed in later, in Settings, to another provider than the default's: its model becomes the default, is tested once and the greeting may go", async () => {
  const s = setup("first-model-later");
  await s.changed();
  assert.deepEqual([s.used, s.tested], [[], []], "nothing to do before a sign-in");
  s.signedIn.push("deepseek");
  assert.ok((await s.changed()) >= 2, "the greeting is asked for again once the test passed");
  assert.deepEqual([s.used, s.tested], [["deepseek/deepseek-flash"], ["deepseek/deepseek-flash"]]);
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
    assert.deepEqual(s.used, when === "available" ? [] : ["deepseek/deepseek-flash"]);
    assert.deepEqual(s.tested, ["deepseek/mine"], when);
  }
});

test("the owner's model for tasks is taken before a recommendation when only the assistants' is out of reach", async () => {
  const s = setup("first-model-own");
  saveSettings(s.home, { model: "deepseek/mine" });
  s.signedIn.push("deepseek");
  await s.changed();
  assert.deepEqual([s.used, s.tested], [["deepseek/mine"], ["deepseek/mine"]]);
});

test("with setup open, a model of a known provider is picked too; of another the person is asked, and what they say is tested", async () => {
  const known = setup("first-model-setup", { skipped: false });
  known.signedIn.push("deepseek");
  await known.changed();
  assert.deepEqual(known.tested, ["deepseek/deepseek-flash"]);

  const other = setup("first-model-ask", { skipped: false });
  other.signedIn.push("groq");
  await other.changed();
  assert.deepEqual([other.used, other.tested, await other.first.view()], [[], [], { state: "idle" }]);
  other.first.choose("groq/llama");
  assert.deepEqual(await other.first.view(), { state: "trying", model: "groq/llama" });
  await other.settled();
  assert.deepEqual([other.used, other.tested], [["groq/llama"], ["groq/llama"]]);
  // Left for later there is nobody to ask.
  const left = setup("first-model-left");
  left.signedIn.push("groq");
  await left.changed();
  assert.deepEqual(left.tested, ["groq/llama"]);
});

test("a sign-in is told twice, saved and then with its models: one test, of the models it brought", async () => {
  const s = setup("first-model-twice", { skipped: false });
  s.signedIn.push("deepseek");
  const { promise, resolve } = Promise.withResolvers<void>();
  s.during.fetched = () => promise;
  s.first.changed();
  assert.deepEqual(await s.first.view(), { state: "trying" });
  assert.deepEqual(s.used, []);
  s.first.changed();
  resolve();
  await s.settled();
  assert.deepEqual(s.tested, ["deepseek/deepseek-flash"]);
  assert.deepEqual(await s.first.view(), { state: "idle" });
});

test("a model the person asks for is not lost when a sign-in changes at that moment", async () => {
  const s = setup("first-model-asked", { skipped: false });
  s.signedIn.push("groq");
  s.during.fetched = () => {
    delete s.during.fetched;
    queueMicrotask(() => queueMicrotask(() => s.first.changed()));
  };
  s.first.choose("groq/llama");
  await s.settled();
  assert.equal(s.used[0], "groq/llama");
  assert.equal(s.tested.at(-1), "groq/llama");
});

for (const [when, wait] of [
  ["its models are being fetched", "fetched"],
  ["the models are being listed", "available"],
] as const)
  test(`a model the person asks for while ${when} is the one tested, and is not brought up again`, async () => {
    const s = setup(`first-model-while-${wait}`, { skipped: false, passes: false });
    s.signedIn.push("groq");
    s.during[wait] = () => {
      delete s.during[wait];
      s.first.choose("groq/llama");
    };
    await s.changed();
    assert.deepEqual([s.used, s.tested], [["groq/llama"], ["groq/llama"]]);
    // It failed. What is chosen in Settings then is not undone by it.
    s.signedIn.push("deepseek");
    saveSettings(s.home, { model: "deepseek/deepseek-flash", assistantModel: "deepseek/deepseek-flash" });
    await s.changed();
    assert.deepEqual([s.used, s.tested.at(-1)], [["groq/llama"], "deepseek/deepseek-flash"]);
  });

test("a model chosen in Settings after the one asked for in setup is the one that counts", async () => {
  const s = setup("first-model-settings-later", { skipped: false });
  s.signedIn.push("groq", "deepseek");
  s.during.fetched = () => {
    delete s.during.fetched;
    saveSettings(s.home, { model: "deepseek/deepseek-flash", assistantModel: "deepseek/deepseek-flash" });
  };
  s.first.choose("groq/llama");
  await s.settled();
  assert.deepEqual([s.used, s.tested], [[], ["deepseek/deepseek-flash"]]);
});

test("an account whose provider lists no model says so, and is tried again when asked", async () => {
  const s = setup("first-model-none", { skipped: false });
  s.signedIn.push("empty");
  await s.changed();
  assert.equal((await s.first.view("zh-CN")).state, "failed");
  s.signedIn.splice(0, 1, "deepseek");
  s.first.choose();
  await s.settled();
  assert.deepEqual([s.tested, await s.first.view()], [["deepseek/deepseek-flash"], { state: "idle" }]);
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
