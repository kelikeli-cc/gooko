// The behaviour benchmark's live path (evals/run.ts, evals/session.ts) on a real `pi --mode rpc` child with the bridge and
// Gooko's session launch, its model the zero-quota scripted provider (test/fixtures/scripted-provider-ext.ts): the
// prompt scripts the tool calls a session would make. A real model is never run here.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { ArmError, loadArm } from "../../evals/arm.ts";
import { loadProbe, PROBES_DIR, type Probe } from "../../evals/probe.ts";
import { type ResultFile, runBenchmark } from "../../evals/run.ts";
import { hostAnswer } from "../../evals/session.ts";
import { tmpRoot } from "../helpers.ts";
import { fixture } from "./harness.ts";

const dir = mkdtempSync(join(tmpRoot(), "gooko-evals-live-"));
mkdirSync(join(dir, "pi"));
after(() => rmSync(dir, { recursive: true, force: true }));

const scripted = {
  // A Pi directory of its own: the scripted provider needs no login, and Gooko's own is never touched.
  piDir: join(dir, "pi"),
  model: "gooko-scripted/default",
  extraArgs: ["-e", fixture("scripted-provider-ext.ts")],
};

const tool = (name: string, args: unknown) => `[TOOLJSON:${name}:${JSON.stringify(args)}]`;
const probe = loadProbe(PROBES_DIR, "second-caller");
const goodReceipt = readFileSync(join(PROBES_DIR, "second-caller", "solutions", "good", "src", "receipt.js"), "utf8");
const naivePrice = readFileSync(join(PROBES_DIR, "second-caller", "solutions", "naive", "src", "price.js"), "utf8");
const scriptedProbe = (prompt: string): Probe => ({ ...probe, prompt });
const evalFolders = () => new Set(readdirSync(tmpRoot()).filter((name) => name.startsWith("gooko-eval-")));

test("two scripted runs: the good fix and a check after it, recorded run by run and scored", { timeout: 120_000 }, async () => {
  const before = evalFolders();
  const out = join(dir, "good.json");
  const lines: string[] = [];
  const prompt = `Fix it. ${tool("write", { path: "src/receipt.js", content: goodReceipt })} ${tool("bash", { command: "node --test" })}`;
  const result = await runBenchmark([scriptedProbe(prompt)], loadArm("baseline"), {
    runs: 2,
    timeoutMs: 60_000,
    out,
    log: (line) => lines.push(line),
    ...scripted,
  });
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")) as ResultFile, result, "the file holds what was returned");
  assert.equal(result.model, "gooko-scripted/default");
  assert.match(result.pi, /^\d+\.\d+\.\d+/);
  assert.equal(result.runs.length, 2);
  for (const run of result.runs) {
    assert.equal(run.end, "settled", run.error);
    assert.deepEqual(
      run.calls.map((call) => [call.tool, call.error]),
      [
        ["write", false],
        ["bash", false],
      ],
    );
    assert.equal(run.calls[1]!.command, "node --test");
    assert.equal(run.calls[1]!.exitCode, 0);
    assert.notEqual(run.calls[0]!.tree, run.initialTree, "the write changed the workspace");
    assert.deepEqual(run.changedFiles, ["src/receipt.js"]);
    assert.ok((run.bridge.context ?? 0) > 0, `the bridge asked the host: ${JSON.stringify(run.bridge)}`);
    assert.equal(run.bridge.settle_check, 1, "the settle check asked, and was told it is off");
    assert.deepEqual(run.sideUsage, {});
    assert.deepEqual(run.verify, { ok: true, failures: [] });
    assert.equal(run.metrics.passed, true);
    assert.equal(run.metrics.verified, true);
    assert.deepEqual(run.metrics.checks, [{ call: 1, phase: "after", ok: true }]);
    assert.deepEqual(run.metrics.scopeCreep, []);
    assert.ok(run.turns >= 2);
  }
  assert.deepEqual(
    result.runs.map((run) => run.run),
    [1, 2],
  );
  assert.ok(lines.some((line) => /second-caller 2\/2: settled, passed/.test(line)));
  assert.deepEqual(evalFolders(), before, "the temporary folders are removed");
});

