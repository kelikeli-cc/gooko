// Tear model E: AttentionStore + input-vs-attention rules + two-phase answer claims + restart & expiry.
// Zero node:sqlite imports (runs on MemoryAttentionBackend under Tear/Bun, identical logic to SQLite).
//
// Invariants verified across arbitrary interleavings of tool opens, owner/peer/background inputs,
// two-device concurrent answers, handoff failures, Stop aborts, server restarts, and TTL expirations:
// 1. While anything is open that the conversation stands still on, background sources (job, pr_follow, notes_wake) NEVER deliver to Pi.
// 2. Every attention item resolves at most once, with an explicit resolution reason, and emits at most one dock event on resolution.
// 3. Across server restart, open `question` and `secret` sets are identical; all open `update` items are resolved (`retired`).
// 4. Only owner inputs (`chat`, `handover`, `answer`), Stop (`cancelled`), new `question`/`update` (`superseded`),
//    or a `peer` message previously held in `held_for` can resolve a `question`.
// 9. Any input NOT accepted by Pi (handoff failure, refusal, cancellation) NEVER resolves any attention item,
//    and releases any `answer` claim so the card stays interactive.
// In-turn cards (src/conversation-asks.ts): a call waits only on a card that is
// open; an owner message entering the queue always lets the waiting call go (no deadlock behind it); a waiting call is
// answered at most once; the conversation waits on its person, not works, while its run waits.
// Questions the agent goes on without: any number may be open; another card, a peer or a message that joins the running
// turn never closes one, and they alone do not hold background deliveries off.

