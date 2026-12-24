// Tear model F: Two-axis `ProcessPhase` + `Run[]` lifecycle model (zero `node:sqlite` imports).
// Drives the real production `src/conversation-runs.ts` state machine + `computeConversationStatus` + `AttentionStore`
// across overlapping Run N settling / Run N+1 starting, all `starting` exit paths, session slot caps,
// process startup/close failures, turns that wait for their next agent after one died, and conversation retirement.
//
// Invariants verified:
//   #6  Run N settling NEVER modifies Run N+1's commands, `abortedBy`, `fromSeq`, `phase`, or started handoff items.
//   #7  From accepting a turn-starting input (prompt or background wake) until its turn settles, status is NEVER `idle`.
//   #8  After retirement, zero active runs, zero timers, and zero open attention items remain.
//   #10 Per-person active sessions (`starting + streaming`) <= MAX_SESSION_SLOTS (even with concurrent `settling` runs).
//   #11 Every `starting` run always exits (never leaked when Pi did not start a run); post-quiesce zero runs & zero leaked handoffs.
//   +   Structural run invariant: at most 1 run in `starting | streaming` per conversation at any moment.
import { assert, type Choice, choice, host, test } from "@anomaly/tear/mbt";
import { MemoryAttentionBackend } from "../../src/attention/backend.ts";
import { computeConversationStatus } from "../../src/attention/status.ts";
import { AttentionStore } from "../../src/attention/store.ts";
import {
  activeRunOf,
  awaitsItsMessage,
  beginStartingRun,
  cancelStartingRun,
  finishSettlingRun,
  hasActiveRun,
  hasSettlingRun,
  hasStreamingRun,
  holdForNextAgent,
  isProcessReady,
  isRunActive,
  markActiveRunAborted,
  onRunAgentSettled,
  onRunAgentStart,
  type ProcessPhase,
  type Run,
  resumingRunOf,
  runActorsFromCommands,
  startingRunOf,
  streamingRunOf,
  takeActiveRunForExit,
} from "../../src/conversation-runs.ts";
import type { InputIntent, InputOrigin } from "../../src/protocol.ts";

export const BUG = "run-n-settle-clobbers-run-n1";

const MAX_SESSION_SLOTS = 2;
const SESSIONS = ["s1", "s2", "s3"] as const;
type ConvId = (typeof SESSIONS)[number];

interface CommandRow {
  readonly key: string;
  readonly conv: ConvId;
  readonly origin: InputOrigin;
  readonly intent: InputIntent;
  state: "pending" | "sent" | "delivered" | "cancelled" | "failed";
  runId: string | null;
}

interface InFlightPrompt {
  readonly key: string;
  tempRunId?: string;
  readonly sentDuringRunId?: string;
}

interface ConvState {
  process: ProcessPhase;
  retired: boolean;
  runs: Run[];
  seq: number;
  inFlightPrompt?: InFlightPrompt;
  /** Run id that Pi actually started / is starting (prevents quiesce from fabricating settles for leaked `starting` runs). */
  piExpectedRunId?: string;
  /** Started handoff keys (mirrors `Handoff.started` / `clearStarted(keys)`). */
  startedHandoffs: Set<string>;
  /** Simulated pending timer count (must be 0 after retire — Invariant #8). */
  timers: number;
  /** Independent oracle for Invariant #7: command keys accepted to start a turn and not yet settled/aborted/exited. */
  acceptedUnsettledCmds: Map<string, string>; // cmdKey -> runId
}

export type Act =
  | { op: "start_process"; conv: ConvId }
  | { op: "finish_process"; conv: ConvId; fail: boolean }
  | { op: "begin_close"; conv: ConvId }
  | { op: "finish_close"; conv: ConvId }
  | { op: "toggle_compacting"; conv: ConvId }
  | { op: "begin_prompt"; conv: ConvId; origin: "owner" | "assistant:main_u1"; intent: "chat" | "answer" | "peer" }
  | { op: "finish_prompt"; conv: ConvId; outcome: "started" | "queued" | "failed" | "cancelled" }
  | { op: "begin_bg_wake"; conv: ConvId }
  | { op: "bg_send_message_error"; conv: ConvId }
  | { op: "agent_start"; conv: ConvId }
  | { op: "agent_settled"; conv: ConvId; aborted: boolean }
  | { op: "finish_settle_sync"; conv: ConvId; runId: string }
  | { op: "stop"; conv: ConvId }
  /** `goesOn`: a turn it was at work on waits for the next agent (`mayResume`). */
  | { op: "pi_exit"; conv: ConvId; goesOn: boolean }
  | { op: "give_up_resume"; conv: ConvId }
  | { op: "open_attention"; conv: ConvId }
  | { op: "retire"; conv: ConvId }
  | { op: "quiesce" };

