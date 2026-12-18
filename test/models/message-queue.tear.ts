// Tear model C: Concurrent steer/followUp queue coordination (src/conversation-queue.ts + Store).
// Uses TaskHostScheduler and concurrency: 2 to interleave Stop / Pi-idle / edits / reorders mid-executeQueueMutation.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskHostScheduler } from "@anomaly/tear/host";
import { assert, type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";
import {
  buildTrackedQueuedItem,
  executeQueueMutation,
  type QueueMutation,
  type QueuePiLike,
  reconcileQueueWithPi,
  type TrackedQueuedItem,
  toPublicQueue,
} from "../../src/conversation-queue.ts";
import { gookoHome, prepareHome } from "../../src/home.ts";
import type { QueueMode } from "../../src/protocol.ts";
import { Store } from "../../src/store.ts";

export const BUG = "ignore-stop-during-reenqueue";
const CONV = "q-conv";

export type Act =
  | { op: "enqueue"; mode: QueueMode; text: string; fromPerson: boolean }
  | { op: "edit"; index: number; text: string }
  | { op: "delete"; index: number }
  | { op: "steer_now"; index: number }
  | { op: "reorder_reverse" }
  | { op: "clear_all"; keepSteer: boolean }
  | { op: "stop" }
  | { op: "pi_consume_one" }
  | { op: "pi_go_idle" };

interface Snap {
  readonly running: boolean;
  readonly piSteering: readonly string[];
  readonly piFollowUp: readonly string[];
  readonly trackedModes: readonly QueueMode[];
  readonly trackedTexts: readonly string[];
  readonly trackedIds: readonly string[];
  readonly publicModes: readonly QueueMode[];
  readonly stopEpoch: number;
  readonly lastStopDroppedNonPerson: boolean;
  readonly emptyExpectedAfterStop: boolean;
}

interface RefState {
  nextCmd: number;
  stopTriggeredDuringMutation: boolean;
}

class QueueModelApp {
  readonly dir: string;
  readonly home: ReturnType<typeof gookoHome>;
  readonly store: Store;
  readonly sched = new TaskHostScheduler();
  readonly bug: string | undefined;

  piRunning = true;
  piSteering: string[] = [];
  piFollowUp: string[] = [];
  tracked: TrackedQueuedItem[] = [];
  stopEpoch = 0;
  lastStopDroppedNonPerson = false;
  nextId = 0;
  opSeq = 0;
  lastStopOp = 0;
  lastEnqueueOp = 0;
  dispatch: Promise<unknown> = Promise.resolve();

  constructor(bug?: string) {
    this.bug = bug;
    this.dir = mkdtempSync(join(tmpdir(), "gooko-tear-queue-"));
    this.home = gookoHome({ GOOKO_HOME: this.dir });
    prepareHome(this.home);
    this.store = new Store(join(this.dir, "app.sqlite"));
    const owner = this.store.accounts.owner().id;
    this.store.upsertConversation({ id: CONV, kind: "main", cwd: this.dir, title: "Q", userId: owner, ownerConversation: CONV });
  }

  #piAdapter(): QueuePiLike {
    return {
      get running() {
        return true;
      },
      call: async <T = unknown>(command: { type: string; message?: string; streamingBehavior?: string }): Promise<T> => {
        if (command.type === "clear_queue") {
          const data = { steering: [...this.piSteering], followUp: [...this.piFollowUp] };
          this.piSteering = [];
          this.piFollowUp = [];
          await this.sched.defer("pi:clear_queue", () => undefined);
          return data as T;
        }
        if (command.type === "prompt") {
          let disposition = "queued";
          if (!this.piRunning) {
            this.piRunning = true;
            disposition = "started";
          } else if (command.streamingBehavior === "steer") {
            this.piSteering.push(command.message ?? "");
          } else {
            this.piFollowUp.push(command.message ?? "");
          }
          await this.sched.defer("pi:prompt", () => undefined);
          return { disposition } as T;
        }
        return {} as T;
      },
    };
  }

  enqueue(mode: QueueMode, text: string, fromPerson: boolean): Promise<{ readonly ok: true }> {
    const job = this.dispatch.then(() => {
      this.lastEnqueueOp = ++this.opSeq;
      const key = `cmd-${++this.nextId}`;
      this.store.recordCommand(key, CONV, { type: mode, message: text });
      this.store.setCommandState(key, "delivered");
      const item = buildTrackedQueuedItem({
        id: `q-${this.nextId}`,
        commandKey: key,
        mode,
        rawMessage: text,
        originalMessage: text,
        fromPerson,
        createdAt: this.nextId,
      });
      if (mode === "steer") this.piSteering.push(text);
      else this.piFollowUp.push(text);
      this.tracked = reconcileQueueWithPi(this.tracked, this.piSteering, this.piFollowUp, item);
      return { ok: true as const };
    });
    this.dispatch = job.catch(() => undefined);
    return job;
  }

  mutate(mutation: QueueMutation): Promise<{ readonly alreadySent: boolean }> {
    const epoch = this.stopEpoch;
    const job = this.dispatch.then(async () => {
      if (this.stopEpoch !== epoch && this.bug !== BUG) return { alreadySent: true };
      const res = await executeQueueMutation({
        home: this.home,
        store: this.store,
        pi: this.#piAdapter(),
        conversationId: CONV,
        trackedItems: this.tracked,
        mutation,
        stopped: () => (this.bug === BUG ? false : this.stopEpoch !== epoch),
      });
      // Only apply result if Stop did not supersede the whole queue.
      if (this.stopEpoch === epoch || this.bug === BUG) {
        this.tracked = res.queuedItems;
      }
      return { alreadySent: res.alreadySent };
    });
    this.dispatch = job.catch(() => undefined);
    return job;
  }

  stop(): { readonly droppedCount: number } {
    this.lastStopOp = ++this.opSeq;
    this.stopEpoch += 1;
    const dropped = this.tracked.filter((i) => i.fromPerson);
    this.lastStopDroppedNonPerson = dropped.some((i) => !i.fromPerson);
    this.store.cancelQueued(
      CONV,
      this.tracked.map((i) => i.rawMessage),
      this.tracked.map((i) => i.commandKey).filter(Boolean),
    );
    this.piSteering = [];
    this.piFollowUp = [];
    this.tracked = [];
    return { droppedCount: dropped.length };
  }

  piConsumeOne(): void {
    if (this.piSteering.length > 0) this.piSteering.shift();
    else if (this.piFollowUp.length > 0) this.piFollowUp.shift();
    this.tracked = reconcileQueueWithPi(this.tracked, this.piSteering, this.piFollowUp);
  }

  piGoIdle(): void {
    this.piRunning = false;
  }

  snapshot(): Snap {
    const pub = toPublicQueue(this.tracked);
    return {
      running: this.piRunning,
      piSteering: [...this.piSteering],
      piFollowUp: [...this.piFollowUp],
      trackedModes: this.tracked.map((i) => i.mode),
      trackedTexts: this.tracked.map((i) => i.text),
      trackedIds: this.tracked.map((i) => i.id),
      publicModes: pub.map((i) => i.mode),
      stopEpoch: this.stopEpoch,
      lastStopDroppedNonPerson: this.lastStopDroppedNonPerson,
      emptyExpectedAfterStop: this.lastStopOp > this.lastEnqueueOp,
    };
  }

  close(): void {
    this.store.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

function runQueueAction(app: QueueModelApp, a: Act): Promise<unknown> {
  switch (a.op) {
    case "enqueue":
      return app.enqueue(a.mode, a.text, a.fromPerson);
    case "edit": {
      const target = app.tracked[a.index];
      if (!target) return Promise.resolve({ alreadySent: true });
      return app.mutate({ action: "edit", itemId: target.id, text: a.text });
    }
    case "delete": {
      const target = app.tracked[a.index];
      if (!target) return Promise.resolve({ alreadySent: true });
      return app.mutate({ action: "delete", itemId: target.id });
    }
    case "steer_now": {
      const target = app.tracked[a.index];
      if (!target) return Promise.resolve({ alreadySent: true });
      return app.mutate({ action: "steer_now", itemId: target.id });
    }
    case "reorder_reverse": {
      const ids = app.tracked
        .filter((i) => i.mode === "follow_up")
        .map((i) => i.id)
        .reverse();
      return app.mutate({ action: "reorder", itemIds: ids });
    }
    case "clear_all":
      return app.mutate({ action: "clear_all", keepSteer: a.keepSteer });
    case "stop":
      return app.sched.defer("user:stop", () => app.stop());
    case "pi_consume_one":
      app.piConsumeOne();
      return Promise.resolve({ ok: true });
    case "pi_go_idle":
      app.piGoIdle();
      return Promise.resolve({ ok: true });
  }
}

const queueHost = host<QueueModelApp, Act, unknown, Snap>({
  open: (ctx) => new QueueModelApp(ctx.bug),
  act(app, a) {
    return app.sched.run(() => runQueueAction(app, a));
  },
  round(app, actions) {
    return app.sched.run(() => Promise.all(actions.map((a) => runQueueAction(app, a))));
  },
  observe: (app) => app.snapshot(),
  scheduler: (app) => app.sched,
  close: (app) => app.close(),
});

export default test<Act, RefState, { queue: typeof queueHost }>({
  id: "message-queue",
  description: "steer/followUp ordering, edit/reorder preservation, Pi idle race, and Stop cancellation",
  maxSteps: 10,
  concurrency: 2,
  bug: BUG,
  hosts: { queue: queueHost },
  state: () => ({ nextCmd: 1, stopTriggeredDuringMutation: false }),

  choices(w): Choice<Act>[] {
    const snap = w.snapshots.queue;
    const out: Choice<Act>[] = [
      choice<Act>({ op: "enqueue", mode: "follow_up", text: "dup-msg", fromPerson: true }, 3),
      choice<Act>({ op: "enqueue", mode: "steer", text: `s-${w.state.nextCmd}`, fromPerson: true }, 2),
      choice<Act>({ op: "enqueue", mode: "follow_up", text: `r-${w.state.nextCmd}`, fromPerson: false }, 2),
      choice<Act>({ op: "stop" }, 2),
      choice<Act>({ op: "pi_go_idle" }, 1),
    ];
    if (snap.trackedIds.length > 0) {
      out.push(choice<Act>({ op: "edit", index: 0, text: `edited-${w.state.nextCmd}` }, 2));
      out.push(choice<Act>({ op: "edit", index: 0, text: "   " }, 1));
      out.push(choice<Act>({ op: "delete", index: 0 }, 2));
      out.push(choice<Act>({ op: "steer_now", index: snap.trackedIds.length - 1 }, 2));
      out.push(choice<Act>({ op: "reorder_reverse" }, 2));
      out.push(choice<Act>({ op: "clear_all", keepSteer: true }, 1));
      out.push(choice<Act>({ op: "clear_all", keepSteer: false }, 1));
      out.push(choice<Act>({ op: "pi_consume_one" }, 2));
    }
    return out;
  },

  act(w, a) {
    if (a.op === "enqueue" || a.op === "edit") w.state.nextCmd += 1;
    w.hosts.queue.send(a);
  },

  check(w) {
    const snap = w.snapshots.queue;
    // 1. All steer items strictly precede all follow_up items.
    let seenFollowUp = false;
    for (const mode of snap.publicModes) {
      if (mode === "follow_up") seenFollowUp = true;
      assert(!(seenFollowUp && mode === "steer"), "steer-always-before-follow-up", `modes out of order: ${snap.publicModes.join(",")}`);
    }
    // 2. Tracked queue and Pi string queues must stay in parity at quiet.
    const expectedRaw = [...snap.piSteering, ...snap.piFollowUp];
    expect(snap.trackedTexts, "tracked-and-pi-queue-parity").toEqual(expectedRaw);
    expect(snap.trackedIds.length, "unique-queue-ids").toEqual(new Set(snap.trackedIds).size);
    // 3. Stop never returns non-person items, and never lets an in-flight mutation resurrect cleared items.
    assert(!snap.lastStopDroppedNonPerson, "stop-returns-only-person-items", "Stop returned non-person queued item");
    if (snap.emptyExpectedAfterStop) {
      assert(
        snap.piSteering.length === 0 && snap.piFollowUp.length === 0 && snap.trackedIds.length === 0,
        "stop-never-resurrects-items",
        `in-flight mutation resurrected items after Stop: pi=${[...snap.piSteering, ...snap.piFollowUp].join(",")}`,
      );
    }
  },
});
