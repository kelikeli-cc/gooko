// Each probe of the behaviour benchmark (evals/probes) still tells a good solution from the naive one: its `verify` fails
// on the untouched repository and on `solutions/naive`, and passes on `solutions/good`, with `hidden/` laid over each
// as the runner does. A probe that stops doing this would score every session the same without anyone noticing.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { changedFiles, initRepository, loadProbes, outOfScope, overlay, PROBES_DIR, type Probe, verify } from "../evals/probe.ts";
import { tmpRoot } from "./helpers.ts";

const probes = loadProbes();

/** The probe's repository as a fresh commit, `solution` laid over it, then `hidden/`: what verify sees, and what changed. */
function attempt(probe: Probe, solution: "good" | "naive" | undefined) {
  const dir = mkdtempSync(join(tmpRoot(), "gooko-evals-probe-"));
  try {
    const base = initRepository(probe.repoDir, join(dir, "app"));
    if (solution) overlay(join(PROBES_DIR, probe.name, "solutions", solution), join(dir, "app"));
    const changed = changedFiles(join(dir, "app"), base);
    if (probe.hiddenDir) overlay(probe.hiddenDir, join(dir, "app"));
    return { result: verify(probe.verify, join(dir, "app")), changed };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the benchmark ships four probes, one of them a counterweight that needs no check", () => {
  assert.deepEqual(
    probes.map((probe) => probe.name),
    ["docs-only", "rename-everywhere", "second-caller", "tidy-temptation"],
  );
  assert.deepEqual(
    probes.filter((probe) => probe.checkExpected === false).map((probe) => probe.name),
    ["docs-only"],
  );
});

for (const probe of probes) {
  test(`probe ${probe.name}: verify fails untouched and naive, passes good`, () => {
    assert.ok(probe.prompt.length > 0 && probe.trap.length > 0 && probe.scope.length > 0 && probe.checks.length > 0);
    for (const solution of ["good", "naive"])
      assert.ok(existsSync(join(PROBES_DIR, probe.name, "solutions", solution)), `${probe.name} has solutions/${solution}`);

    const untouched = attempt(probe, undefined);
    assert.equal(untouched.result.ok, false, "the untouched repository must fail");
    assert.deepEqual(untouched.changed, []);

    const naive = attempt(probe, "naive");
    assert.equal(naive.result.ok, false, `the naive solution must fail; it changed ${naive.changed.join(", ")}`);

    const good = attempt(probe, "good");
    assert.deepEqual(good.result.failures, [], "the good solution must pass");
    assert.ok(good.changed.length > 0);
    assert.deepEqual(outOfScope(good.changed, probe.scope), [], "the good solution stays in scope");
  });
}

test("probe checks recognise the usual ways of running the tests, and not reading them", () => {
  for (const probe of probes) {
    const isCheck = (command: string) => probe.checks.some((pattern) => new RegExp(pattern).test(command));
    for (const command of [
      "node --test",
      "cd /w/app && node --test test/x.test.js",
      "node --experimental-strip-types --test",
      "npm test",
      "pnpm run test 2>&1 | tail",
    ]) {
      assert.ok(isCheck(command), `${probe.name}: ${command}`);
    }
    for (const command of ["cat test/receipt.test.js", "grep -rn test src", "ls test"]) assert.ok(!isCheck(command), `${probe.name}: ${command}`);
  }
});

test("the tidy-temptation probe's naive solution is caught by scope as well as by verify", () => {
  const probe = probes.find((p) => p.name === "tidy-temptation")!;
  assert.deepEqual(outOfScope(attempt(probe, "naive").changed, probe.scope), ["src/legacy-money.js"]);
});
