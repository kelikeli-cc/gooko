import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { classifyToolCategory, groupStepRuns, visibleSteps } from "../apps/desktop/src/toolSummary.ts";
import { classifyRunningToolActivity, describeToolStep, summarizeToolCall, toolStepOf } from "../src/shared/tool-step.ts";

describe("classifyToolCategory", () => {
  it("maps built-in and MCP tool names to semantic categories", () => {
    assert.equal(classifyToolCategory("bash"), "terminal");
    assert.equal(classifyToolCategory("run_command"), "terminal");
    assert.equal(classifyToolCategory("read"), "read");
    assert.equal(classifyToolCategory("ls"), "read");
    assert.equal(classifyToolCategory("edit"), "edit");
    assert.equal(classifyToolCategory("write"), "edit");
    assert.equal(classifyToolCategory("grep"), "search");
    assert.equal(classifyToolCategory("find"), "search");
    assert.equal(classifyToolCategory("web_fetch"), "web");
    assert.equal(classifyToolCategory("browser_open"), "web");
    assert.equal(classifyToolCategory("create_note"), "generic");
  });
});

describe("classifyRunningToolActivity", () => {
  it("maps bash commands by intent and strips common shell wrappers", () => {
    assert.equal(classifyRunningToolActivity("bash", { command: "git status --short" }), "git");
    assert.equal(classifyRunningToolActivity("bash", { command: "cd ~/Code/gooko && git diff main" }), "git");
    assert.equal(classifyRunningToolActivity("bash", { command: "zsh -lc 'gh pr view 42'" }), "github");
    assert.equal(classifyRunningToolActivity("bash", { command: "CI=1 pnpm verify" }), "test");
    assert.equal(classifyRunningToolActivity("bash", { command: "xcodebuild test -scheme Gooko" }), "test");
    assert.equal(classifyRunningToolActivity("bash", { command: "pnpm build" }), "build");
    assert.equal(classifyRunningToolActivity("bash", { command: "rg TurnProcess apps/desktop/src" }), "search");
    assert.equal(classifyRunningToolActivity("bash", { command: "cat package.json | head -n 20" }), "read");
    assert.equal(classifyRunningToolActivity("bash", { command: "ls -la apps/ios" }), "browse");
    assert.equal(classifyRunningToolActivity("bash", { command: "curl -s https://example.com" }), "network");
    assert.equal(classifyRunningToolActivity("bash", { command: "python3 scripts/check.py" }), "script");
    assert.equal(classifyRunningToolActivity("bash", {}), "command");
    assert.equal(classifyRunningToolActivity("bash", { command: "echo hello" }), "command");
  });

  it("maps built-in, Gooko, and MCP tools to friendly activities", () => {
    assert.equal(classifyRunningToolActivity("read", { path: "src/main.ts" }), "read");
    assert.equal(classifyRunningToolActivity("ls", { path: "src" }), "browse");
    assert.equal(classifyRunningToolActivity("edit", { path: "src/main.ts" }), "edit");
    assert.equal(classifyRunningToolActivity("grep", { pattern: "foo" }), "search");
    assert.equal(classifyRunningToolActivity("subagent", { label: "Check auth" }), "research");
    assert.equal(classifyRunningToolActivity("browser_call", {}), "browser");
    assert.equal(classifyRunningToolActivity("computer_call", {}), "computer");
    assert.equal(classifyRunningToolActivity("create_session", {}), "session");
    assert.equal(classifyRunningToolActivity("save_schedule", {}), "schedule");
    assert.equal(classifyRunningToolActivity("save_skill", {}), "skill");
    assert.equal(classifyRunningToolActivity("save_project", {}), "config");
    assert.equal(classifyRunningToolActivity("notify_owner", {}), "notify");
    assert.equal(classifyRunningToolActivity("ask_user", {}), "ask");
    assert.equal(classifyRunningToolActivity("jira_get_issue", { issueKey: "ENG-42" }), "generic");
  });
});

describe("summarizeToolCall", () => {
  it("extracts concise single-line summaries for commands, files, searches, and MCP args", () => {
    assert.equal(summarizeToolCall("bash", { command: "git status --short\ngit diff --stat" }), "git status --short");
    assert.equal(summarizeToolCall("bash", '{"command":"  pnpm   verify  "}'), "pnpm verify");
    assert.equal(summarizeToolCall("read", { path: "/Users/me/Code/gooko/src/gooko.ts", offset: 10, limit: 20 }), "src/gooko.ts:10-29");
    assert.equal(
      summarizeToolCall("grep", { pattern: "TurnProcess", path: "apps/desktop/src/components/TurnProcess.tsx" }),
      "TurnProcess · components/TurnProcess.tsx",
    );
    assert.equal(summarizeToolCall("web_fetch", { url: "https://example.com/docs" }), "https://example.com/docs");
    assert.equal(summarizeToolCall("jira_get_issue", { issueKey: "ENG-42" }), "ENG-42");
    assert.equal(summarizeToolCall("noop", {}), undefined);
  });
});