import { assert, type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";
import { MemoryAttentionBackend } from "../../src/attention/backend.ts";
import { applyInputToAttention } from "../../src/attention/rules.ts";
import { computeConversationStatus } from "../../src/attention/status.ts";
import { type AttentionRow, AttentionStore, keepsWorking } from "../../src/attention/store.ts";
import { InTurnAsks } from "../../src/conversation-asks.ts";
import type { AttentionResolution } from "../../src/protocol.ts";

export const BUG = "peer-bypasses-hold";
const CONV = "att-conv";
const PEER_A = "assistant_u1_a";
const PEER_B = "assistant_u1_b";
const UPDATE_TTL_MS = 60 * 60_000;
const SECRET_TTL_MS = 24 * 60 * 60_000;

export type Act =
  | { op: "open_question" }
  | { op: "open_update" }
  | { op: "open_secret"; name: "API_KEY" | "DB_PASS" }
  | { op: "ask_meanwhile" }
  | { op: "owner_chat"; accepted: boolean; joins?: true }
  | { op: "owner_handover"; accepted: boolean }
  | { op: "owner_answer"; device: "d1" | "d2"; accepted: boolean }
  | { op: "peer_send"; peer: typeof PEER_A | typeof PEER_B; accepted: boolean }
  | { op: "bg_attempt"; intent: "job" | "pr_follow" | "notes_wake" }
  | { op: "secret_submit"; name: "API_KEY" | "DB_PASS" }
  | { op: "stop_abort" }
  | { op: "advance_time"; ms: number }
  | { op: "restart" }
  | { op: "ask_in_turn" }
  | { op: "answer_in_turn" }
  | { op: "park" }
  | { op: "pi_exit" };

interface Snap {
  readonly openQuestionIds: readonly string[];
  readonly openUpdateIds: readonly string[];
  readonly openSecretIds: readonly string[];
  readonly statusPhase: "idle" | "running" | "waiting";
  readonly illegalBgDelivery: boolean;
  readonly doubleResolvedId: string | undefined;
  readonly illegalQuestionResolution: string | undefined;
  readonly failedInputResolvedId: string | undefined;
  readonly restartMismatch: string | undefined;
  readonly extraDockEventsOnResolve: number;
  readonly stuckClaimAfterRestart: boolean;
  readonly waitingCall: string | undefined;
  readonly inTurnViolation: string | undefined;
  readonly keptViolation: string | undefined;
  readonly blockingAsks: number;
}

class AttentionModelApp {
  readonly bug: string | undefined;
  backend = new MemoryAttentionBackend();
  store!: AttentionStore;
  nowMs = 1_000_000;
  seq = 0;

  readonly resolvedCounts = new Map<string, number>();
  readonly heldPeersAtOpen = new Map<string, Set<string>>();
  dockEventsThisStep = 0;
  resolvedThisStep = 0;

  illegalBgDelivery = false;
  doubleResolvedId: string | undefined;
  illegalQuestionResolution: string | undefined;
  failedInputResolvedId: string | undefined;
  restartMismatch: string | undefined;
  extraDockEventsOnResolve = 0;
  stuckClaimAfterRestart = false;
  asks!: InTurnAsks;
  inTurnViolation: string | undefined;
  keptViolation: string | undefined;

  constructor(bug?: string) {
    this.bug = bug;
    this.#mountStore();
  }

  #mountStore(): void {
    this.store = new AttentionStore(this.backend, { now: () => this.nowMs, scheduleTimer: false });
    // Nothing waits in a turn across a restart: the waits live in memory.
    this.asks = new InTurnAsks(this.store, { waitMs: 365 * 24 * 3600_000, changed: () => {} });
    this.store.setCallbacks({
      onChanged: () => {
        this.dockEventsThisStep += 1;
      },
      onResolved: (row: AttentionRow, resolution: AttentionResolution) => {
        this.resolvedThisStep += 1;
        const count = (this.resolvedCounts.get(row.id) ?? 0) + 1;
        this.resolvedCounts.set(row.id, count);
        if (count > 1) this.doubleResolvedId = row.id;
        if (!resolution) this.illegalQuestionResolution = `missing resolution on ${row.id}`;
      },
    });
  }

  #nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  /** The questions the agent goes on without. */
  #kept(): string[] {
    return this.store.openRows(CONV).flatMap((row) => (keepsWorking(row) ? [row.id] : []));
  }

  step(act: Act): void {
    const stays = act.op === "open_question" || act.op === "open_update" || act.op === "peer_send" || act.op === "ask_in_turn";
    const before = this.#kept();
    this.#step(act);
    if (stays && this.#kept().length !== before.length) this.keptViolation = `${act.op} closed one of ${before}`;
  }

  #step(act: Act): void {
    this.dockEventsThisStep = 0;
    this.resolvedThisStep = 0;

    switch (act.op) {
      case "open_question": {
        const id = this.#nextId("q");
        this.store.open({
          id,
          conversationId: CONV,
          kind: "question",
          payload: {
            callId: id,
            questions: [{ id: `${id}:0`, callId: id, index: 0, question: "Proceed?", kind: "approval", multiSelect: false, options: [] }],
          },
        });
        break;
      }
      case "open_update": {
        const id = this.#nextId("u");
        this.store.open({
          id,
          conversationId: CONV,
          kind: "update",
          expiresAt: this.nowMs + UPDATE_TTL_MS,
          payload: { request: id, from: "aaa", to: "bbb", behind: 2 },
        });
        break;
      }
      case "open_secret": {
        const id = this.#nextId("s");
        this.store.open({
          id,
          conversationId: CONV,
          kind: "secret",
          expiresAt: this.nowMs + SECRET_TTL_MS,
          payload: { id, conversationId: CONV, name: act.name, suggestedScope: "session", existsInKeychain: false, createdAt: this.nowMs },
        });
        break;
      }
      case "ask_meanwhile": {
        const id = this.#nextId("q");
        const before = this.#kept();
        this.store.open({
          id,
          conversationId: CONV,
          kind: "question",
          payload: {
            callId: id,
            questions: [{ id: `${id}:0`, callId: id, index: 0, question: "Which?", kind: "decision", multiSelect: false, options: [] }],
            keepsWorking: true,
          },
        });
        if (this.#kept().length !== before.length + 1) this.keptViolation = `${id} took another's place`;
        break;
      }
      case "owner_chat":
      case "owner_handover": {
        const joins = act.op === "owner_chat" && act.joins === true;
        const kept = this.#kept();
        const beforeIds = new Set(this.store.openRows(CONV).map((r) => r.id));
        const key = this.#nextId("k");
        if (act.accepted) {
          const resolved = applyInputToAttention(this.store, {
            conversationId: CONV,
            commandKey: key,
            origin: "owner",
            intent: act.op === "owner_chat" ? "chat" : "handover",
            ...(joins ? { joinsTurn: true } : {}),
          });
          if (this.#kept().length !== (joins ? kept.length : 0))
            this.keptViolation = `a message that ${joins ? "joined" : "began"} a turn left ${this.#kept()}`;
          if (resolved.length > 0 && this.dockEventsThisStep > 1) this.extraDockEventsOnResolve += 1;
          // Entered the queue while a card waited in the turn: the call must be let go, or the message waits on it.
          if (this.asks.waiting(CONV)) this.inTurnViolation = `owner ${act.op} left ${this.asks.waiting(CONV)} waiting`;
        } else {
          // Not accepted by Pi: must NOT resolve anything (Invariant #9).
          const afterIds = new Set(this.store.openRows(CONV).map((r) => r.id));
          for (const id of beforeIds) {
            if (!afterIds.has(id)) this.failedInputResolvedId = id;
          }
        }
        break;
      }
      case "owner_answer": {
        const openQ = this.store.openRows(CONV).find((r) => r.kind === "question");
        // The card its turn waits on is answered in the turn (`answer_in_turn`), never handed to Pi.
        if (!openQ || openQ.id === this.asks.waiting(CONV)) break;
        const key = this.#nextId(`ans-${act.device}`);
        const claimed = this.store.claimForAnswer(CONV, openQ.id, key);
        if (!claimed.ok) break;
        // Simulate concurrent second device attempting to answer while first holds the claim.
        const secondKey = this.#nextId("ans-race");
        const race = this.store.claimForAnswer(CONV, openQ.id, secondKey);
        if (race.ok) this.illegalQuestionResolution = `concurrent answer accepted for ${openQ.id}`;
        this.dockEventsThisStep = 0;
        if (act.accepted) {
          const resolved = applyInputToAttention(this.store, {
            conversationId: CONV,
            commandKey: key,
            origin: "owner",
            intent: "answer",
            request: openQ.id,
          });
          if (resolved.length !== 1 || this.dockEventsThisStep !== 1) this.extraDockEventsOnResolve += 1;
        } else {
          // Handoff failed: release claim; item MUST remain open (Invariant #9).
          this.store.releaseAnswerClaim(openQ.id, key);
          if (this.store.get(openQ.id)?.resolvedAt !== null) this.failedInputResolvedId = openQ.id;
        }
        break;
      }
      case "peer_send": {
        const openQBefore = this.store.openRows(CONV).find((r) => r.kind === "question" && !keepsWorking(r));
        const wasHeld = openQBefore ? openQBefore.heldFor.includes(act.peer) : false;
        const held = this.bug === BUG ? undefined : this.store.checkPeerHold(CONV, act.peer, false);
        if (held) {
          // Blocked on first attempt: must NOT resolve question.
          if (openQBefore && this.store.get(openQBefore.id)?.resolvedAt !== null) {
            this.illegalQuestionResolution = `held peer resolved ${openQBefore.id}`;
          }
          break;
        }
        const key = this.#nextId("peer");
        if (act.accepted) {
          const resolved =
            this.bug === BUG
              ? this.store.resolveConversation(CONV, "superseded", key, (r) => r.kind === "question" || r.kind === "update")
              : applyInputToAttention(this.store, {
                  conversationId: CONV,
                  commandKey: key,
                  origin: `assistant:${act.peer}`,
                  intent: "peer",
                });
          // Invariant #4: if a question resolved, this peer MUST have been in held_for beforehand.
          for (const r of resolved) {
            if (r.kind === "question" && !wasHeld) {
              this.illegalQuestionResolution = `unheld peer ${act.peer} resolved ${r.id}`;
            }
          }
          if (resolved.length > 0 && this.dockEventsThisStep > 1) this.extraDockEventsOnResolve += 1;
        } else if (openQBefore && this.store.get(openQBefore.id)?.resolvedAt !== null) {
          this.failedInputResolvedId = openQBefore.id;
        }
        break;
      }
      case "bg_attempt": {
        const before = this.#kept();
        if (this.store.hasBlocking(CONV)) {
          // Gate MUST block background delivery while anything the conversation stands still on is open (Invariant #1).
          const status = computeConversationStatus({ running: false, openAttention: this.store.openKinds(CONV) });
          if (status.phase !== "waiting") this.illegalBgDelivery = true;
          break;
        }
        // When idle with no open attention, background source may deliver; even if run, it never resolves attention.
        applyInputToAttention(this.store, {
          conversationId: CONV,
          commandKey: this.#nextId("bg"),
          origin: "system",
          intent: act.intent,
        });
        if (this.#kept().length !== before.length) this.keptViolation = `a background delivery closed one of ${before}`;
        break;
      }
      case "secret_submit": {
        const sec = this.store.findOpenSecret(CONV, undefined, act.name);
        if (!sec) break;
        const resolved = this.store.resolve(sec.id, "answered", this.#nextId("sec-sub"));
        if (resolved && this.dockEventsThisStep !== 1) this.extraDockEventsOnResolve += 1;
        break;
      }
      case "stop_abort": {
        // Stop cancels open question & update, leaves secret untouched.
        const resolved = this.store.resolveConversation(CONV, "cancelled", "stop", (r) => r.kind === "question" || r.kind === "update");
        if (resolved.length > 0 && this.dockEventsThisStep !== 1) this.extraDockEventsOnResolve += 1;
        break;
      }
      case "advance_time": {
        this.nowMs += act.ms;
        const expired = this.store.expireDue();
        if (expired.length > 0 && this.dockEventsThisStep !== 1) this.extraDockEventsOnResolve += 1;
        break;
      }
      case "ask_in_turn": {
        // One card waits at a time: the dialog refuses a second.
        if (this.asks.waiting(CONV)) break;
        const id = this.#nextId("q");
        this.store.open({
          id,
          conversationId: CONV,
          kind: "question",
          payload: { callId: id, questions: [{ id: `${id}:0`, callId: id, index: 0, question: "Which?", kind: "decision", multiSelect: false, options: [] }] },
        });
        void this.asks.wait(CONV, id);
        break;
      }
      case "answer_in_turn": {
        // The `answer` command for the card waiting in the turn (src/conversations.ts): claim, commit, answer the call.
        const id = this.asks.waiting(CONV);
        if (!id) break;
        const key = this.#nextId("ans-in-turn");
        if (!this.store.claimForAnswer(CONV, id, key).ok) break;
        if (this.store.claimForAnswer(CONV, id, this.#nextId("ans-race")).ok) this.inTurnViolation = `second device claimed ${id}`;
        this.store.commitAnswerClaim(id, key);
        if (!this.asks.answer(CONV, id, [])) this.inTurnViolation = `${id} not answered`;
        if (this.asks.answer(CONV, id, [])) this.inTurnViolation = `${id} answered twice`;
        break;
      }
      case "park": {
        const id = this.asks.waiting(CONV);
        this.asks.park();
        if (id && this.store.get(id)?.resolvedAt !== null) this.inTurnViolation = `parking resolved ${id}`;
        break;
      }
      case "pi_exit": {
        this.asks.drop(CONV);
        break;
      }
      case "restart": {
        this.asks.drop(CONV); // the server going down takes its Pi children with it
        // Invariant #3: before restart capture open question & secret IDs; after boot + retireUpdatesOnBoot,
        // question & secret sets must match identically and all update items must be retired, with zero stale claims.
        const beforeQ = this.store
          .openRows(CONV)
          .filter((r) => r.kind === "question")
          .map((r) => r.id);
        const beforeS = this.store
          .openRows(CONV)
          .filter((r) => r.kind === "secret")
          .map((r) => r.id);
        this.store.dispose();
        this.#mountStore();
        this.store.retireUpdatesOnBoot();
        const after = this.store.openRows(CONV);
        const afterQ = after.filter((r) => r.kind === "question").map((r) => r.id);
        const afterS = after.filter((r) => r.kind === "secret").map((r) => r.id);
        const afterU = after.filter((r) => r.kind === "update").map((r) => r.id);
        if (JSON.stringify(beforeQ) !== JSON.stringify(afterQ) || JSON.stringify(beforeS) !== JSON.stringify(afterS) || afterU.length > 0) {
          this.restartMismatch = `Q:${beforeQ}->${afterQ} S:${beforeS}->${afterS} U:${afterU}`;
        }
        if (this.store.openItems(CONV).some((item) => "submitting" in item && item.submitting)) {
          this.stuckClaimAfterRestart = true;
        }
        break;
      }
    }
  }

  snapshot(): Snap {
    const open = this.store.openRows(CONV);
    const waitingCall = this.asks.waiting(CONV);
    // A run waiting on its card is running; the only runs in this model are those.
    const running = waitingCall !== undefined;
    const status = computeConversationStatus({ running, askingInTurn: running, openAttention: this.store.openKinds(CONV) });
    if (waitingCall && !open.some((row) => row.id === waitingCall && row.kind === "question")) this.inTurnViolation = `${waitingCall} waits on a closed card`;
    return {
      openQuestionIds: open.filter((r) => r.kind === "question").map((r) => r.id),
      openUpdateIds: open.filter((r) => r.kind === "update").map((r) => r.id),
      openSecretIds: open.filter((r) => r.kind === "secret").map((r) => r.id),
      statusPhase: status.phase,
      illegalBgDelivery: this.illegalBgDelivery,
      doubleResolvedId: this.doubleResolvedId,
      illegalQuestionResolution: this.illegalQuestionResolution,
      failedInputResolvedId: this.failedInputResolvedId,
      restartMismatch: this.restartMismatch,
      extraDockEventsOnResolve: this.extraDockEventsOnResolve,
      stuckClaimAfterRestart: this.stuckClaimAfterRestart,
      waitingCall,
      inTurnViolation: this.inTurnViolation,
      keptViolation: this.keptViolation,
      blockingAsks: open.filter((r) => r.kind !== "secret" && !keepsWorking(r)).length,
    };
  }
}

const attentionHost = host<AttentionModelApp, Act, void, Snap>({
  open: (ctx) => new AttentionModelApp(ctx.bug),
  act(app, a) {
    app.step(a);
  },
  observe: (app) => app.snapshot(),
  close: (app) => {
    app.asks.drop(CONV);
    app.store.dispose();
  },
});

export default test<Act, { step: number }, { att: typeof attentionHost }>({
  id: "attention",
  description: "AttentionStore invariants: single resolve, restart, peer hold, failed input, and status purity",
  maxSteps: 30,
  bug: BUG,
  hosts: { att: attentionHost },
  state: () => ({ step: 0 }),

  choices(w): Choice<Act>[] {
    const snap = w.snapshots.att;
    const out: Choice<Act>[] = [
      choice<Act>({ op: "open_question" }, 3),
      choice<Act>({ op: "open_update" }, 2),
      choice<Act>({ op: "open_secret", name: "API_KEY" }, 2),
      choice<Act>({ op: "open_secret", name: "DB_PASS" }, 1),
      choice<Act>({ op: "owner_chat", accepted: true }, 2),
      choice<Act>({ op: "owner_chat", accepted: false }, 2),
      choice<Act>({ op: "owner_handover", accepted: true }, 1),
      choice<Act>({ op: "owner_handover", accepted: false }, 1),
      choice<Act>({ op: "peer_send", peer: PEER_A, accepted: true }, 3),
      choice<Act>({ op: "peer_send", peer: PEER_A, accepted: false }, 1),
      choice<Act>({ op: "peer_send", peer: PEER_B, accepted: true }, 2),
      choice<Act>({ op: "bg_attempt", intent: "job" }, 2),
      choice<Act>({ op: "bg_attempt", intent: "pr_follow" }, 1),
      choice<Act>({ op: "bg_attempt", intent: "notes_wake" }, 1),
      choice<Act>({ op: "stop_abort" }, 2),
      choice<Act>({ op: "advance_time", ms: 30 * 60_000 }, 2),
      choice<Act>({ op: "advance_time", ms: 61 * 60_000 }, 2),
      choice<Act>({ op: "advance_time", ms: 25 * 60 * 60_000 }, 1),
      choice<Act>({ op: "restart" }, 2),
      choice<Act>({ op: "ask_in_turn" }, 3),
      choice<Act>({ op: "ask_meanwhile" }, 3),
      choice<Act>({ op: "owner_chat", accepted: true, joins: true }, 2),
      choice<Act>({ op: "pi_exit" }, 1),
    ];
    if (snap.waitingCall) {
      out.push(choice<Act>({ op: "answer_in_turn" }, 3));
      out.push(choice<Act>({ op: "park" }, 2));
    }
    if (snap.openQuestionIds.length > 0) {
      out.push(choice<Act>({ op: "owner_answer", device: "d1", accepted: true }, 3));
      out.push(choice<Act>({ op: "owner_answer", device: "d2", accepted: false }, 2));
    }
    if (snap.openSecretIds.length > 0) {
      out.push(choice<Act>({ op: "secret_submit", name: "API_KEY" }, 3));
      out.push(choice<Act>({ op: "secret_submit", name: "DB_PASS" }, 2));
    }
    return out;
  },

  act(w, a) {
    w.state.step += 1;
    w.hosts.att.send(a);
  },

  check(w) {
    const snap = w.snapshots.att;
    assert(snap.blockingAsks <= 1, "d5-single-question-or-update", "at most one open question/update the conversation stands still on");
    assert(snap.illegalBgDelivery === false, "inv1-bg-blocked-by-attention", "background source delivered while attention open");
    assert(snap.doubleResolvedId === undefined, "inv2-single-resolve", `item resolved more than once: ${snap.doubleResolvedId}`);
    assert(snap.extraDockEventsOnResolve === 0, "inv2-single-dock-event", `extra dock events on resolve: ${snap.extraDockEventsOnResolve}`);
    assert(snap.restartMismatch === undefined, "inv3-restart-persistence", `restart mismatch: ${snap.restartMismatch}`);
    assert(snap.stuckClaimAfterRestart === false, "inv3-no-stuck-claim", "answer claim survived restart");
    assert(snap.illegalQuestionResolution === undefined, "inv4-question-resolution-authority", `illegal resolution: ${snap.illegalQuestionResolution}`);
    assert(snap.failedInputResolvedId === undefined, "inv9-unaccepted-input-no-resolve", `unaccepted input resolved: ${snap.failedInputResolvedId}`);
    assert(snap.inTurnViolation === undefined, "in-turn-ask", `in-turn card: ${snap.inTurnViolation}`);
    assert(snap.keptViolation === undefined, "keep-working-ask", `a question the agent goes on without: ${snap.keptViolation}`);
    const hasAny = snap.openQuestionIds.length + snap.openUpdateIds.length + snap.openSecretIds.length > 0;
    expect(snap.statusPhase, "d17-status-phase").toEqual(hasAny ? "waiting" : "idle");
  },
});
