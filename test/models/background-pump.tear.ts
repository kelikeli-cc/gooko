// Tear model E: Unified BackgroundPump + WakeGate + AttentionStore + per-person session slot cap.
// Exercises real production `BackgroundPump`, `WakeGate`, and `AttentionStore` with two-phase async `/gooko-wake` RPCs,
// real scheduled retry timers (ZERO artificial polling), partial multi-message persistence, and per-step Invariant #11!
//
// Invariants verified:
//   #1  Background sources never deliver while an attention item is open.
//   #5  Every background item is delivered at most once and never lost across Stop, Pi exit, `send_message` error,
//       wake RPC failure, partial batch persistence, server restart, or conversation archival.
//   #10 Per-person active sessions (`starting + running`, including background wakes & concurrent RPC races) <= MAX_SESSION_SLOTS.
//   #11 `startingRun` always exits (to `streaming`, `idle` on `send_message` error / `exit` / `retire`), checked every step.
import { assert, type Choice, choice, host, test } from "@anomaly/tear/mbt";
import { MemoryAttentionBackend } from "../../src/attention/backend.ts";
import { AttentionStore } from "../../src/attention/store.ts";
import { BackgroundPump } from "../../src/background/pump.ts";
import type { BackgroundClaim, BackgroundIntent, BackgroundSource, WakeClaimMessage } from "../../src/background/source.ts";
import { WakeGate } from "../../src/gooko/wake-gate.ts";

export const BUG = "skip-send-message-release";

const USER_ID = "u1";
const MAX_SESSION_SLOTS = 2;
const SESSIONS = ["s1", "s2", "s3"] as const;
const ASSISTANT = "main_u1" as const;
const ALL_CONVS = [ASSISTANT, ...SESSIONS] as const;
type ConvId = (typeof ALL_CONVS)[number];

interface BgItem {
  readonly id: string;
  readonly conv: ConvId;
  readonly intent: BackgroundIntent;
  claimed: boolean;
  delivered: boolean;
  voided: boolean;
  deliveryCount: number;
  /** The tool call whose result carries it (a `job` that ended while a turn ran). */
  call?: string;
}

interface PendingWakeRpc {
  readonly resolve: (ran: boolean) => void;
  readonly reject: (err: Error) => void;
}

interface ConvRuntime {
  archived: boolean;
  streaming: boolean;
  startingRun: boolean;
  bgStarting: boolean;
  compacting: boolean;
  pendingWakeRpc?: PendingWakeRpc;
  pendingPiSend: WakeClaimMessage[];
  persistedEntryIds: Set<string>;
  /** Results of the running turn that carry ended jobs and are not stored yet. */
  unstoredCalls: string[];
  storedCalls: Set<string>;
  /** Stored ones a reply of the model followed. */
  readCalls: Set<string>;
}

class InMemoryBgSource implements BackgroundSource {
  readonly intent: BackgroundIntent;
  readonly #items: BgItem[];
  readonly #isArchived: (id: string) => boolean;
  readonly #read: (item: BgItem) => boolean;

  constructor(intent: BackgroundIntent, items: BgItem[], isArchived: (id: string) => boolean, read: (item: BgItem) => boolean = () => false) {
    this.intent = intent;
    this.#items = items;
    this.#isArchived = isArchived;
    this.#read = read;
  }

  #pending(conversationId: string): BgItem[] {
    if (this.#isArchived(conversationId)) return [];
    return this.#items.filter((it) => it.conv === conversationId && it.intent === this.intent && !it.claimed && !it.delivered && !it.voided);
  }

  pending(conversationId: string): boolean {
    return this.#pending(conversationId).length > 0;
  }

  claim(conversationId: string): BackgroundClaim | undefined {
    const ready = this.#pending(conversationId);
    if (ready.length === 0) return undefined;
    for (const it of ready) {
      it.claimed = true;
      it.call = undefined;
    }
    return {
      intent: this.intent,
      customType: this.intent === "notes_wake" ? "gooko-notes" : this.intent === "job" ? "gooko-job" : "gooko-pr-follow",
      content: `[${this.intent}] ${ready.map((r) => r.id).join(",")}`,
      display: true,
      ids: ready.map((r) => r.id),
    };
  }

