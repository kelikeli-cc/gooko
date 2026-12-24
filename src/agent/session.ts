// One conversation of an agent: pi-durable keeps it and makes its requests; this drives it. A run starts with a message
// and ends when nothing is left to answer, so it can hold several of Durable's: a queued message, a second try after
// the context overflowed, or an extension's objection each go on in the same run. Durable itself asks again after an
// answer that failed. The rules are those of Pi's AgentSession (MIT), which Gooko's extensions and the server were
// written against.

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
  AgentDoc,
  AssistantEntry,
  type Conversation,
  createRegistry,
  type EntryDraft,
  Harness,
  LiveDoc,
  type Registry,
  type Submission,
  type SubmissionId,
  type SubmissionRecord,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { compactCommand } from "../shared/compact-command.ts";
import { Answers, callsOf, failedAnswer, outcomeOf, unansweredBecause } from "./answers.ts";
import { bindExtensions } from "./bind-extensions.ts";
import type { AgentEvent, AnswerOf, Disposition, QueueChange, QueuedId, QueueMode } from "./channel.ts";
import { Compactor } from "./compactor.ts";
import { Core, type CoreOptions, type CustomMessage, ctx, HARNESS, messageOf } from "./core.ts";
import { cutOffResults, endLeftover, goOnNote, isUnfinished, type LeftRun, leftWithScript } from "./cut-off.ts";
import { CODEMODE } from "./durable-tools.ts";
import { followHistory, readHistory, writeHeader } from "./history.ts";
import { fitPrompt, fitResult } from "./images.ts";
import { Instructions } from "./instructions.ts";
import type { ToolChoice } from "./loadout.ts";
import { MessageQueue, type Queued } from "./message-queue.ts";
import { customEntry, customInput, type Input, inputDraft, noteOf } from "./notes.ts";
import { withStream } from "./requests.ts";
import { Retries } from "./retries.ts";
import { Toolbox } from "./toolbox.ts";
import { entryDraft, messageDraft, type NewEntry, Transcript } from "./transcript.ts";

