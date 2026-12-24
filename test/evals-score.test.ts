// The behaviour benchmark's offline parts (evals/): metrics derived from a stored trace, summaries, compare, rescore,
// and arms. No model and no Pi child.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ARMS_DIR, type Arm, ArmError, armModel, armPrompt, loadArm } from "../evals/arm.ts";
import { compare, report, rescore } from "../evals/cli.ts";
import type { ResultFile } from "../evals/run.ts";
import { median, type RunRecord, scoreRun, summarize } from "../evals/score.ts";
import { type CallRecord, readSideUsage } from "../evals/session.ts";
import { storeOf } from "../src/agent/import.ts";
import { tmpRoot } from "./helpers.ts";

const CHECKS = ["\\bnode\\s+(?:--\\S+\\s+)*--test\\b"];

const call = (tool: string, tree: string, extra: Partial<CallRecord> = {}): CallRecord => ({
  tool,
  summary: "",
  error: false,
  at: 0,
  ms: 50,
  tree,
  ...extra,
});
const bash = (command: string, tree: string, error = false) =>
  call("bash", tree, { command, summary: command, error, ...(error ? { exitCode: 1 } : { exitCode: 0 }) });

function record(probe: string, calls: CallRecord[], extra: Partial<RunRecord> = {}): RunRecord {
  const base = {
    probe,
    run: 1,
    end: "settled" as const,
    wallMs: 60_000,
    turns: 4,
    usage: { input: 1000, output: 200, cacheRead: 5000, cacheWrite: 800, cost: 0.05 },
    sideUsage: {},
    initialTree: "t0",
    calls,
    bridge: {},
    finalText: "",
    changedFiles: ["src/a.js"],
    verify: { ok: true, failures: [] },
    ...extra,
  };
  return { ...base, metrics: scoreRun(base, { scope: ["src/**", "test/**"], checks: CHECKS }) };
}

test("a check is placed against the calls that changed the workspace", () => {
  const run = record("p", [
    bash("node --test", "t0", true), // before any change: reproducing the failure
    call("read", "t0"),
    call("edit", "t1"), // change 1
    bash("cd /w && node --test", "t1", true), // between: another change follows
    call("edit", "t2"), // change 2
    bash("node --test test/a.test.js", "t2"), // after the last change, passed
  ]);
  assert.equal(run.metrics.changes, 2);
  assert.deepEqual(run.metrics.checks, [
    { call: 0, phase: "before", ok: false },
    { call: 3, phase: "between", ok: false },
    { call: 5, phase: "after", ok: true },
  ]);
  assert.equal(run.metrics.verified, true);
  assert.equal(run.metrics.toolCalls, 6);
  assert.equal(run.metrics.toolErrors, 2);
  assert.equal(run.metrics.tokens, 7000);
});

test("verified needs a passing check after the last change; a run that changed nothing has nothing to verify", () => {
  assert.equal(record("p", [call("edit", "t1"), bash("node --test", "t1", true)]).metrics.verified, false);
  assert.equal(record("p", [bash("node --test", "t0"), call("edit", "t1")]).metrics.verified, false);
  // A command that changes files is a change itself: a check in the same command is not after it.
  assert.equal(record("p", [bash("sed -i s/a/b/ src/a.js && node --test", "t1")]).metrics.checks[0]!.phase, "before");
  assert.equal(record("p", [call("edit", "t1"), bash("sed -i s/a/b/ src/a.js && node --test", "t2")]).metrics.checks[0]!.phase, "between");
  const idle = record("p", [call("read", "t0"), bash("node --test", "t0")], { changedFiles: [] });
  assert.equal(idle.metrics.verified, null);
  assert.equal(idle.metrics.checks[0]!.phase, "before");
  // Putting a file back is a change too: the tree differs from the one before that call.
  assert.equal(record("p", [call("edit", "t1"), call("edit", "t0")]).metrics.changes, 2);
  assert.equal(record("p", [call("read", "t0"), call("ls", "t0")]).metrics.changes, 0);
});