  claimForCall(conversationId: string, callId: string): boolean {
    const ready = this.#pending(conversationId);
    for (const it of ready) {
      it.claimed = true;
      it.call = callId;
    }
    return ready.length > 0;
  }

  replyStored(conversationId: string): void {
    const carried = this.#items.filter((it) => it.conv === conversationId && it.intent === this.intent && !it.delivered && this.#read(it));
    this.delivered(
      conversationId,
      carried.map((it) => it.id),
    );
  }

  releaseCalls(conversationId: string): number {
    const lost = this.#items.filter((it) => it.conv === conversationId && it.intent === this.intent && it.claimed && it.call !== undefined);
    for (const it of lost) it.claimed = false;
    return lost.length;
  }

  delivered(conversationId: string, ids: readonly string[]): void {
    const set = new Set(ids);
    for (const it of this.#items) {
      if (it.conv === conversationId && it.intent === this.intent && set.has(it.id)) {
        it.claimed = false;
        it.delivered = true;
        it.deliveryCount += 1;
      }
    }
  }

  release(conversationId: string, ids: readonly string[]): void {
    const set = new Set(ids);
    for (const it of this.#items) {
      if (it.conv === conversationId && it.intent === this.intent && set.has(it.id) && !it.delivered) {
        it.claimed = false;
      }
    }
  }

  pendingConversations(): readonly string[] {
    const out = new Set<string>();
    for (const it of this.#items) {
      if (it.intent === this.intent && !it.claimed && !it.delivered && !it.voided && !this.#isArchived(it.conv)) {
        out.add(it.conv);
      }
    }
    return [...out];
  }
}

export type Act =
  | { op: "emit_bg"; conv: ConvId; intent: BackgroundIntent }
  | { op: "open_attention"; conv: ConvId }
  | { op: "resolve_attention"; conv: ConvId }
  | { op: "owner_start_turn"; conv: ConvId }
  | { op: "finish_wake_rpc"; conv: ConvId; outcome: "ok" | "false" | "reject" }
  | { op: "pi_deliver_or_start"; conv: ConvId; failSendMessage: boolean; persistBeforeSettle: boolean; persistPrefix?: boolean }
  | { op: "tool_result"; conv: ConvId }
  | { op: "store_results"; conv: ConvId }
  | { op: "store_reply"; conv: ConvId; cutOff: boolean }
  | { op: "fire_timer"; conv: ConvId }
  | { op: "agent_settled"; conv: ConvId }
  | { op: "pi_exit"; conv: ConvId }
  | { op: "toggle_compacting"; conv: ConvId }
  | { op: "archive"; conv: ConvId }
  | { op: "restart" }
  | { op: "quiesce_and_drain" };

interface Snap {
  readonly activeSessions: number;
  readonly maxActiveSessionsSeen: number;
  readonly illegalWhileAwaiting: boolean;
  readonly duplicateDeliveryId: string | undefined;
  readonly lostItemId: string | undefined;
  readonly stuckStartingConv: string | undefined;
  readonly singleTurnMultiSourceCoalesced: number;
  readonly pendingWakeConvs: readonly ConvId[];
  readonly pendingPiSendConvs: readonly ConvId[];
  readonly scheduledTimerConvs: readonly ConvId[];
}

interface RefState {
  step: number;
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

class BackgroundPumpModelApp {
  readonly bug: string | undefined;
  readonly attentionBackend = new MemoryAttentionBackend();
  readonly items: BgItem[] = [];
  readonly runtimes = new Map<ConvId, ConvRuntime>();
  readonly scheduledTimers = new Set<ConvId>();

  attention!: AttentionStore;
  gate!: WakeGate;
  pump!: BackgroundPump;

  seq = 0;
  maxActiveSessionsSeen = 0;
  illegalWhileAwaiting = false;
  duplicateDeliveryId: string | undefined;
  lostItemId: string | undefined;
  stuckStartingConv: string | undefined;
  singleTurnMultiSourceCoalesced = 0;

