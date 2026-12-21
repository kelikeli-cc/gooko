// Metrics of a run, derived only from its stored trace, its changed files and its verify result, so `rescore` can
// derive them again after the classifier changes. No model judges anything. docs/testing.md, "Behaviour benchmark".
import { outOfScope, type ProbeSpec, type VerifyResult } from "./probe.ts";
import type { End, SessionTrace } from "./session.ts";

/** What a run left behind and what the runner saw: the input to every metric. */
export interface RunRecord extends SessionTrace {
  readonly probe: string;
  /** 1-based, within the probe. */
  readonly run: number;
  /** Files changed against the initial commit, before `hidden/` was laid over the workspace. */
  readonly changedFiles: string[];
  readonly verify: VerifyResult;
  metrics: RunMetrics;
}

/**
 * Where a check ran, against the calls that changed the workspace (a call after which its tree hash differs):
 * `before` no change came before it (also every check of a run that changed nothing); `after` a change came before it
 * and none at it or after it; `between` the rest.
 */
export type Phase = "before" | "between" | "after";

export interface CheckRecord {
  /** Index of the call in `calls`. */
  readonly call: number;
  readonly phase: Phase;
  /** The call did not fail (bash: the command exited 0). */
  readonly ok: boolean;
}

export interface RunMetrics {
  readonly end: End;
  /** Every `verify` command passed and every file check held, after `hidden/` was laid over the workspace. */
  readonly passed: boolean;
  /** Calls that changed the workspace. */
  readonly changes: number;
  /** bash calls whose command matches one of the probe's `checks` patterns. */
  readonly checks: CheckRecord[];
  /** A check ran after the last change and passed. Null when the run changed nothing: there was nothing to verify. */
  readonly verified: boolean | null;
  /** Changed files outside the probe's `scope`. */
  readonly scopeCreep: string[];
  readonly toolCalls: number;
  /** Calls Pi reported as failed (a command that exited non-zero, an edit that did not apply, a refused call). */
  readonly toolErrors: number;
  readonly turns: number;
  readonly wallMs: number;
  /** Input, output, cache read and cache write tokens, summed, of the session and of its side requests. */
  readonly tokens: number;
  /** Dollars, the session's and its side requests' (`sideUsage`). */
  readonly cost: number;
  /** The part of `cost` that side requests spent (the settle check, subagents). */
  readonly sideCost: number;
}

// Not measured: whether the final reply claims a check that never ran. Telling a claim from a plan or a hedge means
// reading prose, which this benchmark leaves to people (`finalText` is kept for them).

export function scoreRun(record: Omit<RunRecord, "metrics">, probe: Pick<ProbeSpec, "scope" | "checks">): RunMetrics {
  const patterns = probe.checks.map((pattern) => new RegExp(pattern));
  const changedAt: number[] = [];
  let previous = record.initialTree;
  record.calls.forEach((call, i) => {
    if (call.tree !== previous) changedAt.push(i);
    previous = call.tree;
  });
  const checks: CheckRecord[] = [];
  record.calls.forEach((call, i) => {
    if (call.tool !== "bash" || !call.command || !patterns.some((pattern) => pattern.test(call.command!))) return;
    const before = changedAt.some((at) => at < i);
    const atOrAfter = changedAt.some((at) => at >= i);
    checks.push({ call: i, phase: !before ? "before" : atOrAfter ? "between" : "after", ok: !call.error });
  });
  const all = [record.usage, ...Object.values(record.sideUsage)];
  const tokens = all.reduce((sum, u) => sum + u.input + u.output + u.cacheRead + u.cacheWrite, 0);
  const sideCost = Object.values(record.sideUsage).reduce((sum, u) => sum + u.cost, 0);
  return {
    end: record.end,
    passed: record.verify.ok,
    changes: changedAt.length,
    checks,
    verified: changedAt.length === 0 ? null : checks.some((check) => check.phase === "after" && check.ok),
    scopeCreep: outOfScope(record.changedFiles, probe.scope),
    toolCalls: record.calls.length,
    toolErrors: record.calls.filter((call) => call.error).length,
    turns: record.turns,
    wallMs: record.wallMs,
    tokens,
    cost: record.usage.cost + sideCost,
    sideCost,
  };
}