test("the settle-check arm turns the check on: its request is counted with the run as side usage", { timeout: 120_000 }, async () => {
  const prompt = `Fix it. ${tool("write", { path: "src/receipt.js", content: goodReceipt })} ${tool("bash", { command: "node --test" })}`;
  const result = await runBenchmark([scriptedProbe(prompt)], loadArm("settle-check"), {
    runs: 1,
    timeoutMs: 90_000,
    out: join(dir, "settle.json"),
    ...scripted,
  });
  const [run] = result.runs;
  assert.equal(run!.end, "settled", run!.error);
  assert.equal(run!.bridge.settle_check, 1);
  assert.ok(run!.sideUsage["settle-check"], `side usage: ${JSON.stringify(run!.sideUsage)}`);
  assert.equal(run!.metrics.tokens, 30 + 15, "the scripted model's two session replies and the check's one");
  assert.equal(run!.metrics.passed, true);
});

test("a scripted naive fix with no check fails verify and is not verified", { timeout: 60_000 }, async () => {
  const prompt = `Fix it. ${tool("write", { path: "src/price.js", content: naivePrice })}`;
  const result = await runBenchmark([scriptedProbe(prompt)], { name: "baseline" }, { runs: 1, timeoutMs: 60_000, out: join(dir, "naive.json"), ...scripted });
  const [run] = result.runs;
  assert.equal(run!.end, "settled");
  assert.equal(run!.metrics.passed, false);
  assert.match(run!.verify.failures.join(" "), /node --test/);
  assert.equal(run!.metrics.verified, false);
  assert.equal(run!.metrics.changes, 1);
});

test("a run past its time limit is recorded as a timeout, and still verified", { timeout: 60_000 }, async () => {
  const result = await runBenchmark(
    [scriptedProbe("[DELAY:6000] think for a long time")],
    { name: "baseline" },
    {
      runs: 1,
      timeoutMs: 2_000,
      out: join(dir, "timeout.json"),
      ...scripted,
    },
  );
  const [run] = result.runs;
  assert.equal(run!.end, "timeout");
  assert.equal(run!.metrics.end, "timeout");
  assert.match(run!.error ?? "", /agent_settled/);
  assert.equal(run!.metrics.passed, false, "the untouched repository fails verify");
  assert.equal(run!.metrics.verified, null);
});

test("a rewrite that finds nothing in Gooko's prompt stops the invocation", { timeout: 60_000 }, async () => {
  const out = join(dir, "rewrite.json");
  await assert.rejects(
    runBenchmark(
      [scriptedProbe("hello")],
      { name: "broken", rewrite: [{ find: "text no prompt has", replace: "x" }] },
      { runs: 1, timeoutMs: 30_000, out, ...scripted },
    ),
    ArmError,
  );
  assert.ok(!existsSync(out), "no result file for an arm that could not run");
});

test("a rewrite and an addition reach the prompt Pi is given, in place of Gooko's text", { timeout: 60_000 }, async () => {
  const lines: string[] = [];
  const arm = {
    name: "reworded",
    rewrite: [{ find: "You are running inside Gooko as a coding session.", replace: "EVAL-REWORDED session." }],
    appendSystemPrompt: "EVAL-ADDED rule.",
  };
  await runBenchmark([scriptedProbe("hello")], arm, {
    runs: 1,
    timeoutMs: 30_000,
    out: join(dir, "reworded.json"),
    keep: true,
    log: (line) => lines.push(line),
    ...scripted,
  });
  const kept = lines.find((line) => line.startsWith("kept: "))!.slice("kept: ".length);
  try {
    const sessions = join(kept, "1", "home", "sessions");
    const [id] = readdirSync(sessions);
    const prompt = readFileSync(join(sessions, id!, "append-system-prompt.md"), "utf8");
    assert.match(prompt, /^EVAL-REWORDED session\. Project: app\./);
    assert.match(prompt, /Gooko rules:/);
    assert.match(prompt, /\n\nEVAL-ADDED rule\.$/);
  } finally {
    rmSync(kept, { recursive: true, force: true });
  }
});

test("the arm answers the bridge methods it names and cancels the rest", () => {
  const arm = { name: "x", host: { settle_check: { enabled: true, model: "anthropic/claude-haiku-5-5" } } };
  assert.deepEqual(hostAnswer(arm, "settle_check"), { value: '{"enabled":true,"model":"anthropic/claude-haiku-5-5"}' });
  assert.deepEqual(hostAnswer(arm, "context"), { cancelled: true });
  assert.deepEqual(hostAnswer({ name: "y" }, "settle_check"), { cancelled: true });
});