interface Snap {
  readonly activeSessions: number;
  readonly maxActiveSessionsSeen: number;
  readonly maxConcurrentActiveRunsPerConv: number;
  readonly inv6Violation: string | undefined;
  readonly inv7IdleFlash: string | undefined;
  readonly inv8RetireLeak: string | undefined;
  readonly inv11StuckStarting: string | undefined;
  readonly postQuiesceLeak: string | undefined;
  readonly startingProcessConvs: readonly ConvId[];
  readonly closingProcessConvs: readonly ConvId[];
  readonly inFlightPromptConvs: readonly ConvId[];
  readonly settlingPairs: readonly { readonly conv: ConvId; readonly runId: string }[];
  readonly bgStartingConvs: readonly ConvId[];
  readonly resumingConvs: readonly ConvId[];
  readonly activeRunConvs: readonly ConvId[];
}

interface RefState {
  step: number;
}

class ConversationRunsModelApp {
  readonly bug: string | undefined;
  readonly attention = new AttentionStore(new MemoryAttentionBackend(), { scheduleTimer: false });
  readonly convs = new Map<ConvId, ConvState>();
  readonly commands: CommandRow[] = [];
  seq = 0;

  maxActiveSessionsSeen = 0;
  maxConcurrentActiveRunsPerConv = 0;
  inv6Violation: string | undefined;
  inv7IdleFlash: string | undefined;
  inv8RetireLeak: string | undefined;
  inv11StuckStarting: string | undefined;
  postQuiesceLeak: string | undefined;

  constructor(bug?: string) {
    this.bug = bug;
    for (const conv of SESSIONS) {
      this.convs.set(conv, {
        process: "ready",
        retired: false,
        runs: [],
        seq: 0,
        startedHandoffs: new Set(),
        timers: 0,
        acceptedUnsettledCmds: new Map(),
      });
    }
  }

