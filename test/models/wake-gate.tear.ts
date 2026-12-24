// Tear model D: Shared WakeGate + AttentionStore + background source gating, retry timers & queue isolation.
// Zero node:sqlite imports so it runs both locally and in CI.
//
// Invariants verified across arbitrary interleavings of turns, ask_user cards, request_update expiry, secret requests,
// transient_busy windows, background system messages, background job exits, deferred note wakes, owner replies,
// acknowledgements, explicit retry timers, and personOnly queue edits:
// 1. Background sources (jobs, note-wake) NEVER wake while running, transient_busy, awaiting owner input
//    (ask_user, live request_update, or secret), or archived.
// 2. Pending ask_user cards survive background system inputs; only owner input, task-handover, answer, Stop, or retire clears them.
// 3. AttentionStore open state stays in exact parity with the reference open-item set (including expiry and archival).
// 4. Explicit scheduled retry timers + onUnblocked guarantee every finished untold job and deferred note wake
//    delivers once idle and unblocked — with zero artificial polling inside advance_time!
// 5. personOnly queue mutations never delete or mutate non-person queued items.
import { assert, type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";
import { MemoryAttentionBackend } from "../../src/attention/backend.ts";
import { applyInputToAttention } from "../../src/attention/rules.ts";
import { AttentionStore } from "../../src/attention/store.ts";
import { applyQueueMutation, type TrackedQueuedItem } from "../../src/conversation-queue.ts";
import { formatCommandKeyMarker } from "../../src/gooko/input-format.ts";
import { WakeGate } from "../../src/gooko/wake-gate.ts";

export const BUG = "wake-ignores-awaiting-secret";
const CONV = "wg-conv";
const BUSY_RETRY_MS = 500;
const UPDATE_TTL_MS = 3_000;

export type Act =
  | { op: "start_turn" }
  | { op: "settle_turn"; kind: "plain" | "ask" | "update" }
  | { op: "begin_transient_busy" }
  | { op: "end_transient_busy" }
  | { op: "request_secret" }
  | { op: "resolve_secret" }
  | { op: "expire_due" }
  | { op: "apply_system_input"; intent: "job" | "pr_follow" | "notes_wake" | "secret_resume" }
  | { op: "owner_reply" }
  | { op: "task_handover" }
  | { op: "job_finish" }
  | { op: "ack_job" }
  | { op: "schedule_note_wake" }
  | { op: "advance_time"; ms: number }
  | { op: "queue_person_clear" }
  | { op: "archive" };

interface Snap {
  readonly archived: boolean;
  readonly running: boolean;
  readonly transientBusy: boolean;
  readonly hasOpenAttention: boolean;
  readonly openDecisionId: string | undefined;
  readonly expectedDecisionId: string | undefined;
  readonly hasPendingSecret: boolean;
  readonly hasLiveUpdate: boolean;
  readonly untoldJobs: number;
  readonly deferredNoteWake: boolean;
  readonly nextRetryAt: number | undefined;
  readonly illegalWakeReason: string | undefined;
  readonly cardClearedIllegally: boolean;
  readonly systemQueueLost: boolean;
  readonly unblockedEvents: number;
}

interface RefState {
  step: number;
}

class WakeGateModelApp {
  readonly bug: string | undefined;
  readonly attention: AttentionStore;
  readonly gate: WakeGate;

  nowMs = 10_000;
  archived = false;
  running = false;
  transientBusy = false;
  expectedDecisionId: string | undefined;
  expectedDecisionKind: "question" | "update" | undefined;
  expectedUpdateExpiresAt: number | undefined;
  expectedSecretId: string | undefined;
  nextCall = 0;

  // Simulated background sources + explicit scheduled retry timer (never polled artificially by advance_time!).
  untoldJobs = 0;
  deferredNoteWake = false;
  nextRetryAt: number | undefined;
  unblockedEvents = 0;

  // Violation latches (must remain falsy across every run).
  illegalWakeReason: string | undefined;
  cardClearedIllegally = false;
  systemQueueLost = false;

  // Simulated Pi composer queue containing mixed person & non-person items.
  trackedQueue: TrackedQueuedItem[] = [];

  constructor(bug?: string) {
    this.bug = bug;
    this.attention = new AttentionStore(new MemoryAttentionBackend(), {
      now: () => this.nowMs,
      scheduleTimer: false,
    });
    this.gate = new WakeGate({
      isArchived: () => this.archived,
      isBusy: () => this.running || this.transientBusy,
      isRunning: () => this.running,
      awaitingOwnerInput: (id) => {
        if (this.bug === BUG) {
          // Planted bug: ignores open secret items.
          return this.attention.openKinds(id).some((k) => k !== "secret");
        }
        return this.attention.hasBlocking(id);
      },
      busyRetryMs: BUSY_RETRY_MS,
    });
    this.attention.setCallbacks({
      onUnblocked: (id) => {
        this.#onUnblocked(id);
      },
    });
    this.trackedQueue = [
      {
        id: "sys-1",
        commandKey: "cmd-sys-1",
        mode: "follow_up",
        text: "secret resume",
        rawMessage: formatCommandKeyMarker("cmd-sys-1", "secret resume"),
        sender: { kind: "system", id: "secret", conversationId: CONV, name: "Secret" },
        origin: "system",
        intent: "secret_resume",
        createdAt: 1,
        fromPerson: false,
      },
      {
        id: "me-1",
        commandKey: "cmd-me-1",
        mode: "follow_up",
        text: "owner note",
        rawMessage: "owner note",
        createdAt: 2,
        fromPerson: true,
      },
    ];
  }

  #onUnblocked(id: string): void {
    if (id !== CONV) return;
    this.unblockedEvents += 1;
    this.#tryDeliverBackground();
  }

  #trulyBlockedReason(): string | undefined {
    if (this.archived) return "archived";
    if (this.expectedDecisionId) return "awaiting_decision";
    if (this.expectedSecretId) return "awaiting_secret";
    if (this.running) return "running";
    if (this.transientBusy) return "transient_busy";
    return undefined;
  }

  #scheduleRetry(delayMs: number): void {
    const due = this.nowMs + Math.max(10, delayMs);
    if (this.nextRetryAt === undefined || due < this.nextRetryAt) {
      this.nextRetryAt = due;
    }
  }

  #tryDeliverBackground(): void {
    if (this.untoldJobs === 0 && !this.deferredNoteWake) {
      this.nextRetryAt = undefined;
      return;
    }
    const gate = this.gate.check(CONV);
    if (!gate.ok) {
      if (gate.reason === "transient_busy") {
        this.#scheduleRetry(gate.retryAfterMs);
      }
      return;
    }

    const realBlock = this.#trulyBlockedReason();
    if (realBlock) {
      this.illegalWakeReason = realBlock;
      return;
    }

    this.nextRetryAt = undefined;
    if (this.untoldJobs > 0) {
      this.untoldJobs = 0;
      applyInputToAttention(this.attention, { conversationId: CONV, commandKey: `job-${++this.nextCall}`, origin: "system", intent: "job" });
      this.running = true;
      return;
    }
    if (this.deferredNoteWake) {
      this.deferredNoteWake = false;
      applyInputToAttention(this.attention, { conversationId: CONV, commandKey: `notes-${++this.nextCall}`, origin: "system", intent: "notes_wake" });
      this.running = true;
    }
  }

  run(a: Act): void {
    switch (a.op) {
      case "start_turn": {
        if (this.archived) return;
        this.running = true;
        return;
      }
      case "begin_transient_busy": {
        if (this.archived) return;
        this.transientBusy = true;
        return;
      }
      case "end_transient_busy": {
        this.transientBusy = false;
        return;
      }
      case "settle_turn": {
        if (this.archived || !this.running) return;
        if (a.kind === "ask") {
          const callId = `ask-${++this.nextCall}`;
          this.attention.open({
            id: callId,
            conversationId: CONV,
            kind: "question",
            payload: {
              callId,
              questions: [
                {
                  id: `${callId}:0`,
                  callId,
                  index: 0,
                  header: "Choice",
                  question: `Pick option for ${callId}?`,
                  kind: "decision",
                  multiSelect: false,
                  options: [
                    { id: "opt-0", title: "A", recommended: true },
                    { id: "opt-1", title: "B" },
                  ],
                },
              ],
            },
          });
          this.expectedDecisionId = callId;
          this.expectedDecisionKind = "question";
          this.expectedUpdateExpiresAt = undefined;
        } else if (a.kind === "update") {
          const reqId = `req-${++this.nextCall}`;
          const expiresAt = this.nowMs + UPDATE_TTL_MS;
          this.attention.open({
            id: reqId,
            conversationId: CONV,
            kind: "update",
            expiresAt,
            payload: { request: reqId, from: "aaa", to: "bbb", behind: 1 },
          });
          this.expectedDecisionId = reqId;
          this.expectedDecisionKind = "update";
          this.expectedUpdateExpiresAt = expiresAt;
        }
        this.running = false;
        this.#onUnblocked(CONV);
        return;
      }
      case "request_secret": {
        if (this.archived || this.expectedSecretId) return;
        const secId = `sec-${++this.nextCall}`;
        this.attention.open({
          id: secId,
          conversationId: CONV,
          kind: "secret",
          payload: {
            id: secId,
            conversationId: CONV,
            name: "API_TOKEN",
            suggestedScope: "session",
            existsInKeychain: true,
            createdAt: this.nowMs,
          },
        });
        this.expectedSecretId = secId;
        return;
      }
      case "resolve_secret": {
        if (!this.expectedSecretId) return;
        const secId = this.expectedSecretId;
        this.expectedSecretId = undefined;
        this.attention.resolve(secId, "answered", "secret");
        return;
      }
      case "expire_due": {
        if (this.expectedDecisionKind === "update" && this.expectedUpdateExpiresAt !== undefined) {
          this.nowMs = Math.max(this.nowMs, this.expectedUpdateExpiresAt + 1);
          this.expectedDecisionId = undefined;
          this.expectedDecisionKind = undefined;
          this.expectedUpdateExpiresAt = undefined;
          this.attention.expireDue();
        }
        return;
      }
      case "apply_system_input": {
        if (this.archived) return;
        const before = this.attention.openRows(CONV).find((r) => r.kind === "question" || r.kind === "update")?.id;
        applyInputToAttention(this.attention, {
          conversationId: CONV,
          commandKey: `sys-${++this.nextCall}`,
          origin: "system",
          intent: a.intent,
        });
        const after = this.attention.openRows(CONV).find((r) => r.kind === "question" || r.kind === "update")?.id;
        if (before && after !== before) {
          this.cardClearedIllegally = true;
        }
        return;
      }
      case "owner_reply": {
        if (this.archived) return;
        this.running = true;
        this.expectedDecisionId = undefined;
        this.expectedDecisionKind = undefined;
        this.expectedUpdateExpiresAt = undefined;
        applyInputToAttention(this.attention, {
          conversationId: CONV,
          commandKey: `owner-${++this.nextCall}`,
          origin: "owner",
          intent: "chat",
        });
        return;
      }
      case "task_handover": {
        if (this.archived) return;
        this.running = true;
        this.expectedDecisionId = undefined;
        this.expectedDecisionKind = undefined;
        this.expectedUpdateExpiresAt = undefined;
        applyInputToAttention(this.attention, {
          conversationId: CONV,
          commandKey: `ho-${++this.nextCall}`,
          origin: "owner",
          intent: "handover",
        });
        return;
      }
      case "job_finish": {
        if (this.archived) return;
        this.untoldJobs += 1;
        this.#tryDeliverBackground();
        return;
      }
      case "ack_job": {
        if (this.untoldJobs > 0) this.untoldJobs -= 1;
        return;
      }
      case "schedule_note_wake": {
        if (this.archived) return;
        this.deferredNoteWake = true;
        this.#tryDeliverBackground();
        return;
      }
      case "advance_time": {
        this.nowMs += a.ms;
        if (this.expectedDecisionKind === "update" && this.expectedUpdateExpiresAt !== undefined && this.nowMs >= this.expectedUpdateExpiresAt) {
          this.expectedDecisionId = undefined;
          this.expectedDecisionKind = undefined;
          this.expectedUpdateExpiresAt = undefined;
          this.attention.expireDue();
        }
        // ONLY fire when an explicit scheduled retry timer actually reached its due time!
        if (this.nextRetryAt !== undefined && this.nowMs >= this.nextRetryAt) {
          this.nextRetryAt = undefined;
          this.#tryDeliverBackground();
        }
        return;
      }
      case "queue_person_clear": {
        const hadSys = this.trackedQueue.some((i) => i.id === "sys-1");
        const next = applyQueueMutation(this.trackedQueue, { action: "clear_all", keepSteer: false }, { personOnly: true });
        if (hadSys && !next.nextItems.some((i) => i.id === "sys-1")) {
          this.systemQueueLost = true;
        }
        this.trackedQueue = [
          ...next.nextItems,
          {
            id: `me-${++this.nextCall}`,
            commandKey: `cmd-me-${this.nextCall}`,
            mode: "follow_up",
            text: "follow up",
            rawMessage: "follow up",
            createdAt: this.nowMs,
            fromPerson: true,
          },
        ];
        return;
      }
      case "archive": {
        this.archived = true;
        this.running = false;
        this.transientBusy = false;
        this.nextRetryAt = undefined;
        this.expectedDecisionId = undefined;
        this.expectedDecisionKind = undefined;
        this.expectedUpdateExpiresAt = undefined;
        this.expectedSecretId = undefined;
        this.attention.resolveConversation(CONV, "retired", "archive");
        return;
      }
    }
  }

  snapshot(): Snap {
    const openDecision = this.attention.openRows(CONV).find((r) => r.kind === "question" || r.kind === "update");
    return {
      archived: this.archived,
      running: this.running,
      transientBusy: this.transientBusy,
      hasOpenAttention: this.attention.hasOpen(CONV),
      openDecisionId: openDecision?.id,
      expectedDecisionId: this.expectedDecisionId,
      hasPendingSecret: this.expectedSecretId !== undefined,
      hasLiveUpdate: this.expectedDecisionKind === "update",
      untoldJobs: this.untoldJobs,
      deferredNoteWake: this.deferredNoteWake,
      nextRetryAt: this.nextRetryAt,
      illegalWakeReason: this.illegalWakeReason,
      cardClearedIllegally: this.cardClearedIllegally,
      systemQueueLost: this.systemQueueLost,
      unblockedEvents: this.unblockedEvents,
    };
  }
}

