// Two-axis runtime lifecycle:
// - Process axis: `ProcessPhase` (`none | starting | ready | compacting | closing`)
// - Turn axis: `Run[]` (`starting | streaming | settling`), with at most one run in `starting` or `streaming` at a time.
// Zero `node:sqlite` imports so both production (`ConversationHost`) and Tear models exercise the exact same state machine.

import { randomBytes } from "node:crypto";
import { appendUniqueActor, type CommandActor } from "./conversation-fit.ts";
import type { InputIntent, InputOrigin } from "./protocol.ts";

export type ProcessPhase = "none" | "starting" | "ready" | "compacting" | "closing";

export type RunPhase = "starting" | "streaming" | "settling";

export type RunKind = "prompt" | "background" | "internal";

export interface Run {
  readonly id: string;
  phase: RunPhase;
  /** How this run was opened (`background` runs are cancelled by `send_message` extension errors unless claimed by a prompt). */
  kind: RunKind;
  /** Last projected seq before this run's entries began (pinned once prior sync finishes). */
  fromSeq: number;
  /** When the run opened (ms): the apps count a live turn from it until the message that began it is stored. */
  readonly startedAt: number;
  /** Resolves to the pinned `fromSeq` right after any prior run's sync finishes. */
  fromSeqReady?: Promise<number>;
  /** Actor that sent an explicit `abort` command while this run was active. */
  abortedBy?: CommandActor;
  /** Command keys that opened/started this run (used to scope `Handoff.clearStarted` on settle). */
  startedHandoffKeys?: readonly string[];
  /** How often a new agent took it up, after the one at work on it had died. Such a run keeps its id, its start and its commands. */
  resumes?: number;
  /** Its settle's sync is over and its hand-offs are cleared: a start heard after that leaves nothing waiting on it. */
  synced?: boolean;
}

export function nextRunId(): string {
  return `run_${randomBytes(6).toString("hex")}`;
}

/** True when the Pi process finished startup and has not exited or begun closing. */
export function isProcessReady(phase: ProcessPhase): boolean {
  return phase === "ready" || phase === "compacting";
}

/** True while the Pi process is in a transient lifecycle phase (`starting`, `compacting`, or `closing`). */
export function isProcessTransientBusy(phase: ProcessPhase): boolean {
  return phase === "starting" || phase === "compacting" || phase === "closing";
}

/** The single run currently in `starting` or `streaming` (if any). */
export function activeRunOf(runs: readonly Run[] | undefined): Run | undefined {
  return runs?.find((r) => r.phase === "starting" || r.phase === "streaming");
}

export function startingRunOf(runs: readonly Run[] | undefined): Run | undefined {
  return runs?.find((r) => r.phase === "starting");
}

export function streamingRunOf(runs: readonly Run[] | undefined): Run | undefined {
  return runs?.find((r) => r.phase === "streaming");
}

export function hasActiveRun(runs: readonly Run[] | undefined): boolean {
  return activeRunOf(runs) !== undefined;
}

export function hasStartingRun(runs: readonly Run[] | undefined): boolean {
  return startingRunOf(runs) !== undefined;
}

export function hasStreamingRun(runs: readonly Run[] | undefined): boolean {
  return streamingRunOf(runs) !== undefined;
}

export function hasSettlingRun(runs: readonly Run[] | undefined): boolean {
  return Boolean(runs?.some((r) => r.phase === "settling"));
}

/** True when a specific run id is still in `starting` or `streaming` (has not yet entered `settling` or finished). */
export function isRunActive(runs: readonly Run[] | undefined, id: string): boolean {
  return Boolean(runs?.some((r) => r.id === id && (r.phase === "starting" || r.phase === "streaming")));
}

/**
 * True while the message that started run `id` is still to be stored: the run is going, or it settled and its sync has
 * not ended. Pi's "started" answer can be read in one chunk with the whole of a run that ends at once.
 */
export function awaitsItsMessage(runs: readonly Run[] | undefined, id: string): boolean {
  return Boolean(runs?.some((r) => r.id === id && !r.synced));
}

/**
 * Opens a new `starting` run if no run is currently `starting` or `streaming` (maintains invariant:
 * at most one `Run` in `starting | streaming` at any instant; concurrent `settling` runs are allowed).
 */
export function beginStartingRun(runs: Run[], kind: RunKind, fromSeq: number, id = nextRunId(), now = Date.now()): Run | undefined {
  if (activeRunOf(runs)) return undefined;
  const run: Run = { id, phase: "starting", kind, fromSeq, startedAt: now };
  runs.push(run);
  return run;
}

/**
 * Removes a `starting` run if it has not yet promoted to `streaming` (e.g. prompt rejected/queued/cancelled,
 * `send_message` extension error, or Stop before handoff). Returns the removed run, or `undefined`.
 */
export function cancelStartingRun(runs: Run[], match?: { readonly id?: string; readonly kind?: RunKind }): Run | undefined {
  const idx = runs.findIndex((r) => {
    if (r.phase !== "starting") return false;
    if (match?.id !== undefined && r.id !== match.id) return false;
    if (match?.kind !== undefined && r.kind !== match.kind) return false;
    return true;
  });
  if (idx < 0) return undefined;
  return runs.splice(idx, 1)[0];
}

