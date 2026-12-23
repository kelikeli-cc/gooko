// What a session's work can go on with (src/sessions/next-steps.ts): which steps, which one is put forward, and the
// message each sends as the person's own.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrInfo } from "../src/protocol.ts";
import { nextSteps, type StepFacts } from "../src/sessions/next-steps.ts";

const URL = "https://github.com/acme/app/pull/7";
const open = (extra: Partial<PrInfo> = {}): PrInfo => ({ number: 7, url: URL, state: "OPEN", draft: false, ...extra });
const checks = (failed: number, names: readonly string[] = []) => ({
  total: 3,
  passed: 3 - failed,
  failed,
  pending: 0,
  items: [{ name: "lint", status: "pass" as const }, ...names.map((name) => ({ name, status: "fail" as const, url: `https://ci.example.com/${name}` }))],
});
const facts = (extra: Partial<StepFacts> = {}): StepFacts => ({
  cwd: "/w/app",
  primaryCwd: "/w/app",
  base: "main",
  worktree: true,
  git: { dirty: 0, ahead: 0 },
  merged: false,
  done: false,
  ...extra,
});
const kinds = (extra: Partial<StepFacts>) => {
  const { steps, next } = nextSteps(facts(extra), "en");
  return [steps.map((step) => step.kind), next];
};

test("an open pull request: what holds it up first, then merging; comments alone are offered but do not go before merging", () => {
  assert.deepEqual(kinds({ pr: open() }), [["merge"], "merge"]);
  assert.deepEqual(kinds({ pr: open({ commentCount: 2 }) }), [["merge", "address_reviews"], "merge"]);
  assert.deepEqual(kinds({ pr: open({ reviewDecision: "CHANGES_REQUESTED" }) }), [["address_reviews", "merge"], "address_reviews"]);
  assert.deepEqual(kinds({ pr: open({ checks: checks(1), reviewDecision: "CHANGES_REQUESTED" }) }), [["fix_ci", "address_reviews", "merge"], "fix_ci"]);
  // One with conflicts cannot be merged, nor is a draft.
  assert.deepEqual(kinds({ pr: open({ mergeable: "CONFLICTING", checks: checks(1) }) }), [["resolve_conflicts", "fix_ci"], "resolve_conflicts"]);
  assert.deepEqual(kinds({ pr: open({ draft: true }) }), [[], undefined]);
  assert.deepEqual(kinds({ pr: open({ draft: true, commentCount: 1 }) }), [["address_reviews"], undefined]);
  // Uncommitted work beside an open one opens no second one.
  assert.deepEqual(kinds({ pr: open({ draft: true }), git: { dirty: 3 } }), [[], undefined]);
});

test("a merged pull request finishes the task, once; a closed one offers nothing", () => {
  assert.deepEqual(kinds({ pr: open({ state: "MERGED" }), merged: true }), [["finish"], "finish"]);
  assert.deepEqual(kinds({ merged: true, git: { dirty: 1 } }), [["finish"], "finish"]);
  assert.deepEqual(kinds({ merged: true, done: true }), [[], undefined]);
  assert.deepEqual(kinds({ pr: open({ state: "CLOSED" }), ready: {} }), [[], undefined]);
});

test("without a pull request: open one for work on its own branch, else finish what was proposed as finished", () => {
  assert.deepEqual(kinds({ git: { ahead: 1 } }), [["open_pr"], "open_pr"]);
  assert.deepEqual(kinds({ git: { dirty: 1 }, ready: { line: "Shipped" } }), [["open_pr"], "open_pr"]);
  // In the project's own folder the changes may be anyone's.
  assert.deepEqual(kinds({ git: { dirty: 1 }, worktree: false }), [[], undefined]);
  assert.deepEqual(kinds({}), [[], undefined]);
  assert.deepEqual(nextSteps(facts({ git: undefined, ready: { line: "Report sent" } }), "en"), {
    steps: [{ kind: "finish", note: "Report sent" }],
    next: "finish",
  });
  assert.deepEqual(kinds({ ready: {}, done: true }), [[], undefined]);
});

test("a step's message names the pull request, the failing checks, the base and another folder, in the person's language", () => {
  const prompt = (extra: Partial<StepFacts>, language: "en" | "zh-CN") => nextSteps(facts(extra), language).steps[0]?.prompt ?? "";
  const other = "/w/lib";
  for (const language of ["en", "zh-CN"] as const) {
    const fixCi = prompt({ pr: open({ checks: checks(2, ["unit", "e2e"]) }), cwd: other }, language);
    for (const part of ["#7", URL, "- unit (https://ci.example.com/unit)", "- e2e (https://ci.example.com/e2e)", other]) assert.ok(fixCi.includes(part), part);
    assert.ok(!fixCi.includes("lint"), "only the failing ones");
    // GitHub counts a failure whose name it did not list: where to look instead.
    assert.ok(prompt({ pr: open({ checks: checks(1) }) }, language).includes(`gh pr checks ${URL}`));
    assert.ok(prompt({ pr: open({ mergeable: "CONFLICTING" }), base: "develop" }, language).includes("develop"));
    assert.ok(prompt({ pr: open({ mergeable: "CONFLICTING", baseRef: "release" }), base: undefined }, language).includes("release"));
    const openPr = prompt({ git: { ahead: 1 } }, language);
    assert.ok(openPr.includes("main") && !openPr.includes("/w/app"), "its own folder goes without saying");
  }
  assert.match(prompt({ git: { ahead: 1 } }, "en"), /^[\x20-\x7e]+$/);
  assert.match(prompt({ git: { ahead: 1 } }, "zh-CN"), /[\u4e00-\u9fff]/);
});
