// Messages Gooko took for a conversation that its Pi child does not have yet (docs/architecture.md, "Client protocol"): every device shows
// them waiting (`HandoffMessage`) from the moment a command is recorded until Pi queued it, handled it, or stored the
// message of the run it started. A hand-off that waits out a compaction (Pi refuses prompts during one, for a minute or
// two), for a free session slot or for a stopped turn to end is answered at once, so the sender's composer is free again; if it then fails, it is
// reported as interrupted.

import type { PreparedCommand } from "./conversation-input.ts";
import { buildTrackedQueuedItem, publicMessage, type TrackedQueuedItem } from "./conversation-queue.ts";
import type { Command, HandoffMessage, ServerMessage } from "./protocol.ts";

type MessageCommand = Exclude<Command, { readonly type: "abort" }>;

interface Held {
  readonly item: TrackedQueuedItem;
  readonly mode: HandoffMessage["mode"];
  readonly afterSeq: number;
  /** Pi started a run with it: it leaves once that run's user message is stored. */
  started: boolean;
  /** Its sender was told it is accepted before Pi had it: it no longer keeps the message. */
  answered: boolean;
}

export class Handoff {
  #held: Held[] = [];
  readonly #waiters = new Set<() => void>();

  /** An answer joins the turn that runs at its next step: what waits for it there need not wait for the end. */
  static mode(command: MessageCommand): "steer" | "follow_up" {
    return command.type === "steer" || command.type === "answer" ? "steer" : "follow_up";
  }

  /** The command as Pi gets it (its prompt text) and as a queue shows it. */
  static track(key: string, command: MessageCommand, prepared: PreparedCommand, fromPerson = false): TrackedQueuedItem {
    return buildTrackedQueuedItem({
      commandKey: key,
      mode: Handoff.mode(command),
      rawMessage: prepared.rawMessage,
      originalMessage: prepared.displayText,
      files: prepared.files,
      quote: prepared.quote,
      sender: prepared.sender,
      origin: prepared.origin,
      intent: prepared.intent,
      details: prepared.details,
      answers: prepared.answers,
      hadAssistantPrefix: prepared.includeAssistantPrefix,
      fromPerson,
    });
  }

  /** `busy`: a run is going or starting, so this one is queued (or steered in) rather than starting one. */
  add(key: string, command: MessageCommand, prepared: PreparedCommand, busy: boolean, afterSeq: number, fromPerson = false): void {
    const item = Handoff.track(key, command, prepared, fromPerson);
    // Behind another message Gooko holds, it queues too: that one starts the run.
    const queues = busy || this.#held.length > 0;
    this.#held.push({ item, mode: queues ? Handoff.mode(command) : "prompt", afterSeq, started: false, answered: false });
  }

  item(key: string): TrackedQueuedItem | undefined {
    return this.#held.find((held) => held.item.commandKey === key)?.item;
  }

  /** Whether its sender was told it is accepted, and so no longer keeps it. */
  answered(key: string): boolean {
    return this.#held.some((held) => held.answered && held.item.commandKey === key);
  }

  /** Pi started a run with it: shown until that run's user message is stored (`landed`). */
  started(key: string): void {
    const held = this.#held.find((one) => one.item.commandKey === key);
    if (held) held.started = true;
  }

  /** Leaves unless a run started with it (failed, stopped, refused, queued). True if it left. */
  release(key: string): boolean {
    const before = this.#held.length;
    this.#held = this.#held.filter((held) => held.started || held.item.commandKey !== key);
    return this.#held.length !== before;
  }

  /**
   * A Stop: the person's own messages that wait here and that their sender no longer keeps, to be given back; they leave.
   * Not the one `handing` names: Pi may be taking it right now.
   */
  takeAnswered(handing?: string): TrackedQueuedItem[] {
    const back = this.#held.filter((held) => held.answered && !held.started && held.item.fromPerson && held.item.commandKey !== handing);
    this.#held = this.#held.filter((held) => !back.includes(held));
    return back.map((held) => held.item);
  }

  /** User messages were stored: they are the started ones, in order. True if any left. */
  landed(count: number): boolean {
    let left = count;
    const before = this.#held.length;
    this.#held = this.#held.filter((held) => !(held.started && left-- > 0));
    return this.#held.length !== before;
  }

  startedKeys(): string[] {
    return this.#held.filter((held) => held.started).map((held) => held.item.commandKey);
  }

  /** A run settled (`keys`: those started when it did) or the child is gone (all): stored by now, or never will be. */
  clearStarted(keys?: readonly string[]): boolean {
    const before = this.#held.length;
    this.#held = this.#held.filter((held) => !held.started || (keys !== undefined && !keys.includes(held.item.commandKey)));
    return this.#held.length !== before;
  }

  /** As clients see them; one Pi reported queued meanwhile shows in the queue instead. */
  toPublic(queued: readonly { readonly id: string }[]): HandoffMessage[] {
    return this.#held
      .filter((held) => !queued.some((item) => item.id === held.item.id))
      .slice(0, 20)
      .map(({ item, mode, afterSeq }) => ({ ...publicMessage(item), key: item.commandKey, mode, afterSeq }));
  }

  /**
   * A client's command's answer: its hand-off's, or "accepted" once it waits for something slow (`slow`: a compaction,
   * a session slot or a turn being stopped now; `holdAll`: one that starts before Pi has it). `late` gets the hand-off's own answer when the
   * sender already heard back.
   */
  answer(key: string, slow: boolean, delivery: Promise<ServerMessage>, late: (ack: ServerMessage) => void): Promise<ServerMessage> {
    let held = false;
    let hold = () => {};
    const early = new Promise<ServerMessage>((resolve) => {
      hold = () => {
        held = true;
        for (const one of this.#held) if (one.item.commandKey === key) one.answered = true;
        resolve({ t: "ack", key, status: "accepted" });
      };
    });
    if (slow) hold();
    else this.#waiters.add(hold);
    void delivery.then(
      (ack) => {
        this.#waiters.delete(hold);
        if (held) late(ack);
      },
      () => this.#waiters.delete(hold),
    );
    return Promise.race([delivery, early]);
  }

  /** A compaction started or a message waits for a session slot: what waits for Pi waits for that now, so those senders hear back. */
  holdAll(): void {
    for (const hold of this.#waiters) hold();
    this.#waiters.clear();
  }
}