const wakeHost = host<WakeGateModelApp, Act, void, Snap>({
  open: (ctx) => new WakeGateModelApp(ctx.bug),
  act(app, a) {
    app.run(a);
  },
  observe: (app) => app.snapshot(),
});

export default test<Act, RefState, { wg: typeof wakeHost }>({
  id: "wake-gate",
  description: "shared WakeGate readiness, explicit retry timers, AttentionStore parity, update expiry, and queue isolation",
  maxSteps: 20,
  bug: BUG,
  hosts: { wg: wakeHost },
  state: () => ({ step: 0 }),

  choices(w): Choice<Act>[] {
    const snap = w.snapshots.wg;
    if (snap.archived) {
      return [choice<Act>({ op: "advance_time", ms: BUSY_RETRY_MS }, 2)];
    }
    const out: Choice<Act>[] = [
      choice<Act>({ op: "job_finish" }, 3),
      choice<Act>({ op: "schedule_note_wake" }, 3),
      choice<Act>({ op: "advance_time", ms: BUSY_RETRY_MS }, 4),
      choice<Act>({ op: "queue_person_clear" }, 1),
      choice<Act>({ op: "apply_system_input", intent: "job" }, 2),
      choice<Act>({ op: "apply_system_input", intent: "pr_follow" }, 1),
      choice<Act>({ op: "apply_system_input", intent: "notes_wake" }, 1),
      choice<Act>({ op: "apply_system_input", intent: "secret_resume" }, 1),
    ];
    if (snap.running) {
      out.push(choice<Act>({ op: "settle_turn", kind: "ask" }, 3));
      out.push(choice<Act>({ op: "settle_turn", kind: "update" }, 2));
      out.push(choice<Act>({ op: "settle_turn", kind: "plain" }, 4));
    } else {
      out.push(choice<Act>({ op: "start_turn" }, 2));
      out.push(choice<Act>({ op: "owner_reply" }, 3));
      out.push(choice<Act>({ op: "task_handover" }, 1));
    }
    if (snap.transientBusy) {
      out.push(choice<Act>({ op: "end_transient_busy" }, 4));
    } else {
      out.push(choice<Act>({ op: "begin_transient_busy" }, 2));
    }
    if (snap.hasPendingSecret) {
      out.push(choice<Act>({ op: "resolve_secret" }, 4));
    } else {
      out.push(choice<Act>({ op: "request_secret" }, 3));
    }
    if (snap.hasLiveUpdate) {
      out.push(choice<Act>({ op: "expire_due" }, 3));
    }
    if (snap.untoldJobs > 0) {
      out.push(choice<Act>({ op: "ack_job" }, 1));
    }
    if (w.state.step >= 14) {
      out.push(choice<Act>({ op: "archive" }, 1));
    }
    return out;
  },

  act(w, a) {
    w.state.step += 1;
    w.hosts.wg.send(a);
  },

  check(w) {
    const snap = w.snapshots.wg;
    // 1. Background sources never fire while blocked.
    assert(snap.illegalWakeReason === undefined, "background-never-wakes-while-blocked", `woke while ${snap.illegalWakeReason}`);

    // 2. Background system inputs never collapse an unanswered ask_user / request_update card.
    assert(!snap.cardClearedIllegally, "system-input-preserves-card", "system input collapsed pending decision");

    // 3. AttentionStore stays in exact parity with the expected open-item set (including expiry and archival).
    expect(snap.openDecisionId, "attention-decision-parity").toEqual(snap.expectedDecisionId);
    expect(snap.hasOpenAttention, "attention-hasOpen-parity").toEqual(snap.expectedDecisionId !== undefined || snap.hasPendingSecret);

    // 4. personOnly queue mutation never drops system items.
    assert(!snap.systemQueueLost, "person-only-queue-preserves-system", "personOnly clear dropped system queued item");

    // 5. Genuine liveness (without artificial advance_time polling): whenever idle and unblocked,
    //    either all background wakes already delivered OR an explicit retry timer is still pending for transient_busy recovery.
    if (!snap.archived && !snap.running && !snap.transientBusy && !snap.hasOpenAttention) {
      const hasWork = snap.untoldJobs > 0 || snap.deferredNoteWake;
      assert(
        !hasWork || snap.nextRetryAt !== undefined,
        "background-never-strands-without-retry-timer",
        `stranded background wake with no retry timer: jobs=${snap.untoldJobs}, note=${snap.deferredNoteWake}`,
      );
    }
  },
});
