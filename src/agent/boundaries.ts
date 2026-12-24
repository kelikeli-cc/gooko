// Where a turn could end, and an extension may have its say: add to the conversation, and have the model go on.
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { BoundaryContextPreview, ExtensionRunner } from "@earendil-works/pi-coding-agent";
import type { Core } from "./core.ts";
import type { MessageQueue } from "./message-queue.ts";
import type { NewEntry } from "./transcript.ts";

export interface BoundaryHost {
  readonly queue: MessageQueue;
  stopped(): boolean;
  /** Notes sent during the turn go into the conversation. */
  writeNotes(): void;
}

export class Boundaries {
  readonly #core: Core;
  readonly #host: BoundaryHost;
  #turn = 0;

  constructor(core: Core, host: BoundaryHost) {
    this.#core = core;
    this.#host = host;
  }

  /** Answers since the model went to work. */
  get turn(): number {
    return this.#turn;
  }

  begin(): void {
    this.#turn = 0;
  }

  /** An answer and what its tools gave are complete. True: an extension wants the model to go on. */
  async turnOver(answered: AssistantMessage | undefined): Promise<boolean> {
    const turnIndex = this.#turn;
    this.#turn += 1;
    const last = this.#core.lastMessage("assistant");
    if (last) this.#core.emit({ type: "turn_end", message: last, toolResults: [] });
    if (!this.#core.runner.hasHandlers("turn_end")) return false;
    const branch = this.#core.transcript.getBranch().filter((entry) => entry.type === "message");
    const at = branch.findLastIndex((entry) => entry.message.role === "assistant");
    const answer = branch[at];
    if (!answer) return false;
    const results = branch.slice(at).flatMap(({ id, message }) => (message.role === "toolResult" ? [{ id, message }] : []));
    return this.#ask({
      type: "turn_end",
      turnIndex,
      message: answer.message,
      toolResults: results.map(({ message }) => message),
      messageEntryId: answer.id,
      toolResultEntryIds: results.map(({ id }) => id),
      outcome: outcomeOf(answered),
    });
  }

  /** The last word before the run ends: whether an extension still objects. */
  async beforeSettling(answered: AssistantMessage | undefined): Promise<boolean> {
    if (!this.#core.runner.hasHandlers("agent_before_settle")) return false;
    return this.#ask({ type: "agent_before_settle", outcome: outcomeOf(answered) });
  }

  async #ask(event: Parameters<ExtensionRunner["emitBoundary"]>[0]): Promise<boolean> {
    const said = await this.#core.tell((runner) => runner.emitBoundary(event, (drafts) => this.#preview(drafts as readonly NewEntry[])));
    for (const draft of said.entries) this.#core.write(draft as NewEntry);
    this.#host.writeNotes();
    await this.#core.written;
    if (!said.continue || this.#host.stopped()) return false;
    if (this.#preview([]).canContinue) return true;
    this.#core.runner.emitError({
      extensionPath: "<boundary>",
      event: event.type,
      error: `${event.type} requested continuation without runnable model context`,
    });
    return false;
  }

  #preview(drafts: readonly NewEntry[]): BoundaryContextPreview {
    const { items } = this.#host.queue;
    const context = this.#core.transcript.preview(drafts);
    const last = context.llmMessages.at(-1)?.role;
    return {
      ...context,
      pendingMessages: items.map((item) => ("custom" in item ? item.custom : { role: "user" as const, content: item.text, timestamp: Date.now() })),
      canContinue: (last !== undefined && last !== "system" && last !== "assistant") || items.length > 0,
    };
  }
}

const outcomeOf = (answer: AssistantMessage | undefined) =>
  answer?.stopReason === "error" || answer?.stopReason === "aborted" ? answer.stopReason : "completed";