type Trigger = Parameters<ExtensionRunner["emitBeforeAgentStart"]>[0];
/** What the next requests of a run answer; "continue": what is there already. */
type Start = (Input & { readonly after?: readonly EntryDraft[] }) | "continue" | LeftRun;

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
  /** `goOn` comes next: a run with a script in it is left as it is until then. */
  readonly goesOn?: boolean | undefined;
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
  readonly #answers: Answers;
  readonly #retries: Retries;
  readonly #compactor: Compactor;
  readonly #tools: Toolbox;
  readonly #instructions: Instructions;
  /** The run its last agent died in, while it can still be taken up. */
  #left: LeftRun | undefined;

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

  private constructor(
    options: SessionOptions,
    harness: Harness,
    root: Conversation,
    registry: Registry,
    transcript: Transcript,
    loaded: readonly string[] | undefined,
  ) {
    this.#harness = harness;
    this.transcript = transcript;
    const core = new Core(root, transcript, options);
    this.#core = core;
    this.#queue = new MessageQueue((waiting) => core.emit({ type: "queue_update", waiting }));
    this.#compactor = new Compactor(core, () => this.#becameIdle());
    this.#answers = new Answers(core, {
      signal: () => this.#run?.stop.signal,
      turn: () => this.#turn,
      systemPrompt: () => this.#instructions.replacement,
      finished: (answer) => this.#gotAnswer(answer),
    });
    this.#retries = new Retries(core, { waitAsked: () => this.#answers.waitAsked, failed: () => this.#failed(), again: () => this.#again() });
    core.runner = bindExtensions(core, options.cwd, {
      loadout: () => this.#tools.loadout,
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
      executeTool: (callerId, name, args, options) => this.#tools.calls.execute(callerId, name, args, options),
    });
    this.#tools = new Toolbox(core, harness, registry, options.cwd, options.tools, {
      signal: () => this.#run?.stop.signal ?? AbortSignal.abort(),
      step: async (step) => {
        await core.tell((runner) => runner.emit(step as Parameters<ExtensionRunner["emit"]>[0]));
        core.emit(step as AgentEvent);
      },
      fit: (content) => fitResult(content, core),
      areLost: () => !this.#run || this.#left !== undefined,
      rounds: { afterTools: () => this.#turnEnded(), beforeRequest: () => this.#retries.beforeRequest() },
    });
    this.#instructions = new Instructions(core, options.cwd, this.#tools.loadout, loaded, (sections) => this.#tools.install(sections));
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
        settings: () => (session ? { ...HARNESS, retry: session.#retries.policy } : HARNESS),
        env: () => new NodeExecutionEnv({ cwd: options.cwd }),
        onReport: ({ error }) => options.onProblem(error),
      },
      ctx,
    );
    const root = await harness.root(ctx);
    await readHistory(root, transcript);
    followHistory(harness, transcript, {
      stored(entries) {
        if (session) session.#stored(entries);
      },
      // What is told of a failed answer reads it.
      committed: (changes) => session?.isStreaming && session.#retries.saw(changes),
      broken: (error) => session?.isClosing || options.onBroken(error),
    });
    await writeHeader(root, transcript, options);
    const modelTools = (await harness.snapshot(AgentDoc, root.id, ctx))?.modelTools;
    session = new Session(options, harness, root, registry, transcript, modelTools && "add" in modelTools ? modelTools.add : undefined);
    if (options.goesOn) session.#left = await leftWithScript(harness, root);
    if (!session.#left) await endLeftover(harness, session.#core);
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
    this.#tools.install();
    this.#tools.calls.startRound(message.stopReason === "toolUse" ? callsOf(message) : []);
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
    if (!this.#run) await this.#core.checkSignIn();
    if (stops !== this.#stops) return options.taken?.("stopped");
    if (this.#run) return this.#wait({ text: prompt, ...(images?.length ? { images } : {}) }, options);
    await this.#start({ messageType: "user", prompt, ...(images ? { images: [...images] } : {}) }, () => options.taken?.("started"));
  }

  /** Goes on with a turn its last agent died in; `taken`: whether there is something left to do in it. */
  async goOn(time: number, taken: (goesOn: boolean) => void): Promise<void> {
    if (this.#run || !isUnfinished(this.transcript.messages)) return taken(this.#run !== undefined);
    if (this.#left) return this.#start({ messageType: "custom", message: goOnNote(time) }, () => taken(true), this.#left);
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
    await this.#endLeft();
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
    else if (this.#run || this.#left) this.#atTurnEnd.push(message);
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
    return { content: await fitPrompt(item.text, item.images ?? [], this.#core) };
  }

  /** `takesUp`: goes on with that run where its agent left it, instead of saying `trigger` to the model. */
  async #start(trigger: Trigger, onStarted?: () => void, takesUp?: LeftRun): Promise<void> {
    this.#run = { stop: new AbortController(), busy: false, asked: [] };
    this.#retries.reset();
    this.#goesOn = false;
    let next: Start | undefined;
    try {
      if (!takesUp) await this.#endLeft();
      next = await this.#prepare(trigger, takesUp);
    } catch (error) {
      this.#run = undefined;
      this.#writeNotes();
      this.#becameIdle();
      throw error;
    }
    this.#writeNotes();
    onStarted?.();
    try {
      await this.#began();
      // The calls of the last answer have no results yet: nothing goes in between.
      if (!takesUp) await this.#instructions.tell();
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

  async #prepare(trigger: Trigger, takesUp?: LeftRun): Promise<Start> {
    const last = this.#core.lastMessage("assistant");
    if (last && !takesUp) await this.#compactor.check(last, false);
    const { base } = this.#instructions;
    const scripts = await this.#tools.scriptSection();
    if (scripts) base.sections[CODEMODE] = scripts;
    const { messages, systemPromptOptions } = await this.#core.tell((runner) => runner.emitBeforeAgentStart(trigger, base));
    this.#instructions.begin(systemPromptOptions, base);
    const input =
      trigger.messageType === "custom" ? customInput(trigger.message) : { content: await fitPrompt(trigger.prompt, trigger.images ?? [], this.#core) };
    if (takesUp) {
      this.#atTurnEnd.push(...messages.map(noteOf));
      return takesUp;
    }
    const notes = [...this.#forNextTurn.splice(0), ...messages.map(noteOf)];
    return { ...input, after: notes.map((note) => entryDraft(customEntry(note), this.transcript)) };
  }

  /** Has Durable answer until the model has nothing more to do. */
  async #go(start: Start): Promise<void> {
    await this.#core.written;
    const run = this.#run!;
    this.#answered = undefined;
    const id =
      typeof start === "object" && "submission" in start
        ? await this.#takeUp(start)
        : await this.#core.commit(async (tx) => {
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
    await this.#retries.told();
    await this.#core.told;
    if (this.#stopped) await this.#endWithout("Request was aborted", true);
    else if (!this.#answered && over?.status === "unanswered") await this.#endWithout(unansweredBecause(over), false);
  }

  /** Durable goes on with what it was doing; what cannot be done twice ends as cut off (`ToolCalls.explain`). */
  async #takeUp({ submission }: LeftRun): Promise<SubmissionId> {
    this.#tools.calls.startRound(callsOf(this.#core.lastMessage("assistant")), true);
    // The script goes on with the tools it started with.
    await this.#tools.allHere(this.#run!.stop.signal);
    this.#left = undefined;
    this.#harness.resume();
    return submission;
  }

  /** Nobody goes on with the run the last agent died in: it ends here. */
  async #endLeft(): Promise<void> {
    if (!this.#left) return;
    await endLeftover(this.#harness, this.#core);
    this.#left = undefined;
    this.#writeNotes();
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
    if (this.#left) return;
    for (const note of this.#atTurnEnd.splice(0)) this.#core.write(customEntry(note));
  }

  /** The tools of an answer are done and the model is about to be asked again. */
  async #turnEnded(): Promise<undefined> {
    this.#tools.calls.endRound();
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
      const cut = answer.stopReason === "length" ? callsOf(answer) : [];
      if (cut.length > 0) {
        for (const call of cut) await this.#core.append(messageDraft(await this.#tools.calls.refuseCut(call)));
        const steer = await this.#dequeue(["steer"], () => this.#beforeNextRequest());
        if (steer) return steer;
        await this.#beforeNextRequest();
        return "continue";
      }
      const queued = await this.#dequeue(["steer", "followUp"], () => this.#beforeNextRequest());
      if (queued) return queued;
      if (goOn) return "continue";
    }
    this.#ended(false);
    if (answer?.stopReason === "error") this.#retries.gaveUp(answer.errorMessage);
    const compacted = answer && (await this.#compactor.check(answer, true));
    const next = compacted ? "continue" : ((await this.#dequeue(["steer", "followUp"])) ?? (await this.#beforeSettling()));
    if (!next || (next === "continue" && this.#stopped)) return undefined;
    await this.#began();
    // What came meanwhile and may not wait goes with the request.
    return next === "continue" ? ((await this.#dequeue(["steer"])) ?? next) : next;
  }

  /** An answer failed, and Durable waits to ask for it again. */
  async #failed(): Promise<void> {
    const answer = this.#answered!;
    await this.#turnOver();
    this.#writeNotes();
    await this.#core.written;
    this.#ended(true);
    this.#core.omit(answer);
  }

  /**
   * That wait is over. What came meanwhile and may not wait goes with the request, whose model and tools Durable has
   * settled by now: an extension that changes them here does so for the one after.
   */
  async #again(): Promise<void> {
    if (this.#stopped) return;
    this.#answered = undefined;
    await this.#began();
    const steer = await this.#dequeue(["steer"]);
    if (steer) await this.#core.append(inputDraft(steer));
    await this.#core.written;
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
    this.#tools.calls.endRun();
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
      if (run.busy && !this.#tools.calls.running) await this.#core.root.abort(ctx);
    } else await this.#endLeft();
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
    // Left where it is, for the next agent to go on with: from here on nothing of it is stored, so nothing fails in it.
    const left = !this.#stopped && (await leftWithScript(this.#harness, this.#core.root));
    if (!left) await this.abort();
    else await this.#closeStore();
    await this.#core.tell((runner) => runner.emit({ type: "session_shutdown", reason: "quit" })).catch(this.#core.onProblem);
    if (!left) await this.#core.written.then(() => this.#closeStore());
  }

  #closeStore(): Promise<unknown> {
    this.isClosing = true;
    return this.#harness.close(ctx);
  }
}
