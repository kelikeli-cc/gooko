import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { labelText, type StepNames, stepKey, stepNamesOf, stepTarget, stepText } from "../apps/desktop/src/components/stepWords.ts";
import en from "../apps/desktop/src/locales/en.json" with { type: "json" };
import zh from "../apps/desktop/src/locales/zh-CN.json" with { type: "json" };
import { describeToolStep, type StepVerb, type ToolStep, toolStepOf } from "../src/shared/tool-step.ts";

type T = Parameters<typeof stepText>[0];
const say = (words: Record<string, string>): T =>
  ((key: string, vars?: Record<string, string | number>) => (words[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? ""))) as T;
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

// The same words the iOS app says (ToolStepLabelTests.swift): one verb, a running and a done form.
const words = JSON.parse(read("./fixtures/step-words.json")) as Record<string, { running: string; done: string }>;
// Tool calls with the label the server sends for each (`step`) and the rows it makes, in both languages; the iOS app
// words the same labels in Chinese.
const rows = JSON.parse(read("./fixtures/tool-words.json")) as {
  names: StepNames;
  cases: { name: string; args: unknown; step: ToolStep; zh: [string, string]; en: [string, string] }[];
};

describe("a tool step's wording", () => {
  it("is in progress while the step runs and done once it finished", () => {
    assert.equal(stepKey("run", true), "chat.step.running.run");
    assert.equal(stepKey("run", false), "chat.step.done.run");
    assert.equal(stepText(say(zh), "run", "./build-a.sh", true), "正在运行 ./build-a.sh");
    assert.equal(stepText(say(zh), "run", "./build-a.sh"), "运行 ./build-a.sh");
    assert.equal(stepText(say(en), "run", "./build-a.sh", true), "Running ./build-a.sh");
    assert.equal(stepText(say(en), "run", "./build-a.sh"), "Ran ./build-a.sh");
  });

  it("has both forms of every verb in both languages, the Chinese ones as the iOS app has them", () => {
    for (const [verb, { running, done }] of Object.entries(words)) {
      const keys = [stepKey(verb as Exclude<StepVerb, "say">, true), stepKey(verb as Exclude<StepVerb, "say">, false)] as const;
      assert.equal(zh[keys[0]], running, verb);
      assert.equal(zh[keys[1]], done, verb);
      assert.notEqual((en as Record<string, string>)[keys[0]], (en as Record<string, string>)[keys[1]], verb);
      if (verb !== "ask") assert.equal(running, `正在${done}`, verb);
    }
    const worded = Object.keys(zh).filter((key) => key.startsWith("chat.step.done.")).length;
    assert.equal(worded, Object.keys(words).length);
  });

  for (const { name, args, step, zh: zhRows, en: enRows } of rows.cases) {
    it(`${name} ${JSON.stringify(args).slice(0, 50)}`, () => {
      // The label in the fixture is the one the server sends: the iOS app makes its rows from it.
      assert.deepEqual(step, toolStepOf(name, args));
      const label = describeToolStep(name, args);
      assert.deepEqual([labelText(say(zh), label, true, rows.names), labelText(say(zh), label, false, rows.names)], zhRows);
      assert.deepEqual([labelText(say(en), label, true, rows.names), labelText(say(en), label, false, rows.names)], enRows);
    });
  }

  it("keeps a described command's own words and its risks either way", () => {
    assert.equal(labelText(say(zh), { verb: "say", target: "Build the app" }, true), "Build the app");
    assert.equal(labelText(say(zh), { verb: "run", target: "rm -rf out", risks: ["delete"] }, true), "正在运行 rm -rf out · 删除文件");
    assert.equal(labelText(say(zh), { verb: "run", target: "rm -rf out", risks: ["delete"] }), "运行 rm -rf out · 删除文件");
    const job = describeToolStep("start_job", { description: "出图并上传", command: "node render.mjs && git push --force" });
    assert.equal(labelText(say(zh), job), "后台运行 出图并上传 · 推送代码");
  });

  it("says a name for an id the app knows, the id otherwise, and cuts a long target", () => {
    const names = stepNamesOf(
      [
        { id: "main", title: "Gooko" },
        { id: "s_1", title: "Fix login flow" },
      ],
      [{ id: "biscuit", name: "Biscuit" }],
      [{ id: "p_1", title: "Gooko app" }],
    );
    const target = (name: string, args: unknown, known: StepNames = names) => stepTarget(say(zh), describeToolStep(name, args), known);
    assert.equal(target("send_to_session", { session: "s_1" }), "「Fix login flow」");
    assert.equal(target("send_to_session", { session: "s_1" }, {}), "「s_1」");
    assert.equal(target("send_to_session", { session: "s_2" }), "「s_2」");
    assert.equal(target("send_to_assistant", { assistant: "main" }), "「Gooko」");
    assert.equal(target("send_to_assistant", { assistant: "biscuit" }), "「Biscuit」");
    assert.equal(target("get_project", { project: "p_1" }), "Gooko app");
    assert.equal(target("run_schedule", { id: "daily" }), "「daily」");
    assert.equal(target("run_schedule", { id: "daily" }, { routine: { daily: "每日巡检" } }), "「每日巡检」");
    assert.equal(stepTarget(say(en), describeToolStep("send_to_session", { session: "s_1" }), names), "“Fix login flow”");
    const long = target("create_session", { title: "x".repeat(80) });
    assert.equal(long, `「${"x".repeat(59)}…」`);
    assert.ok(target("bash", { command: `./run.sh ${"a".repeat(80)}` }).length <= 60);
  });

  it("leaves ids, timestamps and mentions out of a target", () => {
    const row = (name: string, args: unknown) => labelText(say(zh), describeToolStep(name, args));
    assert.equal(row("mcp__slack__slack_search_public", { query: "C02S1CW96MQ" }), "调用 Slack · search public");
    assert.equal(
      row("mcp__slack__slack_search_public", { query: "deploy <@U012ABCDEF> after:2026-08-01 1767183200" }),
      "调用 Slack · search public「deploy after:2026-08-01」",
    );
    assert.equal(row("mcp__example__item_info", {}), "调用 Example · item info");
    assert.equal(row("mcp__github__listPullRequests", { repo: "x" }), "调用 Github · listPullRequests");
    assert.equal(row("mcp__slack__slack", {}), "调用 Slack · slack");
  });
});

describe("every tool Gooko registers", () => {
  // A tool added to extensions/*.ts or extensions/*/index.ts needs a label of its own: it must not fall back to "Using tool <raw name>".
  const dir = new URL("../extensions/", import.meta.url);
  const files = readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isFile() && entry.name.endsWith(".ts")) return [entry.name];
    if (entry.isDirectory()) {
      const subDir = new URL(`${entry.name}/`, dir);
      return readdirSync(subDir).includes("index.ts") ? [`${entry.name}/index.ts`] : [];
    }
    return [];
  });
  const names = files.flatMap((file) => [...readFileSync(new URL(file, dir), "utf8").matchAll(/^\s+name: "([a-z_]+)",$/gm)].map((match) => match[1]!));

  it("is found in the extensions", () => {
    assert.ok(names.length >= 35, `${names.length} tools`);
    for (const name of ["ask_user", "run_schedule", "send_to_session", "create_session", "run_with_secrets", "add_worktree", "subagent"])
      assert.ok(names.includes(name), name);
  });

  for (const name of new Set(names)) {
    it(`${name} has a label`, () => assert.notEqual(describeToolStep(name, {}).verb, "tool"));
  }
});