  #activeSessions(): number {
    let n = 0;
    for (const c of SESSIONS) {
      if (hasActiveRun(this.convs.get(c)!.runs)) n += 1;
    }
    return n;
  }

  #slotFree(conv: ConvId): boolean {
    if (hasActiveRun(this.convs.get(conv)!.runs)) return true;
    return this.#activeSessions() < MAX_SESSION_SLOTS;
  }

  #commandsForRun(runId: string): CommandRow[] {
    return this.commands.filter((c) => c.runId === runId && c.state !== "cancelled" && c.state !== "failed");
  }

  #setCommandRunId(key: string, runId: string | null): void {
    const cmd = this.commands.find((c) => c.key === key);
    if (cmd) cmd.runId = runId;
  }

  #clearAcceptedForRun(st: ConvState, runId: string): void {
    for (const [cmdKey, rId] of st.acceptedUnsettledCmds) {
      if (rId === runId) st.acceptedUnsettledCmds.delete(cmdKey);
    }
  }

  #status(conv: ConvId) {
    const st = this.convs.get(conv)!;
    return computeConversationStatus({
      running: hasActiveRun(st.runs),
      openAttention: this.attention.openKinds(conv),
    });
  }

  #checkInvariants(): void {
    const activeSessions = this.#activeSessions();
    if (activeSessions > this.maxActiveSessionsSeen) this.maxActiveSessionsSeen = activeSessions;

    for (const conv of SESSIONS) {
      const st = this.convs.get(conv)!;
      const activeCount = st.runs.filter((r) => r.phase === "starting" || r.phase === "streaming").length;
      if (activeCount > this.maxConcurrentActiveRunsPerConv) this.maxConcurrentActiveRunsPerConv = activeCount;

      // Invariant #7: while any accepted turn-starting command has not settled, status must NEVER be `idle`!
      if (st.acceptedUnsettledCmds.size > 0 && !st.retired) {
        if (this.#status(conv).phase === "idle") {
          this.inv7IdleFlash = `${conv}: status flashed idle while accepted cmds [${[...st.acceptedUnsettledCmds.keys()].join(",")}] unsettled`;
        }
      }

      // Invariant #8: retired conversation has zero active runs, zero timers, zero open attention items.
      if (st.retired) {
        if (hasActiveRun(st.runs) || st.timers > 0 || this.attention.hasOpen(conv)) {
          this.inv8RetireLeak = `${conv}: active=${hasActiveRun(st.runs)} timers=${st.timers} attn=${this.attention.hasOpen(conv)}`;
        }
      }

      // Invariant #11 (per-step): a `starting` run with neither an in-flight prompt nor Pi expecting it is already leaked!
      const starting = startingRunOf(st.runs);
      if (starting && !st.inFlightPrompt && st.piExpectedRunId !== starting.id) {
        this.inv11StuckStarting = `${conv}: orphaned starting run ${starting.id} (${starting.kind})`;
      }
    }
  }

  step(act: Act): void {
    switch (act.op) {
      case "start_process": {
        const st = this.convs.get(act.conv)!;
        if (st.retired || st.process !== "none") return;
        st.process = "starting";
        break;
      }

      case "finish_process": {
        const st = this.convs.get(act.conv)!;
        if (st.process !== "starting") return;
        st.process = act.fail ? "none" : "ready";
        break;
      }

      case "begin_close": {
        const st = this.convs.get(act.conv)!;
        if (st.retired || st.process !== "ready" || hasActiveRun(st.runs) || hasSettlingRun(st.runs) || st.inFlightPrompt) return;
        st.process = "closing";
        break;
      }

      case "finish_close": {
        const st = this.convs.get(act.conv)!;
        if (st.process !== "closing") return;
        st.process = "none";
        break;
      }

      case "toggle_compacting": {
        const st = this.convs.get(act.conv)!;
        if (st.retired) return;
        if (st.process === "ready") st.process = "compacting";
        else if (st.process === "compacting") st.process = "ready";
        break;
      }

      case "begin_prompt": {
        const st = this.convs.get(act.conv)!;
        if (st.retired || st.inFlightPrompt || !isProcessReady(st.process)) return;
        if (!this.#slotFree(act.conv)) return;
        const key = `cmd-${++this.seq}`;
        this.commands.push({ key, conv: act.conv, origin: act.origin, intent: act.intent, state: "pending", runId: null });
        let tempRunId: string | undefined;
        const sentDuringRunId = activeRunOf(st.runs)?.id;
        if (!hasActiveRun(st.runs)) {
          const run = beginStartingRun(st.runs, "prompt", st.seq, `run-${++this.seq}`);
          if (run) {
            tempRunId = run.id;
            this.#setCommandRunId(key, run.id);
          }
        }
        st.inFlightPrompt = { key, tempRunId, sentDuringRunId: tempRunId ? undefined : sentDuringRunId };
        break;
      }

      case "finish_prompt": {
        const st = this.convs.get(act.conv)!;
        const inflight = st.inFlightPrompt;
        if (!inflight) return;
        st.inFlightPrompt = undefined;
        const cmd = this.commands.find((c) => c.key === inflight.key)!;

        if (act.outcome === "started") {
          cmd.state = "sent";
          // Mirror `resolveStartedPromptRun`: bind/open only if prompt did not already own a run, promote bg starting run,
          // and mark handoff started while the target run's sync is still to end (a same-chunk settle keeps the message
          // waiting until it is stored, and `finish_settle_sync` clears it: no leak).
          let targetRunId = inflight.tempRunId;
          if (!targetRunId) {
            const existing = activeRunOf(st.runs);
            if (existing) {
              if (existing.kind === "background" && existing.phase === "starting") existing.kind = "prompt";
              targetRunId = existing.id;
            } else {
              const opened = beginStartingRun(st.runs, "prompt", st.seq, `run-${++this.seq}`);
              targetRunId = opened?.id;
            }
            if (targetRunId) this.#setCommandRunId(cmd.key, targetRunId);
          }
          if (targetRunId && awaitsItsMessage(st.runs, targetRunId)) st.startedHandoffs.add(cmd.key);
          if (targetRunId && isRunActive(st.runs, targetRunId)) {
            st.acceptedUnsettledCmds.set(cmd.key, targetRunId);
            st.piExpectedRunId = targetRunId;
          }
        } else if (act.outcome === "queued") {
          cmd.state = "sent";
          if (inflight.tempRunId) {
            const cancelled = cancelStartingRun(st.runs, { id: inflight.tempRunId });
            if (cancelled) {
              this.#clearAcceptedForRun(st, cancelled.id);
              if (st.piExpectedRunId === cancelled.id) st.piExpectedRunId = undefined;
            }
          }
          const currentId = inflight.sentDuringRunId ?? activeRunOf(st.runs)?.id;
          this.#setCommandRunId(cmd.key, currentId ?? null);
        } else {
          cmd.state = act.outcome === "cancelled" ? "cancelled" : "failed";
          if (inflight.tempRunId) {
            const cancelled = cancelStartingRun(st.runs, { id: inflight.tempRunId });
            if (cancelled) {
              this.#clearAcceptedForRun(st, cancelled.id);
              if (st.piExpectedRunId === cancelled.id) st.piExpectedRunId = undefined;
            }
          }
          this.#setCommandRunId(cmd.key, null);
        }
        break;
      }

      case "begin_bg_wake": {
        const st = this.convs.get(act.conv)!;
        // Mirrors `beginBackgroundRun` + `isBusyForBackgroundClaim`: blocks on active OR settling runs, compaction, attention, or slot cap.
        if (st.retired || st.process !== "ready" || this.attention.hasOpen(act.conv) || hasActiveRun(st.runs) || hasSettlingRun(st.runs)) return;
        if (!this.#slotFree(act.conv)) return;
        const run = beginStartingRun(st.runs, "background", st.seq, `run-${++this.seq}`);
        if (!run) return;
        const key = `bg-${++this.seq}`;
        this.commands.push({ key, conv: act.conv, origin: "system", intent: "job", state: "sent", runId: run.id });
        st.acceptedUnsettledCmds.set(key, run.id);
        st.piExpectedRunId = run.id;
        break;
      }

      case "bg_send_message_error": {
        const st = this.convs.get(act.conv)!;
        const bgRun = startingRunOf(st.runs);
        if (bgRun?.kind !== "background") return;
        // Clear the failed background command's acceptance regardless of whether an in-flight prompt claims the slot.
        for (const cmd of this.#commandsForRun(bgRun.id)) {
          if (cmd.origin === "system") {
            cmd.state = "cancelled";
            cmd.runId = null;
            st.acceptedUnsettledCmds.delete(cmd.key);
          }
        }
        // Mirrors `cancelOrClaimBackgroundRun`: if a user prompt is already in flight without a run, hand the slot over!
        if (st.inFlightPrompt && !st.inFlightPrompt.tempRunId) {
          bgRun.kind = "prompt";
          st.inFlightPrompt.tempRunId = bgRun.id;
          this.#setCommandRunId(st.inFlightPrompt.key, bgRun.id);
          if (st.piExpectedRunId === bgRun.id) st.piExpectedRunId = undefined;
          return;
        }
        cancelStartingRun(st.runs, { id: bgRun.id, kind: "background" });
        this.#clearAcceptedForRun(st, bgRun.id);
        if (st.piExpectedRunId === bgRun.id) st.piExpectedRunId = undefined;
        break;
      }

      case "agent_start": {
        const st = this.convs.get(act.conv)!;
        if (st.retired || !isProcessReady(st.process)) return;
        if (!hasActiveRun(st.runs) && !this.#slotFree(act.conv)) return;
        const { run } = onRunAgentStart(st.runs, st.seq, undefined, `run-${++this.seq}`);
        st.piExpectedRunId = run.id;
        break;
      }

      case "agent_settled": {
        const st = this.convs.get(act.conv)!;
        const active = streamingRunOf(st.runs) ?? startingRunOf(st.runs);
        if (!active) return;
        // Mirrors `onRunAgentSettled(runtime.runs, runtime.handoff.startedKeys())` (unfiltered current started handoffs).
        const settled = onRunAgentSettled(st.runs, [...st.startedHandoffs]);
        if (!settled) return;
        st.seq += 1;
        this.#clearAcceptedForRun(st, settled.id);
        if (st.piExpectedRunId === settled.id) st.piExpectedRunId = undefined;
        // Mirrors `promoteInFlightOnSettle`: open Run N+1 in `starting` ONLY if prompt was sent during `settled`!
        if (st.inFlightPrompt && !st.inFlightPrompt.tempRunId && st.inFlightPrompt.sentDuringRunId === settled.id && !hasActiveRun(st.runs)) {
          const next = beginStartingRun(st.runs, "prompt", st.seq, `run-${++this.seq}`);
          if (next) {
            st.inFlightPrompt.tempRunId = next.id;
            this.#setCommandRunId(st.inFlightPrompt.key, next.id);
          }
        }
        break;
      }

      case "finish_settle_sync": {
        const st = this.convs.get(act.conv)!;
        const run = st.runs.find((r) => r.id === act.runId && r.phase === "settling");
        if (!run) return;
        // Snapshot any newer active run BEFORE finishing Run N's settle so we assert Run N+1 is 100% untouched (Invariant #6).
        const newer = activeRunOf(st.runs);
        const newerBefore = newer
          ? {
              id: newer.id,
              phase: newer.phase,
              fromSeq: newer.fromSeq,
              abortedBy: newer.abortedBy?.kind,
              cmdKeys: this.#commandsForRun(newer.id).map((c) => c.key),
              handoffs: this.#commandsForRun(newer.id)
                .map((c) => c.key)
                .filter((k) => st.startedHandoffs.has(k)),
            }
          : undefined;

        const runCmdKeys = this.#commandsForRun(run.id).map((c) => c.key);
        const clearKeys = [...new Set([...(run.startedHandoffKeys ?? []), ...runCmdKeys])];
        if (this.bug === BUG) {
          // Planted bug: blindly wipes ALL started handoffs (including Run N+1's!).
          st.startedHandoffs.clear();
        } else {
          for (const k of clearKeys) st.startedHandoffs.delete(k);
        }
        runActorsFromCommands(this.#commandsForRun(run.id));
        finishSettlingRun(st.runs, run.id);

        if (newerBefore) {
          const newerAfter = st.runs.find((r) => r.id === newerBefore.id);
          const afterCmdKeys = this.#commandsForRun(newerBefore.id).map((c) => c.key);
          const afterHandoffs = afterCmdKeys.filter((k) => st.startedHandoffs.has(k));
          if (
            !newerAfter ||
            newerAfter.phase !== newerBefore.phase ||
            newerAfter.fromSeq !== newerBefore.fromSeq ||
            newerAfter.abortedBy?.kind !== newerBefore.abortedBy ||
            JSON.stringify(afterCmdKeys) !== JSON.stringify(newerBefore.cmdKeys) ||
            JSON.stringify(afterHandoffs) !== JSON.stringify(newerBefore.handoffs)
          ) {
            this.inv6Violation = `Run ${run.id} settle clobbered Run ${newerBefore.id} (handoffs ${JSON.stringify(newerBefore.handoffs)} -> ${JSON.stringify(afterHandoffs)})`;
          }
        }
        break;
      }

      case "stop": {
        const st = this.convs.get(act.conv)!;
        if (st.retired) return;
        markActiveRunAborted(st.runs, { kind: "owner" });
        this.attention.resolveConversation(act.conv, "cancelled", "stop", (r) => r.kind === "question" || r.kind === "update");
        break;
      }

      case "pi_exit": {
        const st = this.convs.get(act.conv)!;
        if (st.process === "none") return;
        st.process = "none";
        if (!resumingRunOf(st.runs)) {
          const interrupted = takeActiveRunForExit(st.runs);
          const goesOn = act.goesOn && interrupted?.phase === "streaming" && !interrupted.abortedBy;
          for (const [key, runId] of st.acceptedUnsettledCmds) if (!goesOn || runId !== interrupted.id) st.acceptedUnsettledCmds.delete(key);
          st.piExpectedRunId = goesOn ? interrupted.id : undefined;
          if (goesOn) holdForNextAgent(st.runs, interrupted);
        }
        st.startedHandoffs.clear();
        if (st.inFlightPrompt) {
          const cmd = this.commands.find((c) => c.key === st.inFlightPrompt!.key);
          if (cmd && cmd.state === "pending") {
            cmd.state = "failed";
            cmd.runId = null;
          }
          st.inFlightPrompt = undefined;
        }
        break;
      }

      case "give_up_resume": {
        const st = this.convs.get(act.conv)!;
        const run = resumingRunOf(st.runs);
        if (!run) return;
        takeActiveRunForExit(st.runs);
        this.#clearAcceptedForRun(st, run.id);
        st.piExpectedRunId = undefined;
        break;
      }

      case "open_attention": {
        const st = this.convs.get(act.conv)!;
        if (st.retired) return;
        const id = `q-${++this.seq}`;
        this.attention.open({
          id,
          conversationId: act.conv,
          kind: "question",
          payload: {
            callId: id,
            questions: [{ id: `${id}:0`, callId: id, index: 0, question: "Proceed?", kind: "approval", multiSelect: false, options: [] }],
          },
        });
        st.timers = 1;
        break;
      }

      case "retire": {
        const st = this.convs.get(act.conv)!;
        if (st.retired) return;
        st.retired = true;
        st.process = "none";
        takeActiveRunForExit(st.runs);
        st.acceptedUnsettledCmds.clear();
        st.piExpectedRunId = undefined;
        st.inFlightPrompt = undefined;
        st.startedHandoffs.clear();
        st.timers = 0;
        this.attention.resolveConversation(act.conv, "retired", "retire");
        break;
      }

      case "quiesce": {
        // Finish all pending RPCs, process transitions, Pi-expected runs, and settling syncs.
        // NEVER fabricate `agent_settled` for a `starting` run that Pi does not expect (proves Invariant #11 genuinely).
        for (const conv of SESSIONS) {
          const st = this.convs.get(conv)!;
          if (st.process === "starting") this.step({ op: "finish_process", conv, fail: false });
          if (st.process === "closing") this.step({ op: "finish_close", conv });
          if (st.inFlightPrompt) this.step({ op: "finish_prompt", conv, outcome: "failed" });
          const starting = startingRunOf(st.runs);
          if (starting && st.piExpectedRunId === starting.id) {
            if (starting.kind === "background") this.step({ op: "bg_send_message_error", conv });
            else this.step({ op: "agent_settled", conv, aborted: false });
          }
          if (hasStreamingRun(st.runs)) this.step({ op: "agent_settled", conv, aborted: false });
          for (const r of [...st.runs]) {
            if (r.phase === "settling") this.step({ op: "finish_settle_sync", conv, runId: r.id });
          }
          if (startingRunOf(st.runs)) this.inv11StuckStarting = `${conv}: stuck after quiesce`;
          if (st.runs.length > 0 || st.startedHandoffs.size > 0 || st.acceptedUnsettledCmds.size > 0) {
            this.postQuiesceLeak = `${conv}: runs=${st.runs.length} handoffs=${st.startedHandoffs.size} accepted=${st.acceptedUnsettledCmds.size}`;
          }
        }
        break;
      }
    }

    this.#checkInvariants();
  }

  snapshot(): Snap {
    const settlingPairs: { readonly conv: ConvId; readonly runId: string }[] = [];
    for (const conv of SESSIONS) {
      for (const r of this.convs.get(conv)!.runs) {
        if (r.phase === "settling") settlingPairs.push({ conv, runId: r.id });
      }
    }
    return {
      activeSessions: this.#activeSessions(),
      maxActiveSessionsSeen: this.maxActiveSessionsSeen,
      maxConcurrentActiveRunsPerConv: this.maxConcurrentActiveRunsPerConv,
      inv6Violation: this.inv6Violation,
      inv7IdleFlash: this.inv7IdleFlash,
      inv8RetireLeak: this.inv8RetireLeak,
      inv11StuckStarting: this.inv11StuckStarting,
      postQuiesceLeak: this.postQuiesceLeak,
      startingProcessConvs: SESSIONS.filter((c) => this.convs.get(c)!.process === "starting"),
      closingProcessConvs: SESSIONS.filter((c) => this.convs.get(c)!.process === "closing"),
      inFlightPromptConvs: SESSIONS.filter((c) => this.convs.get(c)!.inFlightPrompt !== undefined),
      settlingPairs,
      bgStartingConvs: SESSIONS.filter((c) => startingRunOf(this.convs.get(c)!.runs)?.kind === "background"),
      resumingConvs: SESSIONS.filter((c) => resumingRunOf(this.convs.get(c)!.runs) !== undefined),
      activeRunConvs: SESSIONS.filter((c) => hasActiveRun(this.convs.get(c)!.runs)),
    };
  }
}

const runsHost = host<ConversationRunsModelApp, Act, void, Snap>({
  open: (ctx) => new ConversationRunsModelApp(ctx.bug),
  act(app, a) {
    app.step(a);
  },
  observe: (app) => app.snapshot(),
  close: (app) => app.attention.dispose(),
});

export default test<Act, RefState, { runs: typeof runsHost }>({
  id: "conversation-runs",
  description: "ProcessPhase + Run[] lifecycle: overlap isolation, no idle flash, retire cleanup, slot cap, starting exit",
  maxSteps: 36,
  bug: BUG,
  hosts: { runs: runsHost },
  state: () => ({ step: 0 }),

  choices(w): Choice<Act>[] {
    if (w.state.step === 35) {
      return [choice<Act>({ op: "quiesce" }, 1)];
    }
    const snap = w.snapshots.runs;
    const out: Choice<Act>[] = [];
    for (const conv of snap.startingProcessConvs) {
      out.push(choice<Act>({ op: "finish_process", conv, fail: false }, 3));
      out.push(choice<Act>({ op: "finish_process", conv, fail: true }, 2));
    }
    for (const conv of snap.closingProcessConvs) {
      out.push(choice<Act>({ op: "finish_close", conv }, 3));
    }
    for (const conv of snap.inFlightPromptConvs) {
      out.push(choice<Act>({ op: "finish_prompt", conv, outcome: "started" }, 5));
      out.push(choice<Act>({ op: "finish_prompt", conv, outcome: "queued" }, 2));
      out.push(choice<Act>({ op: "finish_prompt", conv, outcome: "failed" }, 1));
      out.push(choice<Act>({ op: "finish_prompt", conv, outcome: "cancelled" }, 1));
    }
    for (const { conv, runId } of snap.settlingPairs) {
      out.push(choice<Act>({ op: "finish_settle_sync", conv, runId }, 5));
    }
    for (const conv of snap.resumingConvs) {
      out.push(choice<Act>({ op: "give_up_resume", conv }, 2));
    }
    for (const conv of snap.bgStartingConvs) {
      out.push(choice<Act>({ op: "bg_send_message_error", conv }, 2));
    }
    for (const conv of snap.activeRunConvs) {
      out.push(choice<Act>({ op: "agent_settled", conv, aborted: false }, 4));
      out.push(choice<Act>({ op: "agent_settled", conv, aborted: true }, 2));
      out.push(choice<Act>({ op: "stop", conv }, 2));
    }
    for (const conv of SESSIONS) {
      out.push(choice<Act>({ op: "begin_prompt", conv, origin: "owner", intent: "chat" }, 4));
      out.push(choice<Act>({ op: "begin_prompt", conv, origin: "owner", intent: "answer" }, 2));
      out.push(choice<Act>({ op: "begin_prompt", conv, origin: "assistant:main_u1", intent: "peer" }, 2));
      out.push(choice<Act>({ op: "begin_bg_wake", conv }, 3));
      out.push(choice<Act>({ op: "agent_start", conv }, 4));
      out.push(choice<Act>({ op: "start_process", conv }, 2));
      out.push(choice<Act>({ op: "begin_close", conv }, 1));
      out.push(choice<Act>({ op: "toggle_compacting", conv }, 1));
      out.push(choice<Act>({ op: "open_attention", conv }, 1));
      out.push(choice<Act>({ op: "pi_exit", conv, goesOn: false }, 1));
      out.push(choice<Act>({ op: "pi_exit", conv, goesOn: true }, 1));
      if (w.state.step >= 24) {
        out.push(choice<Act>({ op: "retire", conv }, 1));
      }
    }
    return out;
  },

  act(w, a) {
    w.state.step += 1;
    w.hosts.runs.send(a);
  },

  check(w) {
    const snap = w.snapshots.runs;
    assert(
      snap.maxConcurrentActiveRunsPerConv <= 1,
      "run-at-most-one-active",
      `saw ${snap.maxConcurrentActiveRunsPerConv} concurrent starting/streaming runs in one conversation`,
    );
    assert(snap.inv6Violation === undefined, "inv6-settle-never-clobbers-next-run", snap.inv6Violation ?? "");
    assert(snap.inv7IdleFlash === undefined, "inv7-no-idle-flash-until-settled", snap.inv7IdleFlash ?? "");
    assert(snap.inv8RetireLeak === undefined, "inv8-retire-leaves-zero-leaks", snap.inv8RetireLeak ?? "");
    assert(
      snap.maxActiveSessionsSeen <= MAX_SESSION_SLOTS,
      "inv10-session-slot-cap",
      `active sessions ${snap.maxActiveSessionsSeen} exceeded cap ${MAX_SESSION_SLOTS}`,
    );
    assert(snap.inv11StuckStarting === undefined, "inv11-starting-always-exits", snap.inv11StuckStarting ?? "");
    assert(snap.postQuiesceLeak === undefined, "post-quiesce-zero-leaks", snap.postQuiesceLeak ?? "");
  },
});