  constructor(bug?: string) {
    this.bug = bug;
    for (const conv of ALL_CONVS) {
      this.runtimes.set(conv, {
        archived: false,
        streaming: false,
        startingRun: false,
        bgStarting: false,
        compacting: false,
        pendingPiSend: [],
        persistedEntryIds: new Set(),
        unstoredCalls: [],
        storedCalls: new Set(),
        readCalls: new Set(),
      });
    }
    this.#mountServer();
  }

  #activeSessionCount(): number {
    let n = 0;
    for (const s of SESSIONS) {
      const rt = this.runtimes.get(s)!;
      if (rt.streaming || rt.startingRun) n += 1;
    }
    return n;
  }

  #recordSlotHighWater(): void {
    const n = this.#activeSessionCount();
    if (n > this.maxActiveSessionsSeen) this.maxActiveSessionsSeen = n;
  }

  #sessionSlotFree(id: string): boolean {
    if (!SESSIONS.includes(id as (typeof SESSIONS)[number])) return true;
    let others = 0;
    for (const s of SESSIONS) {
      if (s === id) continue;
      const rt = this.runtimes.get(s)!;
      if (rt.streaming || rt.startingRun) others += 1;
    }
    return others < MAX_SESSION_SLOTS;
  }

  #mountServer(): void {
    this.scheduledTimers.clear();
    this.attention = new AttentionStore(this.attentionBackend, { scheduleTimer: false });
    this.attention.setCallbacks({
      onUnblocked: (id) => this.pump.poke(id),
    });
    this.gate = new WakeGate({
      isArchived: (id) => this.runtimes.get(id as ConvId)?.archived ?? true,
      awaitingOwnerInput: (id) => this.attention.hasBlocking(id),
      isRunning: (id) => {
        const rt = this.runtimes.get(id as ConvId);
        return Boolean(rt?.streaming || rt?.startingRun);
      },
      sessionSlotFree: (id) => this.#sessionSlotFree(id),
      isBusy: (id) => {
        const rt = this.runtimes.get(id as ConvId);
        return Boolean(rt && (rt.streaming || rt.startingRun || rt.compacting || rt.archived));
      },
    });
    this.pump = new BackgroundPump({
      gate: this.gate,
      isBusyForClaim: (id) => {
        const rt = this.runtimes.get(id as ConvId);
        return Boolean(rt && (rt.streaming || rt.startingRun || rt.compacting || rt.archived));
      },
      beginBackgroundRun: (id) => {
        const rt = this.runtimes.get(id as ConvId);
        if (!rt || rt.archived || rt.streaming || rt.startingRun || rt.compacting) return false;
        if (!this.#sessionSlotFree(id)) return false;
        rt.startingRun = true;
        rt.bgStarting = true;
        this.#recordSlotHighWater();
        return true;
      },
      cancelBackgroundRunIfStarting: (id) => {
        const rt = this.runtimes.get(id as ConvId);
        if (!rt?.bgStarting || !rt.startingRun || rt.streaming) return;
        rt.startingRun = false;
        rt.bgStarting = false;
        if (SESSIONS.includes(id as (typeof SESSIONS)[number])) this.pump.slotFreed(USER_ID, id);
      },
      recordCommand: () => undefined,
      // Two-phase async RPC: pauses until `finish_wake_rpc` executes, allowing real interleavings while `#waking`!
      wakePi: (id) =>
        new Promise<boolean>((resolve, reject) => {
          const rt = this.runtimes.get(id as ConvId);
          if (!rt || rt.archived) {
            resolve(false);
            return;
          }
          rt.pendingWakeRpc = { resolve, reject };
        }),
      sessionOwnerOf: (id) => (SESSIONS.includes(id as (typeof SESSIONS)[number]) ? USER_ID : undefined),
      isStopped: () => false,
      scheduleTimers: false,
      onScheduleTimer: (id) => this.scheduledTimers.add(id as ConvId),
      onClearTimer: (id) => this.scheduledTimers.delete(id as ConvId),
      nextCommandKey: (intent) => `bg-${intent}-${++this.seq}`,
    });
    const isArchived = (id: string) => this.runtimes.get(id as ConvId)?.archived ?? true;
    this.pump
      .register(new InMemoryBgSource("notes_wake", this.items, isArchived))
      .register(this.#jobs(isArchived))
      .register(new InMemoryBgSource("pr_follow", this.items, isArchived));
  }

  jobs!: InMemoryBgSource;
  #jobs(isArchived: (id: string) => boolean): InMemoryBgSource {
    this.jobs = new InMemoryBgSource("job", this.items, isArchived, (it) => it.call !== undefined && this.runtimes.get(it.conv)!.readCalls.has(it.call));
    return this.jobs;
  }

  #checkPerStepInvariants(): void {
    for (const item of this.items) {
      if (item.deliveryCount > 1) this.duplicateDeliveryId = item.id;
    }
    for (const conv of ALL_CONVS) {
      const rt = this.runtimes.get(conv)!;
      if (rt.startingRun && !rt.streaming && rt.pendingPiSend.length === 0 && !rt.pendingWakeRpc) {
        this.stuckStartingConv = conv;
      }
    }
    this.#recordSlotHighWater();
  }

  async step(act: Act): Promise<void> {
    switch (act.op) {
      case "emit_bg": {
        const rt = this.runtimes.get(act.conv)!;
        if (rt.archived) return;
        if (act.intent === "notes_wake" && act.conv !== ASSISTANT) return;
        if (act.intent === "pr_follow" && act.conv === ASSISTANT) return;
        this.items.push({
          id: `item-${++this.seq}`,
          conv: act.conv,
          intent: act.intent,
          claimed: false,
          delivered: false,
          voided: false,
          deliveryCount: 0,
        });
        this.pump.poke(act.conv);
        break;
      }

      case "open_attention": {
        const rt = this.runtimes.get(act.conv)!;
        if (rt.archived) return;
        const id = `q-${++this.seq}`;
        this.attention.open({
          id,
          conversationId: act.conv,
          kind: "question",
          payload: {
            callId: id,
            questions: [{ id: `${id}:0`, callId: id, index: 0, question: "Ok?", kind: "approval", multiSelect: false, options: [] }],
          },
        });
        break;
      }

      case "resolve_attention": {
        this.attention.resolveConversation(act.conv, "answered", `ans-${++this.seq}`);
        break;
      }

      case "owner_start_turn": {
        const rt = this.runtimes.get(act.conv)!;
        if (rt.archived || rt.streaming || rt.startingRun || rt.compacting) return;
        if (!this.#sessionSlotFree(act.conv)) return;
        rt.streaming = true;
        this.#recordSlotHighWater();
        break;
      }

      case "finish_wake_rpc": {
        const rt = this.runtimes.get(act.conv)!;
        const rpc = rt.pendingWakeRpc;
        if (!rpc) return;
        rt.pendingWakeRpc = undefined;
        if (act.outcome === "reject") {
          rpc.reject(new Error("rpc disconnected"));
          await flushMicrotasks();
          break;
        }
        if (act.outcome === "false" || rt.archived) {
          rpc.resolve(false);
          await flushMicrotasks();
          break;
        }
        const piIdle = !rt.streaming && !rt.compacting;
        const claimed = this.pump.handleWakeClaim(act.conv, piIdle);
        if (claimed.messages.length > 0) {
          if (this.attention.hasOpen(act.conv)) this.illegalWhileAwaiting = true;
          if (claimed.messages.length > 1) this.singleTurnMultiSourceCoalesced += 1;
          rt.pendingPiSend.push(...claimed.messages);
        }
        rpc.resolve(true);
        await flushMicrotasks();
        break;
      }

      case "pi_deliver_or_start": {
        const rt = this.runtimes.get(act.conv)!;
        if (rt.pendingPiSend.length === 0) return;
        const batch = rt.pendingPiSend.splice(0);
        if (act.failSendMessage) {
          // Multi-message prefix (`triggerTurn: false`) may already persist before the last message fails `_prepareRun`!
          if (act.persistPrefix && batch.length > 1) {
            const prefix = batch.slice(0, -1);
            for (const msg of prefix) {
              for (const id of (msg.details.deliveryIds as string[]) ?? []) rt.persistedEntryIds.add(id);
            }
            this.pump.onEntriesPersisted(
              act.conv,
              prefix.map((msg) => ({ type: "custom_message", customType: msg.customType, details: msg.details })),
            );
          }
          if (this.bug !== BUG) {
            this.pump.releaseUnpersisted(act.conv, "send_message_error");
          }
          break;
        }
        rt.startingRun = false;
        rt.bgStarting = false;
        rt.streaming = true;
        this.#recordSlotHighWater();
        if (act.persistBeforeSettle) {
          const entries = batch.map((msg) => ({ type: "custom_message", customType: msg.customType, details: msg.details }));
          for (const msg of batch) {
            for (const id of (msg.details.deliveryIds as string[]) ?? []) rt.persistedEntryIds.add(id);
          }
          this.pump.onEntriesPersisted(act.conv, entries);
        }
        break;
      }

      case "tool_result": {
        const rt = this.runtimes.get(act.conv)!;
        if (!rt.streaming || rt.archived) return;
        const call = `call-${++this.seq}`;
        if (this.jobs.claimForCall(act.conv, call)) rt.unstoredCalls.push(call);
        break;
      }

      case "store_results": {
        const rt = this.runtimes.get(act.conv)!;
        for (const call of rt.unstoredCalls.splice(0)) {
          rt.storedCalls.add(call);
          this.pump.onEntriesPersisted(act.conv, [{ type: "message", message: { role: "toolResult", toolCallId: call } }]);
        }
        break;
      }

      case "store_reply": {
        const rt = this.runtimes.get(act.conv)!;
        if (!rt.streaming || rt.unstoredCalls.length > 0) return; // entries are stored in order
        if (!act.cutOff) for (const call of rt.storedCalls) rt.readCalls.add(call);
        this.pump.onEntriesPersisted(act.conv, [{ type: "message", message: { role: "assistant", stopReason: act.cutOff ? "aborted" : "stop" } }]);
        break;
      }

      case "fire_timer": {
        if (!this.scheduledTimers.delete(act.conv)) return;
        this.pump.poke(act.conv);
        break;
      }

      case "agent_settled": {
        const rt = this.runtimes.get(act.conv)!;
        if (!rt.streaming) return;
        rt.streaming = false;
        rt.unstoredCalls = []; // a stopped turn can leave results that are never stored, or stored and never read
        this.pump.releaseUnpersisted(act.conv, "settled");
        if (SESSIONS.includes(act.conv as (typeof SESSIONS)[number])) this.pump.slotFreed(USER_ID);
        this.pump.poke(act.conv);
        break;
      }

      case "pi_exit": {
        const rt = this.runtimes.get(act.conv)!;
        if (!rt.streaming && !rt.startingRun && rt.pendingPiSend.length === 0 && !rt.pendingWakeRpc) return;
        const rpc = rt.pendingWakeRpc;
        rt.pendingWakeRpc = undefined;
        const ranTurn = rt.streaming;
        rt.streaming = false;
        rt.startingRun = false;
        rt.bgStarting = false;
        rt.pendingPiSend = [];
        rt.unstoredCalls = [];
        this.pump.releaseUnpersisted(act.conv, "exit");
        if (rpc) {
          rpc.resolve(false);
          await flushMicrotasks();
        }
        if (SESSIONS.includes(act.conv as (typeof SESSIONS)[number])) this.pump.slotFreed(USER_ID);
        if (ranTurn) this.pump.poke(act.conv); // a turn cut off settles too (`onExit` in src/conversations.ts)
        break;
      }

      case "toggle_compacting": {
        const rt = this.runtimes.get(act.conv)!;
        if (rt.archived) return;
        rt.compacting = !rt.compacting;
        if (!rt.compacting) this.pump.poke(act.conv);
        break;
      }

      case "archive": {
        const rt = this.runtimes.get(act.conv)!;
        if (rt.archived) return;
        const rpc = rt.pendingWakeRpc;
        rt.pendingWakeRpc = undefined;
        rt.archived = true;
        rt.streaming = false;
        rt.startingRun = false;
        rt.bgStarting = false;
        rt.compacting = false;
        rt.pendingPiSend = [];
        rt.unstoredCalls = [];
        this.attention.resolveConversation(act.conv, "retired", "retire");
        this.pump.cancel(act.conv);
        if (rpc) {
          rpc.resolve(false);
          await flushMicrotasks();
        }
        for (const item of this.items) {
          if (item.conv === act.conv && !item.delivered) {
            item.claimed = false;
            item.voided = true;
          }
        }
        if (SESSIONS.includes(act.conv as (typeof SESSIONS)[number])) this.pump.slotFreed(USER_ID);
        break;
      }

      case "restart": {
        this.pump.dispose();
        for (const [conv, rt] of this.runtimes) {
          rt.pendingWakeRpc = undefined;
          rt.streaming = false;
          rt.startingRun = false;
          rt.bgStarting = false;
          rt.compacting = false;
          rt.pendingPiSend = [];
          rt.unstoredCalls = [];
          for (const item of this.items) {
            if (item.conv !== conv || !item.claimed) continue;
            if (rt.persistedEntryIds.has(item.id) || (item.call !== undefined && rt.readCalls.has(item.call))) {
              item.claimed = false;
              if (!item.delivered) {
                item.delivered = true;
                item.deliveryCount += 1;
              }
            } else {
              item.claimed = false;
            }
          }
        }
        this.#mountServer();
        this.pump.pokeAllPending();
        break;
      }

      case "quiesce_and_drain": {
        // Resolve open attention & finish compaction, then drive ONLY real in-flight RPCs, Pi sends, turns, and
        // genuinely scheduled timers (NEVER artificial `pokeAllPending`!) so stranding bugs are genuinely caught!
        for (const conv of ALL_CONVS) {
          const rt = this.runtimes.get(conv)!;
          if (rt.archived) continue;
          if (rt.compacting) {
            rt.compacting = false;
            this.pump.poke(conv);
          }
          this.attention.resolveConversation(conv, "answered", `drain-${++this.seq}`);
        }
        for (let round = 0; round < 30; round += 1) {
          let progressed = false;
          for (const conv of ALL_CONVS) {
            const rt = this.runtimes.get(conv)!;
            if (rt.pendingWakeRpc) {
              await this.step({ op: "finish_wake_rpc", conv, outcome: "ok" });
              progressed = true;
            }
            if (rt.pendingPiSend.length > 0) {
              await this.step({ op: "pi_deliver_or_start", conv, failSendMessage: false, persistBeforeSettle: true });
              progressed = true;
            }
            if (rt.streaming) {
              await this.step({ op: "agent_settled", conv });
              progressed = true;
            }
            if (this.scheduledTimers.has(conv)) {
              await this.step({ op: "fire_timer", conv });
              progressed = true;
            }
          }
          if (!progressed) break;
        }
        for (const item of this.items) {
          if (!item.voided && !item.delivered) this.lostItemId = item.id;
        }
        break;
      }
    }

    this.#checkPerStepInvariants();
  }

  snapshot(): Snap {
    return {
      activeSessions: this.#activeSessionCount(),
      maxActiveSessionsSeen: this.maxActiveSessionsSeen,
      illegalWhileAwaiting: this.illegalWhileAwaiting,
      duplicateDeliveryId: this.duplicateDeliveryId,
      lostItemId: this.lostItemId,
      stuckStartingConv: this.stuckStartingConv,
      singleTurnMultiSourceCoalesced: this.singleTurnMultiSourceCoalesced,
      pendingWakeConvs: ALL_CONVS.filter((c) => this.runtimes.get(c)?.pendingWakeRpc !== undefined),
      pendingPiSendConvs: ALL_CONVS.filter((c) => (this.runtimes.get(c)?.pendingPiSend.length ?? 0) > 0),
      scheduledTimerConvs: ALL_CONVS.filter((c) => this.scheduledTimers.has(c)),
    };
  }
}