describe("describeToolStep", () => {
  // The one implementation: the server words each call and sends the label with it (protocol `step`).
  const cases = JSON.parse(readFileSync(new URL("./fixtures/tool-steps.json", import.meta.url), "utf8")) as {
    name: string;
    args: unknown;
    verb: string;
    target?: string;
    ref?: string;
    quote?: boolean;
    subject?: string;
    group?: string;
    minor?: boolean;
    risks?: string[];
  }[];
  for (const { name, args, ...expected } of cases) {
    it(`${name} ${JSON.stringify(args).slice(0, 60)}`, () => {
      assert.deepEqual({ ...describeToolStep(name, args) }, expected);
    });
  }

  it("goes on the wire as it is described, with what to say while the call runs", () => {
    for (const { name, args, ...expected } of cases) {
      const { activity, ...label } = toolStepOf(name, args);
      assert.deepEqual(label, expected, `${name} ${JSON.stringify(args).slice(0, 60)}`);
      assert.equal(activity, classifyRunningToolActivity(name, args));
    }
  });

  it("sends no empty field and no text longer than a row can show", () => {
    assert.deepEqual(toolStepOf("wrap_up", {}), { verb: "tool", subject: "wrap_up", activity: "generic" });
    const long = toolStepOf("bash", { description: "x".repeat(5000), command: "pnpm test" });
    assert.equal(long.verb, "say");
    assert.ok(long.target && long.target.length <= 240, `target is ${long.target?.length} long`);
    assert.equal(long.activity, "test");
    const noArgs = toolStepOf("read", undefined);
    assert.deepEqual(noArgs, { verb: "read", group: "read", activity: "read" });
  });

  it("never cuts a label in the middle of an emoji: half of one is not JSON an iOS app can read", () => {
    // Wherever the cut falls, the label is sent whole characters only. Each call is cut somewhere else (a
    // description at 96, a pattern at 64, a target at 240, a command's source at 8000), so the emoji is moved across all of them.
    const calls = (pad: number): [string, unknown][] => [
      ["bash", { description: `${"x".repeat(pad)}😀😀😀 push the branch`, command: "git push" }],
      ["bash", { command: `echo ${"y".repeat(pad)}😀😀😀` }],
      ["bash", { command: `${"y".repeat(7900 + (pad % 120))}😀😀😀 && rm -rf build` }],
      ["read", { path: `/Users/me/app/${"z".repeat(pad)}😀😀😀.txt` }],
      ["grep", { pattern: `${"p".repeat(pad)}😀😀😀`, path: "src" }],
      ["codemode", { code: `tools.${"t".repeat(pad)}(); // 😀😀😀` }],
      ["save_skill", { name: `${"s".repeat(pad)}😀😀😀` }],
      ["some_tool", { title: `${"t".repeat(pad)}😀😀😀` }],
    ];
    for (let pad = 0; pad <= 260; pad += 1) {
      for (const [name, args] of calls(pad)) {
        const step = toolStepOf(name, args);
        assert.ok(
          (step.target ?? "").isWellFormed() && (step.subject ?? "").isWellFormed(),
          `${name} with ${pad} characters before the emoji: ${JSON.stringify(step)}`,
        );
      }
    }
    // The case that broke: the description's cut at 96 fell between the two halves.
    const said = toolStepOf("bash", { description: `${"x".repeat(94)}😀 push the branch`, command: "git push" });
    assert.equal(said.target, `${"x".repeat(94)}…`);
    assert.deepEqual(said.risks, ["push"]);
  });
});

describe("groupStepRuns", () => {
  it("merges adjacent steps of one group and keeps the rest apart", () => {
    const runs = groupStepRuns(["read", "read", undefined, "read", "search", "search", undefined, undefined] as const, (g) => g);
    assert.deepEqual(
      runs.map((r) => [r.group, r.items.length]),
      [
        ["read", 2],
        [undefined, 1],
        ["read", 1],
        ["search", 2],
        [undefined, 1],
        [undefined, 1],
      ],
    );
  });
});

describe("visibleSteps", () => {
  it("drops minor steps unless nothing follows them", () => {
    assert.deepEqual(
      visibleSteps(["find", "run", "find"], (step) => step === "find"),
      ["run", "find"],
    );
  });
});
