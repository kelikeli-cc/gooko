// The behaviour benchmark's command line (docs/testing.md, "Behaviour benchmark"). It spends model quota: never in CI.
//
//   pnpm eval list
//   pnpm eval run [probe ...] [--arm baseline] [--runs 3] [--timeout 20] [--out file.json] [--keep]
//   pnpm eval compare a.json b.json
//   pnpm eval rescore result.json
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ARMS_DIR, armModel, loadArm } from "./arm.ts";
import { loadProbe, loadProbes, PROBES_DIR, type ProbeSpec } from "./probe.ts";
import { type ResultFile, runBenchmark } from "./run.ts";
import { type RunRecord, type Summary, scoreRun, summarize, table } from "./score.ts";

/** Git-ignored: results are never committed. */
export const RESULTS_DIR = fileURLToPath(new URL("./results", import.meta.url));

const readResult = (path: string) => JSON.parse(readFileSync(path, "utf8")) as ResultFile;

const expects = (result: ResultFile) => (probe: string) => result.probes[probe]?.checkExpected !== false;

/** A row per probe (in `names` order) and one for all runs. */
function summaries(result: ResultFile, names: readonly string[]): Map<string, Summary> {
  const rows = new Map<string, Summary>();
  for (const name of names)
    rows.set(
      name,
      summarize(
        result.runs.filter((run) => run.probe === name),
        expects(result),
      ),
    );
  rows.set("all", summarize(result.runs, expects(result)));
  return rows;
}

export function report(result: ResultFile): string {
  const names = [...new Set(result.runs.map((run) => run.probe))];
  const rows = summaries(result, names);
  const all = rows.get("all")!;
  return [
    `arm ${result.arm.name}, ${result.model}, Pi ${result.pi}, Gooko ${result.gooko.version} ${result.gooko.commit.slice(0, 10)}${result.gooko.dirty ? " (uncommitted changes)" : ""}, ${result.date}`,
    "",
    table([...rows].map(([name, a]) => ({ name, a }))),
    "",
    `total cost $${all.totalCost.toFixed(2)}. With ${result.runsPerProbe} run${result.runsPerProbe === 1 ? "" : "s"} a probe, a difference smaller than the spread between runs means nothing.`,
  ].join("\n");
}

export function compare(a: ResultFile, b: ResultFile): string {
  const names = [...new Set([...a.runs, ...b.runs].map((run) => run.probe))];
  const sa = summaries(a, names);
  const sb = summaries(b, names);
  const differs = [
    a.arm.name !== b.arm.name ? `arm ${a.arm.name} → ${b.arm.name}` : undefined,
    a.model !== b.model ? `model ${a.model} → ${b.model}` : undefined,
    a.pi !== b.pi ? `Pi ${a.pi} → ${b.pi}` : undefined,
    a.gooko.commit !== b.gooko.commit
      ? `Gooko ${a.gooko.commit.slice(0, 10)} → ${b.gooko.commit.slice(0, 10)}`
      : a.gooko.dirty || b.gooko.dirty
        ? `Gooko ${a.gooko.commit.slice(0, 10)} with uncommitted changes (whether they differ is not recorded)`
        : undefined,
  ].filter(Boolean);
  return [
    `a: ${a.arm.name} (${a.date}), b: ${b.arm.name} (${b.date})`,
    `differs in: ${differs.length ? differs.join("; ") : "nothing recorded"}${differs.length > 1 ? "  ← more than one thing: read the difference with care" : ""}`,
    "",
    table(names.concat("all").map((name) => ({ name, a: sa.get(name)!, b: sb.get(name)! }))),
    "",
    `cost $${sa.get("all")!.totalCost.toFixed(2)} → $${sb.get("all")!.totalCost.toFixed(2)}. A difference smaller than the spread between runs of one arm means nothing.`,
  ].join("\n");
}

/** Metrics derived again from the stored traces, with each probe's current `scope` and `checks` where it still exists. */
export function rescore(result: ResultFile, probesDir = PROBES_DIR): ResultFile {
  const probes: Record<string, Pick<ProbeSpec, "trap" | "scope" | "checks" | "checkExpected">> = { ...result.probes };
  for (const name of Object.keys(probes)) {
    if (!existsSync(join(probesDir, name, "probe.json"))) continue;
    const { trap, scope, checks, checkExpected } = loadProbe(probesDir, name);
    probes[name] = { trap, scope, checks, ...(checkExpected === false ? { checkExpected: false } : {}) };
  }
  const runs: RunRecord[] = result.runs.map(({ metrics: _old, ...run }) => ({ ...run, metrics: scoreRun(run, probes[run.probe]!) }));
  return { ...result, probes, runs };
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      arm: { type: "string", default: "baseline" },
      runs: { type: "string", default: "3" },
      timeout: { type: "string", default: "20" },
      out: { type: "string" },
      keep: { type: "boolean", default: false },
    },
  });
  const [command, ...rest] = positionals;
  switch (command) {
    case "list": {
      for (const probe of loadProbes()) console.log(`${probe.name}${probe.checkExpected === false ? " (no check expected)" : ""}\n  ${probe.trap}`);
      console.log(
        `\narms (${ARMS_DIR}): ${readdirSync(ARMS_DIR)
          .map((file) => basename(file, ".json"))
          .join(", ")}`,
      );
      console.log(`model: ${armModel({ name: "default" })} (GOOKO_P0_MODEL; an arm's "model" wins)`);
      return;
    }
    case "run": {
      const arm = loadArm(values.arm);
      const runs = Number(values.runs);
      const minutes = Number(values.timeout);
      if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs must be a whole number of at least 1");
      if (!(minutes > 0)) throw new Error("--timeout is in minutes and must be more than 0");
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const out = values.out ?? join(RESULTS_DIR, `${stamp}-${arm.name}.json`);
      const result = await runBenchmark(loadProbes(PROBES_DIR, rest), arm, { runs, timeoutMs: minutes * 60_000, out, keep: values.keep, log: console.log });
      console.log(`\n${report(result)}\n\nwritten: ${out}`);
      return;
    }
    case "compare": {
      if (rest.length !== 2) throw new Error("compare takes two result files");
      console.log(compare(readResult(rest[0]!), readResult(rest[1]!)));
      return;
    }
    case "rescore": {
      if (rest.length !== 1) throw new Error("rescore takes one result file (it is rewritten in place)");
      const result = rescore(readResult(rest[0]!));
      writeFileSync(rest[0]!, `${JSON.stringify(result, null, 2)}\n`);
      console.log(report(result));
      return;
    }
    default:
      console.log(
        "usage: pnpm eval list | run [probe ...] [--arm name|file] [--runs 3] [--timeout minutes] [--out file] [--keep] | compare a.json b.json | rescore result.json",
      );
      process.exitCode = command ? 1 : 0;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
