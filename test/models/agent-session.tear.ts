// Tear model: what a conversation of an agent is doing (src/agent/session.ts, src/agent/phase.ts), with the real store
// and real extensions. The person writes, stops, compacts and answers a question while an extension sends notes and
// asks for compactions of its own, and the model answers whenever it likes. The server's side is as it sends: one
// message at a time, the next once it is known what became of the last.
import { TaskHostScheduler } from "@anomaly/tear/host";
import { assert, type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Disposition, QueueMode } from "../../src/agent/channel.ts";
import { agentLab, askTool, type Reply, waits } from "../fixtures/agent-lab.ts";

/** The person's Stop leaves what waits where it is, though nobody will take it. */
export const BUG = "stop-forgets-what-waits";

type Act =
  | { op: "write"; mode: QueueMode }
  /** The model answers its oldest request: with a text, a question to the person, a failure, or one that leaves no room. */
  | { op: "model"; answers: "text" | "asks" | "fails" | "fills" }
  | { op: "answer" }
  | { op: "stop" }
  | { op: "compact" }
  | { op: "extension_note"; triggerTurn: boolean }
  | { op: "extension_says" }
  | { op: "extension_compacts" };

interface Snap {
  readonly isStreaming: boolean;
  readonly isCompacting: boolean;
  readonly restsOn: string | undefined;
  readonly waiting: number;
  readonly leftWaiting: boolean;
  /** Stops that are not over. */
  readonly stopping: number;
  /** Requests the model has not answered: for a turn, and for a summary. */
  readonly turns: number;
  readonly summaries: number;
  /** The most of each there were at one time. */
  readonly mostTurns: number;
  /** Compactions said to have begun and not to have ended, and the most of them at one time. */
  readonly compactions: number;
  readonly mostCompactions: number;
  /** Written messages that are not in exactly one place: in the conversation, waiting, or given back. */
  readonly misplaced: readonly string[];
  readonly problems: readonly string[];
}

type Lab = Awaited<ReturnType<typeof agentLab>>;
interface Request {
  readonly isSummary: boolean;
  answer(reply: Reply): void;
}

const isSummary = (words: string) => words.includes("The messages above are ");

class SessionApp {
  readonly sched = new TaskHostScheduler();
  readonly #bug: boolean;
  #lab!: Lab;
  #api!: ExtensionAPI;
  #ctx!: ExtensionContext;
  readonly #requests: Request[] = [];
  #mostTurns = 0;
  /** What the person wrote, and what each was told became of it. */
  readonly #written = new Map<string, Disposition | "withdrawn" | undefined>();
  readonly #problems: string[] = [];
  /** An extension's compaction ended the turn it was asked for in: what waits there is the next turn's. */
  #leftWaiting = false;
  readonly #stops = new Set<Promise<void>>();
  #isClosing = false;
  #dispatch: Promise<unknown> = Promise.resolve();

  constructor(bug?: string) {
    this.#bug = bug === BUG;
  }