/**
 * Handles Pi's `agent_start`:
 * - If a `streaming` run already exists (retry / follow-up within the same settled active period), keeps it.
 * - If a `starting` run exists, promotes it `starting -> streaming` and initializes `fromSeq` / `fromSeqReady`.
 * - Otherwise (e.g. `/gooko-greet` or pre-existing Pi run on attach), creates a new `streaming` run.
 * Returns `{ run, firstStart }` where `firstStart` is true when transitioning into a new streaming run.
 */
export function onRunAgentStart(
  runs: Run[],
  fromSeq: number,
  fromSeqReady?: Promise<number>,
  id = nextRunId(),
  now = Date.now(),
): { readonly run: Run; readonly firstStart: boolean } {
  const existingStreaming = streamingRunOf(runs);
  if (existingStreaming) return { run: existingStreaming, firstStart: false };
  const starting = startingRunOf(runs);
  if (starting) {
    starting.phase = "streaming";
    // One that goes on began where it did.
    if (starting.resumes !== undefined) return { run: starting, firstStart: false };
    starting.fromSeq = fromSeq;
    starting.fromSeqReady = fromSeqReady;
    return { run: starting, firstStart: true };
  }
  const run: Run = { id, phase: "streaming", kind: "internal", fromSeq, fromSeqReady, startedAt: now };
  runs.push(run);
  return { run, firstStart: true };
}

/**
 * Handles Pi's `agent_settled`:
 * Transitions the active `streaming` (or direct `starting` without `agent_start`) run to `settling`.
 * Once in `settling`, the run is frozen and accepts no further commands.
 */
export function onRunAgentSettled(runs: Run[], startedHandoffKeys?: readonly string[]): Run | undefined {
  const active = streamingRunOf(runs) ?? startingRunOf(runs);
  if (!active) return undefined;
  active.phase = "settling";
  active.startedHandoffKeys = startedHandoffKeys ? [...startedHandoffKeys] : [];
  return active;
}

/** Removes a finished `settling` run by id (never touching any newer `starting` / `streaming` run). */
export function finishSettlingRun(runs: Run[], runId: string): Run | undefined {
  const idx = runs.findIndex((r) => r.id === runId);
  if (idx < 0) return undefined;
  return runs.splice(idx, 1)[0];
}

/**
 * Clears all active (`starting` / `streaming`) runs on Pi exit or forced retire, returning the interrupted active run
 * (if any) for crash reporting. Any already-`settling` runs continue their async sync until `finishSettlingRun`.
 */
export function takeActiveRunForExit(runs: Run[]): Run | undefined {
  const idx = runs.findIndex((r) => r.phase === "starting" || r.phase === "streaming");
  if (idx < 0) return undefined;
  return runs.splice(idx, 1)[0];
}

/** The run whose agent died and that the next one is to go on with: from the death to its `agent_start` it is `starting`. */
export function resumingRunOf(runs: readonly Run[] | undefined): Run | undefined {
  const run = startingRunOf(runs);
  return run?.resumes === undefined ? undefined : run;
}

/** Puts a run back that its agent's death took out. Nothing but its next agent starts it, so it is no `background` one any more. */
export function holdForNextAgent(runs: Run[], run: Run): void {
  runs.push(Object.assign(run, { phase: "starting", kind: "internal", resumes: run.resumes ?? 0 } satisfies Partial<Run>));
}

/** Records an explicit `abort` actor on the currently active (`starting` or `streaming`) run, if any. */
export function markActiveRunAborted(runs: readonly Run[], actor: CommandActor): boolean {
  const active = activeRunOf(runs);
  if (!active) return false;
  active.abortedBy = actor;
  return true;
}

/**
 * Derives settlement `actors` and `decisionAnswerContinuation` purely from `commands` rows bound to `run_id`
 */
export function runActorsFromCommands(rows: readonly { readonly origin: InputOrigin | null; readonly intent: InputIntent | null }[]): {
  readonly actors: CommandActor[];
  readonly decisionAnswerContinuation: boolean;
} {
  const hasPlainOwner = rows.some((r) => r.origin === "owner" && r.intent !== "answer" && r.intent !== "secret_resume");
  const hasDecisionAnswer = rows.some((r) => r.intent === "answer" || r.intent === "secret_resume");
  const actors: CommandActor[] = [];
  for (const row of rows) {
    if (!row.origin) continue;
    if (row.intent === "answer" || row.intent === "secret_resume") {
      appendUniqueActor(actors, hasPlainOwner ? { kind: "owner" } : { kind: "owner", continuation: true });
    } else if (row.origin === "owner") {
      appendUniqueActor(actors, { kind: "owner" });
    } else if (row.origin.startsWith("assistant:")) {
      appendUniqueActor(actors, { kind: "assistant", conversationId: row.origin.slice("assistant:".length) });
    } else {
      appendUniqueActor(actors, { kind: "system" });
    }
  }
  return { actors, decisionAnswerContinuation: hasDecisionAnswer && !hasPlainOwner };
}
