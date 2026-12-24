import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { handleGookoRequest } from "../src/gooko/requests.ts";
import { saveSettings } from "../src/settings.ts";
import { scratch, TEST_USER, testHome } from "./helpers.ts";

test("list_models names the default model, and the model and thinking an assistant without its own uses", async () => {
  const home = testHome(scratch("list-models"));
  mkdirSync(home.piDir, { recursive: true });
  writeFileSync(join(home.piDir, "auth.json"), JSON.stringify({ acme: {} }));
  const models = [
    { provider: "acme", id: "fast", name: "Fast" },
    { provider: "acme", id: "deep", name: "Deep" },
  ];
  const ctx = { home, isDraining: () => false, host: { availableModels: async () => models } } as never;
  const list = () => handleGookoRequest(ctx, "list_models", {}, "k", { userId: TEST_USER } as never) as Promise<Record<string, unknown>>;

  saveSettings(home, { model: "acme/fast" });
  assert.deepEqual([(await list()).default, (await list()).assistantDefault], ["acme/fast", "acme/fast"]);
  saveSettings(home, { assistantModel: "acme/deep" });
  assert.deepEqual([(await list()).default, (await list()).assistantDefault], ["acme/fast", "acme/deep"]);
  saveSettings(home, { thinkingLevel: "high" });
  assert.equal((await list()).assistantThinking, "high");
  saveSettings(home, { assistantThinkingLevel: "low" });
  assert.equal((await list()).assistantThinking, "low");
});