  async open(): Promise<this> {
    // Each of these is a moment at which something else may come first.
    const pause = (label: string) => async () => {
      if (!this.#isClosing) await this.sched.defer(label, () => undefined);
    };
    this.#lab = await agentLab({
      settings: { compaction: { enabled: true, reserveTokens: 16_000, keepRecentTokens: 20 } },
      replies: (messages, stop) => this.#asked(JSON.stringify(messages.at(-1)), stop),
      onProblem: (error) => this.#problems.push(String(error)),
      onExtensionError: (error) => this.#refused(error),
      extension: (pi) => {
        this.#api = pi;
        pi.on("session_start", (_event, ctx) => {
          this.#ctx = ctx;
        });
        pi.on("input", pause("extension:input"));
        pi.on("before_agent_start", pause("extension:start"));
        pi.on("session_before_compact", pause("extension:compact"));
        pi.on("agent_end", pause("extension:end"));
        pi.on("agent_settled", pause("extension:settled"));
        askTool(async () => waits("no answer yet"))(pi);
      },
    });
    return this;
  }

  /** It is answered when the test says so, or stopped. */
  #asked(last: string, stop: AbortSignal | undefined): Promise<Reply> {
    const over = Promise.withResolvers<Reply>();
    const request: Request = {
      isSummary: isSummary(last),
      answer: (reply) => {
        this.#drop(request);
        over.resolve(reply);
      },
    };
    stop?.addEventListener("abort", () => this.#drop(request), { once: true });
    if (!stop?.aborted) this.#requests.push(request);
    this.#mostTurns = Math.max(this.#mostTurns, this.#requests.filter((one) => !one.isSummary).length);
    return over.promise;
  }

  #drop(request: Request): void {
    const at = this.#requests.indexOf(request);
    if (at >= 0) this.#requests.splice(at, 1);
  }

  /** `ConversationHost.#deliver`: the next one goes once it is known what became of this one, and none during a Stop. */
  #send(text: string, how: Parameters<Lab["send"]>[1]): Promise<Disposition> {
    const sent = this.#dispatch.then(async () => {
      while (this.#stops.size > 0) await Promise.all(this.#stops);
      if (this.#isClosing) return "stopped";
      const { became, over } = this.#lab.send(text, how);
      over.catch((error) => this.#problems.push(`${text}: ${error}`));
      return became;
    });
    this.#dispatch = sent.catch(() => undefined);
    return sent;
  }

  /** What was asked for may take until the model has answered: nobody waits for it here. */
  begin(a: Act): void {
    this.act(a).catch((error) => this.#problems.push(`${a.op}: ${error}`));
  }

  async act(a: Act): Promise<void> {
    const { session } = this.#lab;
    await this.sched.defer(a.op, () => undefined);
    // No extension of ours begins anything while its person's Stop is under way, which would wait for that too.
    if (a.op.startsWith("extension_") && this.#stops.size > 0) return;
    switch (a.op) {
      case "write": {
        const text = `w-${this.#written.size + 1}`;
        this.#written.set(text, undefined);
        const became = await this.#send(text, { queue: { id: text, mode: a.mode } });
        // Withdrawn before its sender heard of it.
        if (this.#written.get(text) === undefined) this.#written.set(text, became);
        return;
      }
      case "model":
        return this.#answer(a.answers);
      case "answer":
        if (session.restsOn !== undefined) await this.#send("Replied", { answers: session.restsOn, queue: { id: "replied", mode: "steer" } });
        return;
      case "stop": {
        const stop = this.#stop();
        this.#stops.add(stop);
        await stop;
        this.#stops.delete(stop);
        return;
      }
      case "compact":
        await this.#send("/compact", { queue: { id: "compact", mode: "followUp" } });
        return;
      case "extension_note":
        return this.#api.sendMessage({ customType: "note", content: "n", display: true }, { triggerTurn: a.triggerTurn });
      case "extension_says":
        return this.#api.sendUserMessage("says", { deliverAs: "followUp" });
      case "extension_compacts":
        this.#leftWaiting = true;
        return this.#ctx.compact({ onError: ({ message }) => this.#refused(message) });
    }
  }

  /** An extension may be told no, and a summary may fail; a step the turn cannot take is a fault (`Turn`). */
  #refused(error: string): void {
    if (/The agent is \w+/.test(error)) this.#problems.push(`extension: ${error}`);
  }

  async #stop(): Promise<void> {
    const { session } = this.#lab;
    const withdrawn = this.#bug ? [] : await session.clearQueue();
    for (const { id } of withdrawn) if (this.#written.has(id)) this.#written.set(id, "withdrawn");
    await session.stop();
  }

  #answer(how: "text" | "asks" | "fails" | "fills"): void {
    const [request] = this.#requests;
    if (!request) return;
    if (how === "fails") request.answer({ error: "529 overloaded" });
    else if (how === "asks" && !request.isSummary) request.answer({ calls: [{ id: `ask-${this.#lab.requests.length}`, name: "ask_user", arguments: {} }] });
    else request.answer({ text: "words ".repeat(40), ...(how === "fills" ? { tokens: 90_000 } : {}) });
  }

  snapshot(): Snap {
    const { session, events } = this.#lab;
    const said = this.#lab.said();
    const waiting = session.waiting.map(({ id }) => id);
    this.#leftWaiting &&= session.pendingCount > 0;
    let compactions = 0;
    let mostCompactions = 0;
    for (const { type } of events) {
      compactions += type === "compaction_start" ? 1 : type === "compaction_end" ? -1 : 0;
      mostCompactions = Math.max(mostCompactions, compactions);
    }
    const isAtWork = session.isStreaming || session.isCompacting;
    const places = (text: string, became: Disposition | "withdrawn" | undefined) => {
      const known = said.filter((line) => line === `user: ${text}`).length + Number(waiting.includes(text));
      if (became === "withdrawn" || became === "stopped" || became === "compacting") return known + 1;
      // On its way: a compaction comes before the turn it starts.
      return known === 0 && became === undefined && isAtWork ? 1 : known;
    };
    return {
      isStreaming: session.isStreaming,
      isCompacting: session.isCompacting,
      restsOn: session.restsOn,
      waiting: session.pendingCount,
      leftWaiting: this.#leftWaiting,
      stopping: this.#stops.size,
      turns: this.#requests.filter((one) => !one.isSummary).length,
      summaries: this.#requests.filter((one) => one.isSummary).length,
      mostTurns: this.#mostTurns,
      compactions,
      mostCompactions,
      misplaced: [...this.#written].filter(([text, became]) => places(text, became) !== 1).map(([text, became]) => `${text} (${became})`),
      problems: [...this.#problems, ...this.#lab.broken.map(String)],
    };
  }

  close(): Promise<void> {
    this.#isClosing = true;
    return this.#lab.session.close();
  }
}

const sessionHost = host<SessionApp, Act, unknown, Snap>({
  open: (ctx) => new SessionApp(ctx.bug).open(),
  act: (app, a) => app.sched.run(() => app.begin(a)),
  round: (app, actions) => app.sched.run(() => actions.map((a) => app.begin(a))),
  observe: (app) => app.snapshot(),
  scheduler: (app) => app.sched,
  close: (app) => app.close(),
});

export default test<Act, Record<string, never>, { agent: typeof sessionHost }>({
  id: "agent-session",
  description: "a conversation does one thing at a time and loses no message, whatever its person, an extension and the model do at once",
  maxSteps: 12,
  concurrency: 3,
  bug: BUG,
  hosts: { agent: sessionHost },
  state: () => ({}),

  choices(w): Choice<Act>[] {
    const snap = w.snapshots.agent;
    const out: Choice<Act>[] = [
      choice<Act>({ op: "write", mode: "followUp" }, 4),
      choice<Act>({ op: "write", mode: "steer" }, 2),
      choice<Act>({ op: "stop" }, 2),
      choice<Act>({ op: "compact" }, 2),
      choice<Act>({ op: "extension_note", triggerTurn: true }, 2),
      choice<Act>({ op: "extension_note", triggerTurn: false }, 1),
      choice<Act>({ op: "extension_says" }, 1),
      choice<Act>({ op: "extension_compacts" }, 2),
    ];
    if (snap.turns + snap.summaries > 0)
      out.push(
        choice<Act>({ op: "model", answers: "text" }, 6),
        choice<Act>({ op: "model", answers: "asks" }, 3),
        choice<Act>({ op: "model", answers: "fills" }, 2),
        choice<Act>({ op: "model", answers: "fails" }, 1),
      );
    if (snap.restsOn !== undefined) out.push(choice<Act>({ op: "answer" }, 4));
    return out;
  },

  act(w, a) {
    w.hosts.agent.send(a);
  },

  check(w) {
    const snap = w.snapshots.agent;
    expect(snap.problems, "nothing-goes-wrong").toEqual([]);
    assert(snap.mostTurns <= 1, "one-turn-at-a-time", `${snap.mostTurns} requests of turns at one time`);
    assert(snap.mostCompactions <= 1, "one-compaction-at-a-time", `${snap.mostCompactions} compactions at one time`);
    expect(snap.compactions, "shown-while-it-compacts").toEqual(snap.isCompacting ? 1 : 0);
    expect(snap.misplaced, "each-message-is-in-one-place").toEqual([]);
    // At rest something is at work only while it waits for the model, and what waits has a turn or a compaction to wait for.
    expect(snap.isStreaming || snap.isCompacting, "at-work-while-the-model-is").toEqual(snap.turns + snap.summaries > 0);
    assert(snap.waiting === 0 || snap.leftWaiting || snap.isStreaming || snap.isCompacting, "nothing-waits-for-nobody", `${snap.waiting} messages wait`);
    expect(snap.stopping, "a-stop-is-over-at-once").toEqual(0);
    assert(snap.restsOn === undefined || !snap.isStreaming, "rests-or-works", `rests on ${snap.restsOn} while it is at work`);
  },
});