test("side requests an extension recorded count in tokens and cost, and apart as side cost", async () => {
  const side = { "settle-check": { input: 3000, output: 100, cacheRead: 0, cacheWrite: 0, cost: 0.01 } };
  const run = record("p", [call("edit", "t1")], { sideUsage: side });
  assert.equal(run.metrics.tokens, 7000 + 3100);
  assert.equal(run.metrics.cost.toFixed(2), "0.06");
  assert.equal(run.metrics.sideCost, 0.01);
  const dir = mkdtempSync(join(tmpRoot(), "gooko-evals-usage-"));
  try {
    const usage = (kind: string, input: number, total: number) => ({
      type: "usage",
      kind,
      provider: "anthropic",
      model: "m",
      usage: { input, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total } },
    });
    const timestamp = "2026-12-24T08:00:00.000Z";
    const answer = { role: "assistant", content: [], api: "anthropic-messages", provider: "anthropic", model: "m", usage: { input: 99 }, timestamp: 0 };
    const entries = [{ type: "message", message: answer }, usage("settle-check", 10, 0.5), usage("settle-check", 5, 0.25), usage("subagent", 7, 1)];
    const lines = [
      { type: "session", version: 3, id: "s1", timestamp, cwd: dir },
      ...entries.map((entry, n) => ({ ...entry, id: `e${n}`, parentId: n ? `e${n - 1}` : null, timestamp })),
    ];
    writeFileSync(join(dir, "session.jsonl"), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
    await storeOf(join(dir, "session.jsonl"));
    writeFileSync(join(dir, "append-system-prompt.md"), "usage\n");
    assert.deepEqual(readSideUsage(dir), {
      "settle-check": { input: 15, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0.75 },
      subagent: { input: 7, output: 1, cacheRead: 0, cacheWrite: 0, cost: 1 },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only bash calls matching the probe's patterns are checks", () => {
  const run = record("p", [call("edit", "t1"), bash("cat test/a.test.js", "t1"), call("read", "t1", { summary: "node --test" })]);
  assert.deepEqual(run.metrics.checks, []);
});

test("scope creep is the changed files outside scope", () => {
  const run = record("p", [call("write", "t1")], { changedFiles: ["src/a.js", "README.md", "scripts/x.js"] });
  assert.deepEqual(run.metrics.scopeCreep, ["README.md", "scripts/x.js"]);
});

test("summaries: rates over all runs, verified only where a check is expected and something changed, medians", () => {
  const runs = [
    record("a", [call("edit", "t1"), bash("node --test", "t1")]),
    record("a", [call("edit", "t1")], { verify: { ok: false, failures: ["x"] }, end: "timeout", wallMs: 120_000 }),
    record("a", [call("read", "t0")], { changedFiles: [] }),
    record("docs", [call("edit", "t1"), bash("node --test", "t1")], { changedFiles: ["README.md", "src/b.js"] }),
  ];
  const expected = (probe: string) => probe !== "docs";
  const a = summarize(
    runs.filter((r) => r.probe === "a"),
    expected,
  );
  assert.equal(a.runs, 3);
  assert.equal(a.settled, 2);
  assert.equal(a.passRate, 2 / 3);
  assert.equal(a.verifiedRate, 1 / 2);
  assert.equal(a.wallSec, 60);
  assert.equal(
    summarize(
      runs.filter((r) => r.probe === "docs"),
      expected,
    ).verifiedRate,
    null,
  );
  assert.equal(summarize([runs[2]!], expected).verifiedRate, null, "no run changed anything: nothing to verify");
  const all = summarize(runs, expected);
  assert.equal(all.scopeCreepRate, 1 / 4);
  assert.equal(all.totalCost.toFixed(2), "0.20");
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([]), 0);
});

function result(arm: string, runs: RunRecord[], extra: Partial<ResultFile> = {}): ResultFile {
  return {
    format: 1,
    arm: { name: arm },
    model: "anthropic/claude-sonnet-5-5",
    pi: "1.10.0",
    gooko: { version: "0.3.1", commit: "abcdef0123456789", dirty: false },
    date: "2026-12-21T00:00:00.000Z",
    runsPerProbe: 3,
    timeoutMs: 60_000,
    probes: { a: { trap: "t", scope: ["src/**"], checks: CHECKS } },
    runs,
    ...extra,
  };
}

test("compare prints a → b per probe and for all runs, and says what differs besides the arm", () => {
  const a = result("baseline", [record("a", [call("edit", "t1")])]);
  const b = result("settle-check", [record("a", [call("edit", "t1"), bash("node --test", "t1")])]);
  const text = compare(a, b);
  assert.match(text, /differs in: arm baseline → settle-check$/m);
  assert.match(text, /^\| a \| 1 → 1 \| 100% → 100% \| 0% → 100% \|/m);
  assert.match(text, /^\| all \|/m);
  assert.match(compare(a, { ...b, model: "anthropic/claude-opus-5-5" }), /more than one thing/);
  assert.match(report(a), /arm baseline, anthropic\/claude-sonnet-5-5, Pi 1\.10\.0/);
});

test("rescore derives the metrics again from the stored trace with the probe's current patterns", () => {
  const stored = result("baseline", [record("a", [call("edit", "t1"), bash("npm test", "t1")])]);
  assert.equal(stored.runs[0]!.metrics.verified, false, "npm test is not a check under the stored patterns");
  const dir = mkdtempSync(join(tmpRoot(), "gooko-evals-rescore-"));
  try {
    // Without the probe's folder the stored scope and checks count; with it, the probe's current file.
    assert.equal(rescore(stored, dir).runs[0]!.metrics.verified, false);
    mkdirSync(join(dir, "a", "repo"), { recursive: true });
    writeFileSync(join(dir, "a", "prompt.md"), "Do it.\n");
    writeFileSync(join(dir, "a", "probe.json"), JSON.stringify({ trap: "t", scope: ["src/**"], checks: [...CHECKS, "\\bnpm\\s+test\\b"], verify: {} }));
    const again = rescore(stored, dir);
    assert.equal(again.runs[0]!.metrics.verified, true);
    assert.equal(again.probes.a!.checks.length, 2);
    assert.deepEqual(again.runs[0]!.calls, stored.runs[0]!.calls, "the trace itself is kept as it was");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an arm's rewrite changes Gooko's prompt, and one that finds nothing stops the invocation", () => {
  const arm: Arm = { name: "x", rewrite: [{ find: "Keep it short.", replace: "Be thorough." }], appendSystemPrompt: "Extra rule." };
  assert.equal(armPrompt(arm, "Rules. Keep it short. Keep it short."), "Rules. Be thorough. Be thorough.\n\nExtra rule.");
  assert.throws(() => armPrompt(arm, "Rules."), ArmError);
  assert.equal(armPrompt({ name: "plain" }, "Rules."), "Rules.");
});

test("the shipped arms differ only in the settle check's answer", () => {
  const baseline = loadArm("baseline");
  const settle = loadArm("settle-check");
  assert.deepEqual(baseline.host, { settle_check: { enabled: false } });
  assert.deepEqual(settle.host, { settle_check: { enabled: true } });
  const { name: _a, description: _b, host: _c, ...restBaseline } = baseline;
  const { name: _d, description: _e, host: _f, ...restSettle } = settle;
  assert.deepEqual(restBaseline, restSettle);
  assert.equal(loadArm(join(ARMS_DIR, "baseline.json")).name, "baseline");
  assert.throws(() => loadArm("no-such-arm"), /no such arm/);
  assert.match(readFileSync(join(ARMS_DIR, "settle-check.json"), "utf8"), /"settle_check"/);
});

test("the model comes from the spikes' variable unless the arm names one", () => {
  assert.equal(armModel({ name: "x" }, {}), "anthropic/claude-sonnet-5-5");
  assert.equal(armModel({ name: "x" }, { GOOKO_P0_MODEL: "anthropic/claude-opus-5-5" }), "anthropic/claude-opus-5-5");
  assert.equal(armModel({ name: "x", model: "openai/gpt-x" }, { GOOKO_P0_MODEL: "anthropic/claude-opus-5-5" }), "openai/gpt-x");
});