const bgHost = host<BackgroundPumpModelApp, Act, void, Snap>({
  open: (ctx) => new BackgroundPumpModelApp(ctx.bug),
  async act(app, a) {
    await app.step(a);
  },
  observe: (app) => app.snapshot(),
  close: (app) => {
    app.pump.dispose();
    app.attention.dispose();
  },
});

export default test<Act, RefState, { bg: typeof bgHost }>({
  id: "background-pump",
  description: "BackgroundPump delivery, async wake races, session slot cap, 4 release events, and real timer liveness",
  maxSteps: 35,
  bug: BUG,
  hosts: { bg: bgHost },
  state: () => ({ step: 0 }),

  choices(w): Choice<Act>[] {
    if (w.state.step === 34) {
      return [choice<Act>({ op: "quiesce_and_drain" }, 1)];
    }
    const snap = w.snapshots.bg;
    const out: Choice<Act>[] = [choice<Act>({ op: "restart" }, 2)];
    for (const conv of snap.pendingWakeConvs) {
      out.push(choice<Act>({ op: "finish_wake_rpc", conv, outcome: "ok" }, 5));
      out.push(choice<Act>({ op: "finish_wake_rpc", conv, outcome: "false" }, 1));
      out.push(choice<Act>({ op: "finish_wake_rpc", conv, outcome: "reject" }, 1));
    }
    for (const conv of snap.pendingPiSendConvs) {
      out.push(choice<Act>({ op: "pi_deliver_or_start", conv, failSendMessage: false, persistBeforeSettle: true }, 5));
      out.push(choice<Act>({ op: "pi_deliver_or_start", conv, failSendMessage: false, persistBeforeSettle: false }, 2));
      out.push(choice<Act>({ op: "pi_deliver_or_start", conv, failSendMessage: true, persistBeforeSettle: false, persistPrefix: false }, 2));
      out.push(choice<Act>({ op: "pi_deliver_or_start", conv, failSendMessage: true, persistBeforeSettle: false, persistPrefix: true }, 2));
    }
    for (const conv of snap.scheduledTimerConvs) {
      out.push(choice<Act>({ op: "fire_timer", conv }, 4));
    }
    for (const conv of ALL_CONVS) {
      if (conv === ASSISTANT) {
        out.push(choice<Act>({ op: "emit_bg", conv, intent: "notes_wake" }, 3));
        out.push(choice<Act>({ op: "emit_bg", conv, intent: "job" }, 2));
      } else {
        out.push(choice<Act>({ op: "emit_bg", conv, intent: "job" }, 3));
        out.push(choice<Act>({ op: "emit_bg", conv, intent: "pr_follow" }, 3));
      }
      out.push(choice<Act>({ op: "open_attention", conv }, 2));
      out.push(choice<Act>({ op: "resolve_attention", conv }, 3));
      out.push(choice<Act>({ op: "owner_start_turn", conv }, 2));
      out.push(choice<Act>({ op: "tool_result", conv }, 4));
      out.push(choice<Act>({ op: "store_results", conv }, 3));
      out.push(choice<Act>({ op: "store_reply", conv, cutOff: false }, 3));
      out.push(choice<Act>({ op: "store_reply", conv, cutOff: true }, 1));
      out.push(choice<Act>({ op: "agent_settled", conv }, 4));
      out.push(choice<Act>({ op: "pi_exit", conv }, 2));
      out.push(choice<Act>({ op: "toggle_compacting", conv }, 1));
      if (conv !== ASSISTANT && w.state.step >= 20) {
        out.push(choice<Act>({ op: "archive", conv }, 1));
      }
    }
    return out;
  },

  async act(w, a) {
    w.state.step += 1;
    await w.hosts.bg.send(a);
  },

  check(w) {
    const snap = w.snapshots.bg;
    assert(!snap.illegalWhileAwaiting, "inv1-no-bg-while-awaiting", "background source claimed while attention was open");
    assert(snap.duplicateDeliveryId === undefined, "inv5-no-duplicate-delivery", `item ${snap.duplicateDeliveryId} delivered more than once`);
    assert(snap.lostItemId === undefined, "inv5-no-lost-item", `item ${snap.lostItemId} lost after drain`);
    assert(
      snap.maxActiveSessionsSeen <= MAX_SESSION_SLOTS,
      "inv10-session-slot-cap",
      `active sessions ${snap.maxActiveSessionsSeen} exceeded cap ${MAX_SESSION_SLOTS}`,
    );
    assert(snap.stuckStartingConv === undefined, "inv11-starting-always-exits", `conversation ${snap.stuckStartingConv} stuck in starting`);
  },
});
