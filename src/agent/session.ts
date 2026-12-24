// One conversation of an agent: pi-durable keeps it and makes its requests; this drives it. A run starts with a message
// and ends when nothing is left to answer, so it can hold several of Durable's: a queued message, a second try after
// the context overflowed, or an extension's objection each go on in the same run. The rules are those of Pi's
// AgentSession (MIT), which Gooko's extensions and the server were written against.

import { setTimeout as delay } from "node:timers/promises";
import {
  type AssistantMessage,
  clampThinkingLevel,
  getSupportedThinkingLevels,
  type ImageContent,
  type Model,
  type ModelThinkingLevel,
} from "@earendil-works/pi-ai";
import {
  type BoundaryContextPreview,
  type CompactionResult,
  type ExtensionRunner,
  type SessionEntry,
  sessionEntryToContextMessages,
} from "@earendil-works/pi-coding-agent";
import {
  AssistantEntry,
  type Conversation,
  createRegistry,
  defineExtension,
  type EntryDraft,
  GenerationTask,
  Harness,
  hook,
  LiveDoc,
  type Registry,
  type Submission,
  type SubmissionRecord,
  section,
  ToolTask,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { compactCommand } from "../shared/compact-command.ts";
import { Answers, failedAnswer, unansweredBecause } from "./answers.ts";
import { bindExtensions } from "./bind-extensions.ts";
import type { AgentEvent, AnswerOf, Disposition, QueueChange, QueuedId, QueueMode } from "./channel.ts";
import { Compactor } from "./compactor.ts";
import { Core, type CoreOptions, type CustomMessage, ctx, HARNESS, messageOf } from "./core.ts";
import { cutOffResults, endLeftover, goOnNote, isUnfinished } from "./cut-off.ts";
import { fitPrompt, fitResult } from "./images.ts";
import { Instructions } from "./instructions.ts";
import { Loadout, type ToolChoice } from "./loadout.ts";
import { MessageQueue, type Queued } from "./message-queue.ts";
import { customEntry, customInput, type Input, inputDraft } from "./notes.ts";
import { withStream } from "./requests.ts";
import { Retries } from "./retries.ts";
import { ToolCalls } from "./tool-calls.ts";
import { entryDraft, messageDraft, type NewEntry, sessionDraft, Transcript } from "./transcript.ts";

const EXTENSION = "gooko";

type Trigger = Parameters<ExtensionRunner["emitBeforeAgentStart"]>[0];
/** What the next requests of a run answer; "continue": what is there already. */
type Start = (Input & { readonly after?: readonly EntryDraft[] }) | "continue";

export interface PromptOptionsIn {
  readonly images?: readonly ImageContent[] | undefined;
  /** Its name and place among the waiting messages when a turn is running; refused then without it. */
  readonly queue?: { readonly id?: string; readonly mode: QueueMode } | undefined;
  readonly source: "rpc" | "extension";
  /** Called as soon as it is known what becomes of the message. */
  readonly taken?: (disposition: Disposition) => void;
}

export interface SessionOptions extends CoreOptions {
  readonly file: string;
  readonly cwd: string;
  /** For a session that does not exist yet. */
  readonly id: string;
  readonly tools: ToolChoice;
  /** The store takes nothing any more, or what it has is not known here: only a new process can go on. */
  readonly onBroken: (error: unknown) => void;
}

/** From a run's first message until nothing is left to do. */
interface Run {
  readonly stop: AbortController;
  /** Durable is at work on it. */
  busy: boolean;
  /** Steers handed over between two requests. */
  readonly asked: { readonly submission: Submission; readonly input: Input }[];
}

export class Session {
  readonly transcript: Transcript;
  readonly #core: Core;
  readonly #harness: Harness;
  readonly #registry: Registry;
  readonly #answers: Answers;
  readonly #retries: Retries;
  readonly #compactor: Compactor;
  readonly #loadout: Loadout;
  readonly #calls: ToolCalls;
  readonly #instructions: Instructions;

  #run: Run | undefined;
  #settling = false;
  /** Counts the person's Stops: a message on its way in when one comes is not begun. */
  #stops = 0;
  /** An extension ended the run, nobody else: what waits is answered all the same. */
  #goesOn = false;
  /** Messages that came while the last run was settling. */
  readonly #afterSettling: (() => Promise<void>)[] = [];
  #idle = Promise.withResolvers<void>();
  /** The process is about to end (`close`). */
  #ends = false;
  isClosing = false;

  readonly #queue: MessageQueue;
  readonly #forNextTurn: CustomMessage[] = [];
  /** Notes sent during a turn that ask for no answer: they go in when it ends. */
  readonly #atTurnEnd: CustomMessage[] = [];

  #turn = 0;
  /** The answer just given, until the run has decided what follows from it. */
  #answered: AssistantMessage | undefined;

  private constructor(options: SessionOptions, harness: Harness, root: Conversation, registry: Registry, transcript: Transcript) {
    this.#harness = harness;
    this.#registry = registry;
    this.transcript = transcript;
    const core = new Core(root, transcript, options);
    this.#core = core;
    this.#queue = new MessageQueue((waiting) => core.emit({ type: "queue_update", waiting }));
    this.#compactor = new Compactor(core, { omitAnswer: (answer) => this.#omitAnswer(answer), ended: () => this.#becameIdle() });
    this.#answers = new Answers(core, {
      signal: () => this.#run?.stop.signal,
      turn: () => this.#turn,
      hiddenTools: () => this.#loadout.hidden,
      systemPrompt: () => this.#instructions.replacement,
      finished: (answer) => this.#gotAnswer(answer),
    });
    this.#retries = new Retries(core);
    core.runner = bindExtensions(core, options.cwd, {
      loadout: () => this.#loadout,
      setModel: (model) => this.setModel(model),
      setThinkingLevel: (level) => this.setThinkingLevel(level),
      note: (message, options) => this.#sendCustom(message, options),
      say: (text, images, mode, expand) => this.prompt(text, { images, queue: mode && { mode }, source: "extension" }, expand),
      isIdle: () => this.#isIdle,
      getSignal: () => this.#run?.stop.signal,
      abort: () => void this.abort(this.#goesOn || (this.#run !== undefined && !this.#stopped)),
      hasPendingMessages: () => this.pendingCount > 0,
      getContextUsage: () => this.#compactor.usage(),
      compact: ({ customInstructions, onComplete, onError } = {}) =>
        void this.compact(customInstructions)
          .then(onComplete, (error) => onError?.(error))
          .catch(core.onProblem),
      getSystemPrompt: () => this.#instructions.text,
      getSystemPromptOptions: () => this.#instructions.base,
      executeTool: (callerId, name, args, options) => this.#calls.execute(callerId, name, args, options),
    });
    this.#loadout = new Loadout(core.runner, options.cwd, core.settings, options.tools);
    this.#calls = new ToolCalls({
      runner: core.runner,
      loadout: this.#loadout,
      signal: () => this.#run?.stop.signal ?? AbortSignal.abort(),
      step: async (step) => {
        await core.tell((runner) => runner.emit(step as Parameters<ExtensionRunner["emit"]>[0]));
        core.emit(step as AgentEvent);
      },
      fit: (content) => fitResult(content, this.#imageOptions()),
    });
    this.#instructions = new Instructions(core, options.cwd, this.#loadout, (sections) => this.#install(sections));
    this.#instructions.prepare();
  }

  static async open(options: SessionOptions): Promise<Session> {
    const transcript = new Transcript(options.file);
    const registry = createRegistry();
    let session: Session | undefined;
    const harness = await Harness.open(
      await openNodeSqliteStorage(options.file),
      {
        models: withStream(options.services.modelRuntime, (...request) => session!.#answers.stream(...request)),
        registry,
        settings: HARNESS,
        onReport: ({ error }) => options.onProblem(error),
      },
      ctx,
    );
    const root = await harness.root(ctx);
    let cursor: Parameters<typeof root.entries>[2];
    do {
      const page = await root.entries({ order: "ascending" }, 500, cursor, ctx);
      for (const record of page.items) transcript.add(record);
      cursor = page.next;
    } while (cursor !== undefined);
    harness.observeCommits({
      advance: ({ changes }) => {
        for (const change of changes) {
          if (change.type !== "entry") continue;
          // An observer that throws hears of nothing any more: the conversation would go on without what is stored.
          try {
            const shown = transcript.add(change.value);
            if (session) session.#stored(shown);
          } catch (error) {
            options.onBroken(error);
          }
        }
      },
      end: (end) => {
        if (session?.isClosing !== true) options.onBroken(end.kind === "failed" ? end.error : end.kind);
      },
    });
    if (!transcript.getHeader()) {
      const header = { version: 3, id: options.id, timestamp: new Date().toISOString(), cwd: options.cwd };
      await root.commit((tx) => tx.appendEntry(root.id, sessionDraft(header)), ctx);
    }
    session = new Session(options, harness, root, registry, transcript);
    await endLeftover(harness, session.#core);
    return session;
  }

  // --- What there is ---

  get model(): Model<string> | undefined {
    return this.#core.model;
  }

  get thinkingLevel(): ModelThinkingLevel {
    return this.#core.thinkingLevel;
  }

  get isStreaming(): boolean {
    return this.#run !== undefined;
  }

  get isCompacting(): boolean {
    return this.#compactor.running;
  }

  /** Messages that wait for the running turn. */
  get pendingCount(): number {
    return this.#queue.items.filter((item) => !("custom" in item)).length;
  }

  get #isIdle(): boolean {
    return !this.#run && !this.#compactor.running;
  }

  get #stopped(): boolean {
    return this.#run?.stop.signal.aborted === true;
  }

  // --- The store ---

  /** New entries, in the order the conversation has them. */
  #stored(entries: readonly SessionEntry[]): void {
    for (const entry of entries) {
      if (entry.type === "message" && entry.message.role === "assistant") {
        // Its start and its text were told while it streamed.
        this.#core.emit({ type: "message_end", message: entry.message });
        const { stopReason } = entry.message;
        if (stopReason !== "error" && stopReason !== "aborted") this.#retries.succeeded();
      } else if (entry.type === "message" || entry.type === "custom_message") {
        const [message] = sessionEntryToContextMessages(entry);
        if (!message) continue;
        if (message.role === "user") this.#compactor.fits();
        this.#core.emit({ type: "message_start", message });
        this.#core.emit({ type: "message_end", message });
        void this.#core.tell(async (runner) => {
          await runner.emit({ type: "message_start", message });
          await runner.emitMessageEnd({ type: "message_end", message });
        });
      } else if (entry.type === "custom" || entry.type === "usage" || entry.type === "context_edit") {
        this.#core.emit({ type: "entry_appended", entry });
      }
    }
  }

  // --- Extensions, tools and the system prompt ---

  /** The extensions hear their first event. They have nobody to ask here: a dialog is dismissed as soon as it opens. */
  async start(onError: Parameters<ExtensionRunner["onError"]>[0]): Promise<void> {
    const { runner } = this.#core;
    runner.setUIContext(runner.getUIContext(), "rpc");
    runner.onError(onError);
    await this.#core.tell(() => runner.emit({ type: "session_start", reason: "startup" }));
    runner.reportUnhandledMcpServers();
  }

  #imageOptions() {
    const limits = this.#core.model?.inputLimits?.images?.resize;
    return { resize: this.#core.settings.getImageAutoResize(), ...(limits ? { limits } : {}) };
  }

  #install(sections: Readonly<Record<string, string>>): void {
    this.#registry.install(
      defineExtension({
        name: EXTENSION,
        tools: this.#loadout.active.map((tool) => this.#calls.registration(tool)),
        sections: Object.entries(sections).map(([key, text]) => section(key, () => text, { tag: false })),
        hooks: [
          hook(GenerationTask, { afterTools: () => this.#turnEnded() }),
          hook(ToolTask, { afterTool: (call, result) => this.#calls.explain(call, result, !this.#run) }),
        ],
      }),
    );
  }

  // --- Runs ---

  /** An answer is whole and about to be stored. */
  async #gotAnswer(message: AssistantMessage): Promise<void> {
    this.#answered = message;
    if (message.stopReason === "aborted") {
      // Durable keeps the text of an answer that was cut off if it finds it here.
      await this.#core.commit(async (tx) => {
        const live = await tx.doc(LiveDoc, this.#core.root.id);
        live.generation = { attempt: 1, ...live.generation, message: message as never };
      });
    }
    if (message.stopReason !== "error" && message.stopReason !== "length") this.#compactor.fits();
    this.#calls.startRound(message.stopReason === "toolUse" ? message.content.filter((part) => part.type === "toolCall") : []);
  }

  /** A message from the person or an extension. Resolves when the run it started is over, or once it is queued. */
  async prompt(text: string, options: PromptOptionsIn, expand = true, stops = this.#stops): Promise<void> {
    if (this.#settling) return this.#later(() => this.prompt(text, options, expand, stops));
    const compaction = options.source === "rpc" && !options.images?.length ? compactCommand(text) : undefined;
    if (compaction && this.#run) return this.#wait({ text }, options);
    if (compaction) {
      const over = this.#compactByHand(compaction.instructions);
      options.taken?.("handled");
      return over;
    }
    if (expand && (await this.#runCommand(text))) return options.taken?.("handled");
    if (this.#compactor.running && !this.#run) {
      if (!options.taken) throw new Error("The conversation is being compacted; send the message when that is over.");
      return options.taken("compacting");
    }
    const said = await this.#core.runner.emitInput(
      text,
      options.images ? [...options.images] : undefined,
      options.source,
      this.#run ? options.queue?.mode : undefined,
    );
    if (said.action === "handled") return options.taken?.("handled");
    const images = said.action === "transform" ? (said.images ?? options.images) : options.images;
    const written = said.action === "transform" ? said.text : text;
    const prompt = expand ? this.#instructions.expand(written) : written;
    if (!this.#run) await this.#checkSignIn();
    if (stops !== this.#stops) return options.taken?.("stopped");
    if (this.#run) return this.#wait({ text: prompt, ...(images?.length ? { images } : {}) }, options);
    await this.#start({ messageType: "user", prompt, ...(images ? { images: [...images] } : {}) }, () => options.taken?.("started"));
  }

  /** Goes on with a turn its last agent died in; `taken`: whether there is something left to do in it. */
  async goOn(time: number, taken: (goesOn: boolean) => void): Promise<void> {
    if (this.#run || !isUnfinished(this.transcript.messages)) return taken(this.#run !== undefined);
    await this.#core.append(...cutOffResults(this.transcript.messages));
    await this.#start({ messageType: "custom", message: goOnNote(time) }, () => taken(true));
  }

  /** For the running turn. */
  #wait(message: { readonly text: string; readonly images?: readonly ImageContent[] }, { queue, taken }: PromptOptionsIn): void {
    if (!queue) throw new Error("The agent is at work, and the message says nothing of waiting for it.");
    this.#queue.push({ ...queue, ...message });
    taken?.("queued");
  }

  /** What came of it is told in the compaction's own events. */
  async #compactByHand(instructions: string): Promise<void> {
    if (!this.#compactor.running) await this.#compactor.byHand(instructions || undefined).catch(() => undefined);
  }

  /** The next message that waits. A `/compact` before it is done now: the step it waited for is over. */
  async #nextQueued(modes: readonly QueueMode[]): Promise<Queued | undefined> {
    for (;;) {
      const item = this.#stopped ? undefined : this.#queue.peek(modes);
      const compaction = item && !("custom" in item) && item.id !== undefined && !item.images?.length ? compactCommand(item.text) : undefined;
      if (!item || !compaction) return item;
      this.#queue.take(item);
      await this.#core.written;
      // The conversation may just have been compacted by itself.
      if (this.transcript.getLeafEntry()?.type !== "compaction") await this.#compactByHand(compaction.instructions);
    }
  }

  async #runCommand(text: string): Promise<boolean> {
    const [, name, args = ""] = /^\/([^ ]*)(?: ([\s\S]*))?$/.exec(text) ?? [];
    const command = name ? this.#core.runner.getCommand(name) : undefined;
    if (!command) return false;
    try {
      await command.handler(args, this.#core.runner.createCommandContext());
    } catch (error) {
      this.#core.runner.emitError({ extensionPath: `command:${name}`, event: "command", error: messageOf(error) });
    }
    return true;
  }

  async #checkSignIn(): Promise<void> {
    if (!this.#core.model) throw new Error("No model selected.");
    const { provider } = this.#core.model;
    if (this.#core.models.hasConfiguredAuth(provider) || (await this.#core.models.checkAuth(provider))) return;
    if (this.#core.models.isUsingOAuth(provider))
      throw new Error(`Authentication failed for "${provider}". Credentials may have expired or network is unavailable.`);
    throw new Error(`No API key found for ${provider}.`);
  }

  /** Done once the last run has settled. */
  #later(send: () => Promise<void>): Promise<void> {
    const done = Promise.withResolvers<void>();
    this.#afterSettling.push(() => send().then(done.resolve, done.reject));
    return done.promise;
  }

  async #sendCustom(message: CustomMessage, options: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" } = {}): Promise<void> {
    if (options.deliverAs === "nextTurn") this.#forNextTurn.push(message);
    else if (this.#run && options.triggerTurn !== false) this.#queue.push({ mode: options.deliverAs ?? "steer", custom: message });
    else if (options.triggerTurn && this.#settling) await this.#later(() => this.#sendCustom(message, options));
    else if (options.triggerTurn) await this.#start({ messageType: "custom", message });
    else if (this.#run) this.#atTurnEnd.push(message);
    else this.#core.write(customEntry(message));
  }

  clearQueue(): QueuedId[] {
    return this.#queue.clear();
  }

  arrangeQueue(order: readonly QueueChange[]): AnswerOf<"arrange_queue"> {
    const expanded = order.map((item) => (item.message === undefined ? item : { ...item, message: this.#instructions.expand(item.message) }));
    return this.#queue.arrange(expanded);
  }

  /**
   * The next queued message, made ready to send: `followUp` ones wait until the model has nothing more to do. Whoever
   * asks for one sees that it is stored, also when the run is stopped meanwhile: nobody else has it any more.
   */
  async #dequeue(modes: readonly QueueMode[], prepare?: () => Promise<void>): Promise<Input | undefined> {
    if (!(await this.#nextQueued(modes))) return undefined;
    await prepare?.();
    const item = await this.#nextQueued(modes);
    if (!item) return undefined;
    this.#queue.take(item);
    if ("custom" in item) return customInput(item.custom);
    return { content: item.images ? await fitPrompt(item.text, item.images, this.#imageOptions()) : [{ type: "text", text: item.text }] };
  }

  async #start(trigger: Trigger, onStarted?: () => void): Promise<void> {
    this.#run = { stop: new AbortController(), busy: false, asked: [] };
    this.#retries.reset();
    this.#goesOn = false;
    let next: Start | undefined;
    try {
      next = await this.#prepare(trigger);
    } catch (error) {
      this.#run = undefined;
      this.#writeNotes();
      this.#becameIdle();
      throw error;
    }
    this.#writeNotes();
    onStarted?.();
    this.#loadout.stopAwaiting();
    try {
      await this.#began();
      await this.#instructions.tell();
      while (next && !(next === "continue" && this.#stopped)) {
        await this.#go(next);
        next = this.#stopped ? undefined : ((await this.#whatNext()) ?? (await this.#cameLate()));
      }
    } finally {
      if (this.#stopped) this.#retries.gaveUp("Retry cancelled");
      this.#instructions.end();
      this.#writeNotes();
      await this.#core.written;
      await this.#settle();
    }
  }

  /** The model is at work; said again when it goes on after an answer that had ended the work. */
  async #began(): Promise<void> {
    this.#turn = 0;
    await this.#core.tell((runner) => runner.emit({ type: "agent_start" }));
    this.#core.emit({ type: "agent_start" });
  }

  /** A message that came while the extensions heard of the end. */
  async #cameLate(): Promise<Start | undefined> {
    this.#writeNotes();
    await this.#core.written;
    await this.#core.told;
    const late = await this.#dequeue(["steer", "followUp"], () => this.#beforeNextRequest());
    if (late) await this.#began();
    return late;
  }

  #ended(willRetry: boolean): void {
    void this.#core.tell((runner) => runner.emit({ type: "agent_end", messages: [...this.transcript.messages] }));
    this.#core.emit({ type: "agent_end", messages: [], willRetry });
  }

  /** An answer and what its tools gave are complete. True: an extension wants the model to go on. */
  async #turnOver(): Promise<boolean> {
    const turnIndex = this.#turn;
    this.#turn += 1;
    const last = this.#core.lastMessage("assistant");
    if (last) this.#core.emit({ type: "turn_end", message: last, toolResults: [] });
    if (!this.#core.runner.hasHandlers("turn_end")) return false;
    const branch = this.transcript.getBranch().filter((entry) => entry.type === "message");
    const at = branch.findLastIndex((entry) => entry.message.role === "assistant");
    const answer = branch[at];
    if (!answer) return false;
    const results = branch.slice(at).flatMap(({ id, message }) => (message.role === "toolResult" ? [{ id, message }] : []));
    return this.#boundary({
      type: "turn_end",
      turnIndex,
      message: answer.message,
      toolResults: results.map(({ message }) => message),
      messageEntryId: answer.id,
      toolResultEntryIds: results.map(({ id }) => id),
      outcome: outcomeOf(this.#answered),
    });
  }

  /** Where an extension may add to the conversation and have the model go on: whether it does. */
  async #boundary(event: Parameters<ExtensionRunner["emitBoundary"]>[0]): Promise<boolean> {
    const said = await this.#core.tell((runner) => runner.emitBoundary(event, (drafts) => this.#preview(drafts as readonly NewEntry[])));
    for (const draft of said.entries) this.#core.write(draft as NewEntry);
    this.#writeNotes();
    await this.#core.written;
    if (!said.continue || this.#stopped) return false;
    if (this.#preview([]).canContinue) return true;
    this.#core.runner.emitError({
      extensionPath: "<boundary>",
      event: event.type,
      error: `${event.type} requested continuation without runnable model context`,
    });
    return false;
  }

  async #prepare(trigger: Trigger): Promise<Start> {
    const last = this.#core.lastMessage("assistant");
    if (last) await this.#compactor.check(last, false);
    const { base } = this.#instructions;
    const { messages, systemPromptOptions } = await this.#core.tell((runner) => runner.emitBeforeAgentStart(trigger, base));
    this.#instructions.begin(systemPromptOptions, base);
    const input =
      trigger.messageType === "custom"
        ? customInput(trigger.message)
        : { content: await fitPrompt(trigger.prompt, trigger.images ?? [], this.#imageOptions()) };
    const notes = [
      ...this.#forNextTurn.splice(0),
      ...messages.map((message): CustomMessage => ({ ...message, role: "custom", content: message.content ?? [], timestamp: Date.now() })),
    ];
    return { ...input, after: notes.map((note) => entryDraft(customEntry(note), this.transcript)) };
  }

  /** Has Durable answer until the model has nothing more to do. */
  async #go(start: Start): Promise<void> {
    await this.#core.written;
    const run = this.#run!;
    this.#answered = undefined;
    const id = await this.#core.commit(async (tx) => {
      if (start === "continue") return this.#core.root.admit(tx, { type: "continue" });
      const { content, entry, after = [] } = start;
      const admitted = await this.#core.root.admit(tx, { type: "input", content, ...(entry ? { entry } : {}) });
      for (const draft of after) await tx.appendEntry(this.#core.root.id, draft);
      return admitted;
    });
    run.busy = true;
    if (this.#stopped) await this.#core.root.abort(ctx);
    let over = (await (await this.#harness.submission(id, ctx))?.wait(ctx)) as SubmissionRecord | undefined;
    // A message handed over between two requests may have had to begin anew, where a tool ended the round for good.
    for (const { submission, input } of run.asked.splice(0)) {
      const end = await submission.wait(ctx);
      // Withdrawn by a Stop before it had its place.
      if (end.status === "unanswered" && end.entry === undefined) await this.#core.append(inputDraft(input));
      over = end;
    }
    run.busy = false;
    await this.#core.told;
    if (this.#stopped) await this.#endWithout("Request was aborted", true);
    else if (!this.#answered && over?.status === "unanswered") await this.#endWithout(unansweredBecause(over), false);
  }

  /** A turn that got no answer ends in one that says why, as one stopped while it was written does. */
  async #endWithout(reason: string, aborted: boolean): Promise<void> {
    const last = this.transcript.getBranch().findLast((entry) => entry.type === "message" && entry.message.role !== "system");
    const answered = this.#answered && last?.type === "message" && last.message.role === "assistant";
    if (!this.#core.model || answered) return;
    const message = failedAnswer(this.#core.model, reason, aborted);
    message.thinkingLevel = this.#core.thinkingLevel;
    await this.#answers.announce(message);
    this.#answered = message;
    await this.#core.commit((tx) => tx.appendEntry(AssistantEntry, this.#core.root.id, { model: [message] }));
  }

  #writeNotes(): void {
    for (const note of this.#atTurnEnd.splice(0)) this.#core.write(customEntry(note));
  }

  /** The tools of an answer are done and the model is about to be asked again. */
  async #turnEnded(): Promise<undefined> {
    this.#calls.endRound();
    await this.#core.told;
    if (!this.#run) return undefined;
    await this.#turnOver();
    // The calls ended by themselves when the run was stopped; now the run does.
    if (this.#stopped) void this.#core.root.abort(ctx).catch(this.#core.onProblem);
    if (this.#stopped) return undefined;
    this.#writeNotes();
    await this.#core.written;
    const input = await this.#dequeue(["steer"], () => this.#beforeNextRequest());
    if (!input) await this.#beforeNextRequest();
    else if (this.#stopped) await this.#core.append(inputDraft(input));
    else this.#run.asked.push({ input, submission: await this.#core.root.submit({ type: "input", ...input, whenBusy: "steer" }, ctx) });
    return undefined;
  }

  async #beforeNextRequest(): Promise<void> {
    await this.#compactor.beforeRequest();
    await this.#instructions.refresh();
  }

  /** The model has given its answer. What is left to do in this run, if anything? */
  async #whatNext(): Promise<Start | undefined> {
    const answer = this.#answered;
    const goOn = await this.#turnOver();
    this.#writeNotes();
    await this.#core.written;
    if (answer && answer.stopReason !== "error") {
      const cut = answer.stopReason === "length" ? answer.content.filter((part) => part.type === "toolCall") : [];
      if (cut.length > 0) {
        for (const call of cut) await this.#core.append(messageDraft(await this.#calls.refuseCut(call)));
        const steer = await this.#dequeue(["steer"], () => this.#beforeNextRequest());
        if (steer) return steer;
        await this.#beforeNextRequest();
        return "continue";
      }
      const queued = await this.#dequeue(["steer", "followUp"], () => this.#beforeNextRequest());
      if (queued) return queued;
      if (goOn) return "continue";
    }
    const retry = answer && this.#retries.may(answer, this.#answers.waitAsked);
    this.#ended(retry === true);
    const next = (retry && (await this.#waitToRetry(answer))) || (await this.#afterFailure(answer));
    if (!next || (next === "continue" && this.#stopped)) return undefined;
    await this.#began();
    // What came meanwhile and may not wait goes with the request.
    return next === "continue" ? ((await this.#dequeue(["steer"])) ?? next) : next;
  }

  async #afterFailure(answer: AssistantMessage | undefined): Promise<Start | undefined> {
    if (answer?.stopReason === "error") this.#retries.gaveUp(answer.errorMessage);
    if (answer && (await this.#compactor.check(answer, true))) return "continue";
    return (await this.#dequeue(["steer", "followUp"])) ?? (await this.#beforeSettling());
  }

  async #waitToRetry(answer: AssistantMessage): Promise<Start | undefined> {
    const delayMs = this.#retries.next(answer, this.#answers.waitAsked);
    this.#omitAnswer(answer);
    await delay(delayMs, undefined, { signal: this.#run!.stop.signal }).catch(() => undefined);
    return this.#stopped ? undefined : "continue";
  }

  /** The model does not read its failed answer again, nor what was said to the calls in it. */
  #omitAnswer(answer: AssistantMessage): void {
    for (const { id } of this.transcript.withResults(answer)) this.#core.write({ type: "context_edit", targetId: id, replacement: null });
  }

  /** The last word before the run ends: an extension may still object. */
  async #beforeSettling(): Promise<Start | undefined> {
    if (this.#stopped || !this.#core.runner.hasHandlers("agent_before_settle")) return undefined;
    const goOn = await this.#boundary({ type: "agent_before_settle", outcome: outcomeOf(this.#answered) });
    return goOn ? "continue" : this.#dequeue(["steer", "followUp"]);
  }

  #preview(drafts: readonly NewEntry[]): BoundaryContextPreview {
    const { items } = this.#queue;
    const context = this.transcript.preview(drafts);
    const last = context.llmMessages.at(-1)?.role;
    return {
      ...context,
      pendingMessages: items.map((item) => ("custom" in item ? item.custom : { role: "user" as const, content: item.text, timestamp: Date.now() })),
      canContinue: (last !== undefined && last !== "system" && last !== "assistant") || items.length > 0,
    };
  }

  async #settle(): Promise<void> {
    const aborted = this.#stopped;
    this.#answers.settled();
    this.#calls.endRun();
    if (aborted) this.#ended(false);
    await this.#core.told;
    this.#run = undefined;
    this.#settling = true;
    try {
      await this.#core.tell((runner) => runner.emit({ type: "agent_settled", aborted }));
      // One cut off by the end of its process is not over: the server has the next one go on with it.
      if (!this.#ends) this.#core.emit({ type: "agent_settled", aborted });
    } finally {
      this.#settling = false;
    }
    for (const next of this.#afterSettling.splice(0)) await next();
    const left = this.#goesOn ? await this.#nextQueued(["steer", "followUp"]) : undefined;
    // A run begun during a compaction in between takes what waits.
    if (!left || this.#run) return this.#becameIdle();
    this.#queue.take(left);
    await this.#start(
      "custom" in left
        ? { messageType: "custom", message: left.custom }
        : { messageType: "user", prompt: left.text, ...(left.images ? { images: [...left.images] } : {}) },
    );
  }

  #becameIdle(): void {
    if (!this.#isIdle) return;
    this.#idle.resolve();
    this.#idle = Promise.withResolvers();
  }

  /** The person's Stop. */
  stop(): Promise<void> {
    this.#stops += 1;
    return this.abort();
  }

  /** `goesOn`: what waits is answered all the same. */
  async abort(goesOn = false): Promise<void> {
    const run = this.#run;
    this.#goesOn = goesOn;
    this.#compactor.abort();
    if (run) {
      run.stop.abort();
      // Tools end by themselves, each with its own word on it (`#turnEnded`).
      if (run.busy && !this.#calls.running) await this.#core.root.abort(ctx);
    }
    if (!this.#isIdle) await this.#idle.promise;
  }

  // --- Compaction ---

  /** The person or an extension asks for a compaction. */
  async compact(instructions?: string): Promise<CompactionResult> {
    await this.abort();
    return this.#compactor.byHand(instructions);
  }

  // --- Model and thinking ---

  /** The model a conversation starts with. Only a new conversation writes it down: an old one has said it. */
  async choose(model: Model<string>, thinkingLevel: ModelThinkingLevel, record: { model: boolean; thinkingLevel: boolean }): Promise<void> {
    this.#core.model = model;
    this.#core.thinkingLevel = clampThinkingLevel(model, thinkingLevel);
    if (record.model) this.#core.write({ type: "model_change", provider: model.provider, modelId: model.id });
    if (record.thinkingLevel) this.#core.write({ type: "thinking_level_change", thinkingLevel: this.#core.thinkingLevel });
    this.#core.configure();
    await this.#core.written;
    this.#instructions.prepare();
  }

  async setModel(model: Model<string>): Promise<void> {
    if (!(await this.#core.models.checkAuth(model.provider))) throw new Error(`No API key for ${model.provider}/${model.id}`);
    const previousModel = this.#core.model;
    const level =
      this.#core.settings.getModelThinkingLevel(model.provider, model.id) ?? this.#core.settings.getDefaultThinkingLevel() ?? this.#core.thinkingLevel;
    this.#core.model = model;
    this.#core.write({ type: "model_change", provider: model.provider, modelId: model.id });
    this.setThinkingLevel(level);
    this.#core.configure();
    if (previousModel?.provider === model.provider && previousModel.id === model.id) return;
    await this.#core.tell((runner) => runner.emit({ type: "model_select", model, previousModel, source: "set" }));
  }

  setThinkingLevel(level: ModelThinkingLevel): void {
    const model = this.#core.model;
    const next = !model ? "off" : getSupportedThinkingLevels(model).includes(level) ? level : clampThinkingLevel(model, level);
    const previousLevel = this.#core.thinkingLevel;
    if (next === previousLevel) return;
    this.#core.thinkingLevel = next;
    this.#core.write({ type: "thinking_level_change", thinkingLevel: next });
    this.#core.configure();
    this.#core.emit({ type: "thinking_level_changed", level: next });
    void this.#core.tell((runner) => runner.emit({ type: "thinking_level_select", level: next, previousLevel }));
  }

  /** Ends what is going on and closes the file. */
  async close(): Promise<void> {
    this.#ends = true;
    this.#answers.close();
    await this.abort();
    await this.#core.tell((runner) => runner.emit({ type: "session_shutdown", reason: "quit" })).catch(this.#core.onProblem);
    await this.#core.written;
    this.isClosing = true;
    await this.#harness.close(ctx);
  }
}

const outcomeOf = (answer: AssistantMessage | undefined) =>
  answer?.stopReason === "error" || answer?.stopReason === "aborted" ? answer.stopReason : "completed";