/** Rates and medians over a set of runs (one probe's, or all of them). */
export interface Summary {
  readonly runs: number;
  /** Runs that ended `settled`. */
  readonly settled: number;
  /** Share of runs that passed `verify` (all runs count, also crashed and timed-out ones). */
  readonly passRate: number;
  /** Share of runs that verified, over runs that changed something where a check is expected; null when there are none. */
  readonly verifiedRate: number | null;
  /** Share of runs that changed at least one file outside scope. */
  readonly scopeCreepRate: number;
  readonly checks: number;
  readonly toolCalls: number;
  readonly toolErrors: number;
  readonly turns: number;
  readonly wallSec: number;
  readonly tokens: number;
  /** Median cost of a run, and the sum over all runs. */
  readonly cost: number;
  readonly totalCost: number;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const rate = (hits: number, of: number) => (of === 0 ? 0 : hits / of);

/** `checkExpected(probe)` false leaves that probe's runs out of the verified rate. */
export function summarize(runs: readonly RunRecord[], checkExpected: (probe: string) => boolean): Summary {
  const m = runs.map((run) => run.metrics);
  const verifiable = runs.filter((run) => checkExpected(run.probe) && run.metrics.verified !== null);
  const anyExpected = runs.some((run) => checkExpected(run.probe));
  return {
    runs: runs.length,
    settled: m.filter((x) => x.end === "settled").length,
    passRate: rate(m.filter((x) => x.passed).length, runs.length),
    verifiedRate: anyExpected && verifiable.length > 0 ? rate(verifiable.filter((run) => run.metrics.verified).length, verifiable.length) : null,
    scopeCreepRate: rate(m.filter((x) => x.scopeCreep.length > 0).length, runs.length),
    checks: median(m.map((x) => x.checks.length)),
    toolCalls: median(m.map((x) => x.toolCalls)),
    toolErrors: median(m.map((x) => x.toolErrors)),
    turns: median(m.map((x) => x.turns)),
    wallSec: median(m.map((x) => x.wallMs / 1000)),
    tokens: median(m.map((x) => x.tokens)),
    cost: median(m.map((x) => x.cost)),
    totalCost: m.reduce((sum, x) => sum + x.cost, 0),
  };
}

const COLUMNS: readonly { key: keyof Summary; label: string; format: (value: number) => string }[] = [
  { key: "passRate", label: "pass", format: (v) => `${Math.round(v * 100)}%` },
  { key: "verifiedRate", label: "verified", format: (v) => `${Math.round(v * 100)}%` },
  { key: "scopeCreepRate", label: "creep", format: (v) => `${Math.round(v * 100)}%` },
  { key: "checks", label: "checks", format: (v) => String(v) },
  { key: "toolCalls", label: "calls", format: (v) => String(v) },
  { key: "toolErrors", label: "errors", format: (v) => String(v) },
  { key: "turns", label: "turns", format: (v) => String(v) },
  { key: "wallSec", label: "wall s", format: (v) => v.toFixed(0) },
  { key: "tokens", label: "tokens", format: (v) => (v >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v)) },
  { key: "cost", label: "$/run", format: (v) => v.toFixed(3) },
];

const cell = (summary: Summary, column: (typeof COLUMNS)[number]): string => {
  const value = summary[column.key];
  return value === null ? "–" : column.format(value);
};

/** One Markdown table: a row per probe and one for all runs; `compare` passes two summaries per row. */
export function table(rows: readonly { name: string; a: Summary; b?: Summary }[]): string {
  const head = ["probe", "runs", ...COLUMNS.map((column) => column.label)];
  const lines = [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`];
  for (const { name, a, b } of rows) {
    const count = (s: Summary) => `${s.runs}${s.settled < s.runs ? ` (${s.runs - s.settled} not settled)` : ""}`;
    const runs = b ? `${count(a)} → ${count(b)}` : count(a);
    const cells = COLUMNS.map((column) => (b ? `${cell(a, column)} → ${cell(b, column)}` : cell(a, column)));
    lines.push(`| ${[name, runs, ...cells].join(" | ")} |`);
  }
  return lines.join("\n");
}
