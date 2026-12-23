// The benchmark's runner: each probe N times under one arm, every run in a fresh copy of the probe's repository, one
// result file per invocation. docs/testing.md, "Behaviour benchmark".
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PI_RPC_ENTRY } from "../src/pi/rpc.ts";
import { type Arm, ArmError, armModel } from "./arm.ts";
import { changedFiles, initRepository, overlay, type Probe, type ProbeSpec, verify } from "./probe.ts";
import { type RunRecord, scoreRun } from "./score.ts";
import { runSession, type SessionTrace } from "./session.ts";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

export interface ResultFile {
  readonly format: 1;
  readonly arm: Arm;
  readonly model: string;
  readonly pi: string;
  readonly gooko: { readonly version: string; readonly commit: string; readonly dirty: boolean };
  readonly date: string;
  readonly runsPerProbe: number;
  readonly timeoutMs: number;
  /** Each probe as it was scored: `rescore` uses the probe's current file when it still exists. */
  readonly probes: Record<string, Pick<ProbeSpec, "trap" | "scope" | "checks" | "checkExpected">>;
  readonly runs: RunRecord[];
}

export interface RunOptions {
  readonly runs: number;
  readonly timeoutMs: number;
  /** Written after every run, so an invocation that dies keeps the runs before it. */
  readonly out: string;
  /** Leave the temporary folders (homes, worktrees, Pi session files) for reading afterwards. */
  readonly keep?: boolean;
  readonly piDir?: string;
  readonly extraArgs?: readonly string[];
  readonly model?: string;
  readonly log?: (line: string) => void;
}

const git = (...args: string[]) => {
  try {
    return execFileSync("git", ["-C", REPO_ROOT, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
};

/** The pinned Pi's version: the nearest package.json above its RPC entry that is Pi's own. */
function piVersion(): string {
  for (let dir = dirname(PI_RPC_ENTRY); dir !== dirname(dir); dir = dirname(dir)) {
    const path = join(dir, "package.json");
    if (!existsSync(path)) continue;
    const pkg = JSON.parse(readFileSync(path, "utf8")) as { name?: string; version: string };
    if (pkg.name === "@earendil-works/pi-coding-agent") return pkg.version;
  }
  return "unknown";
}

function versions(): Pick<ResultFile, "pi" | "gooko"> {
  const gooko = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as { version: string };
  return { pi: piVersion(), gooko: { version: gooko.version, commit: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain") !== "" } };
}

/** A run the runner could not start or finish: recorded with what is known, never dropped. */
const failedTrace = (error: unknown): SessionTrace => ({
  end: "error",
  error: (error instanceof Error ? error.message : String(error)).slice(0, 1000),
  wallMs: 0,
  turns: 0,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
  sideUsage: {},
  initialTree: "",
  calls: [],
  bridge: {},
  finalText: "",
});

/** One run of one probe in `root`: the session, then what it changed, then `hidden/` and `verify`. */
export async function runProbe(probe: Probe, run: number, arm: Arm, root: string, options: Omit<RunOptions, "runs" | "out">): Promise<RunRecord> {
  const repo = join(root, "checkout", "app");
  mkdirSync(dirname(repo), { recursive: true });
  const base = initRepository(probe.repoDir, repo);
  let trace: SessionTrace;
  let workspace: string | undefined;
  try {
    ({ trace, workspace } = await runSession({
      root,
      repo,
      prompt: probe.prompt,
      arm,
      timeoutMs: options.timeoutMs,
      ...(options.piDir ? { piDir: options.piDir } : {}),
      ...(options.extraArgs ? { extraArgs: options.extraArgs } : {}),
      ...(options.model ? { model: options.model } : {}),
    }));
  } catch (error) {
    if (error instanceof ArmError) throw error;
    trace = failedTrace(error);
  }
  // Without a worktree the session never started: its checkout is what is left, unchanged.
  const dir = workspace ?? repo;
  const changed = changedFiles(dir, base);
  if (probe.hiddenDir) overlay(probe.hiddenDir, dir);
  const record = { ...trace, probe: probe.name, run, changedFiles: changed, verify: verify(probe.verify, dir) };
  return { ...record, metrics: scoreRun(record, probe) };
}

export async function runBenchmark(probes: readonly Probe[], arm: Arm, options: RunOptions): Promise<ResultFile> {
  const log = options.log ?? (() => undefined);
  const result: ResultFile = {
    format: 1,
    arm,
    model: options.model ?? armModel(arm),
    ...versions(),
    date: new Date().toISOString(),
    runsPerProbe: options.runs,
    timeoutMs: options.timeoutMs,
    probes: Object.fromEntries(
      probes.map((p) => [p.name, { trap: p.trap, scope: p.scope, checks: p.checks, ...(p.checkExpected === false ? { checkExpected: false } : {}) }]),
    ),
    runs: [],
  };
  mkdirSync(dirname(options.out), { recursive: true });
  const root = mkdtempSync(join(tmpdir().includes(":") ? "/tmp" : tmpdir(), "gooko-eval-"));
  let k = 0;
  try {
    for (const probe of probes) {
      for (let run = 1; run <= options.runs; run += 1) {
        // A neutral folder name: the probe's name says what the trap is.
        const runRoot = join(root, String(++k));
        log(`${probe.name} ${run}/${options.runs} …`);
        const record = await runProbe(probe, run, arm, runRoot, options);
        result.runs.push(record);
        writeFileSync(options.out, `${JSON.stringify(result, null, 2)}\n`);
        const m = record.metrics;
        log(
          `${probe.name} ${run}/${options.runs}: ${m.end}, ${m.passed ? "passed" : `failed (${record.verify.failures.join("; ")})`}, verified ${m.verified ?? "–"}, ${m.toolCalls} calls, $${m.cost.toFixed(3)}${record.error ? `, ${record.error.slice(0, 200)}` : ""}`,
        );
        const unasked = Object.keys(arm.host ?? {}).filter((method) => !record.bridge[method]);
        if (record.end === "settled" && unasked.length)
          log(`  note: the bridge never asked for ${unasked.join(", ")}: the arm's answer had no effect in this run`);
        if (!options.keep) rmSync(runRoot, { recursive: true, force: true });
      }
    }
  } finally {
    if (!options.keep) rmSync(root, { recursive: true, force: true });
    else log(`kept: ${root}`);
  }
  return result;
}
