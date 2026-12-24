// One conversation of an agent: pi-durable keeps it and makes its requests; this drives it. A run starts with a message
// and ends when nothing is left to answer, so it can hold several of Durable's: a queued message, a second try after
// the context overflowed, or an extension's objection each go on in the same run. Durable itself asks again after an
// answer that failed. The rules are those of Pi's AgentSession (MIT), which Gooko's extensions and the server were
// written against.

import type { AssistantMessage, ImageContent } from "@earendil-works/pi-ai";
import { type CompactionResult, type ExtensionRunner, type SessionEntry, sessionEntryToContextMessages } from "@earendil-works/pi-coding-agent";
import {
  AssistantEntry,
  createRegistry,
  defineExtension,
  type EntryDraft,
  GenerationTask,
  type Harness,
  hook,
  LiveDoc,
  type Registry,
  type Submission,
  type SubmissionId,
  type SubmissionRecord,
  section,
  ToolTask,
  type Tx,
} from "@earendil-works/pi-durable";
import { compactCommand } from "../shared/compact-command.ts";
import { Answers, failedAnswer, unansweredBecause } from "./answers.ts";
import { bindExtensions, runCommand } from "./bind-extensions.ts";
import { Boundaries } from "./boundaries.ts";
import type { AgentEvent, AnswerOf, Disposition, QueueChange, QueuedId, QueuedPlace, QueueMode } from "./channel.ts";
import { Compactor } from "./compactor.ts";
import { Core, type CoreOptions, type CustomMessage, ctx, HARNESS } from "./core.ts";
import { cutOffResults, endLeftover, goOnNote, isUnfinished } from "./cut-off.ts";
import { fitPrompt, fitResult } from "./images.ts";
import { Instructions } from "./instructions.ts";
import { Loadout, type ToolChoice } from "./loadout.ts";
import { MessageQueue, type Queued, triggerOf, WaitingDoc } from "./message-queue.ts";
import { ModelChoice } from "./model-choice.ts";
import { customEntry, customInput, type Input, inputDraft } from "./notes.ts";
import { type OpenedStore, observe, openStore } from "./opened-store.ts";
import { withStream } from "./requests.ts";
import { Rests, restsOn } from "./rests.ts";
import { Retries } from "./retries.ts";
import { ToolCalls } from "./tool-calls.ts";
import { entryDraft, messageDraft, type Transcript } from "./transcript.ts";

const EXTENSION = "gooko";

type Trigger = Parameters<ExtensionRunner["emitBeforeAgentStart"]>[0];
/** What the next requests of a run answer; "continue": what is there already. */
type Start = (Input & { readonly after?: readonly EntryDraft[] }) | "continue";

export interface PromptOptionsIn {
  readonly images?: readonly ImageContent[] | undefined;
  /** Its name and place among the waiting messages when a turn is running; refused then without it. */
  readonly queue?: (Omit<QueuedPlace, "id"> & { readonly id?: string }) | undefined;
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
  /** It rested, was over for everyone, and only has to end: resolves then. */
  quiet?: PromiseWithResolvers<void>;
  /** Steers handed over between two requests. */
  readonly asked: { readonly submission: Submission; readonly input: Input }[];
}

export class Session {
  readonly transcript: Transcript;
  readonly choice: ModelChoice;
  readonly #core: Core;
  readonly #harness: Harness;
  readonly #registry: Registry;
  readonly #answers: Answers;
  readonly #retries: Retries;
  readonly #compactor: Compactor;
  readonly #loadout: Loadout;
  readonly #calls: ToolCalls;
  readonly #boundaries: Boundaries;
  readonly #rests: Rests<Run>;
  readonly #instructions: Instructions;

  /** None while the turn rests (`Rests`). */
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

  /** The answer just given, until the run has decided what follows from it. */
  #answered: AssistantMessage | undefined;

  private constructor(options: SessionOptions, { harness, root, transcript }: OpenedStore, registry: Registry) {
    this.#harness = harness;
    this.#registry = registry;
    this.transcript = transcript;
    const core = new Core(root, transcript, options);
    this.#core = core;
    this.#queue = new MessageQueue((waiting) => core.emit({ type: "queue_update", waiting }));
    this.#rests = new Rests(harness, core);
    this.#boundaries = new Boundaries(core, { queue: this.#queue, stopped: () => this.#stopped, writeNotes: () => this.#writeNotes() });
    this.#compactor = new Compactor(core, () => this.#becameIdle());
    this.#answers = new Answers(core, {
      signal: () => this.#run?.stop.signal,
      turn: () => this.#boundaries.turn,
      hiddenTools: () => this.#loadout.hidden,
      systemPrompt: () => this.#instructions.replacement,
      finished: (answer) => this.#gotAnswer(answer),
    });
    this.#retries = new Retries(core, { waitAsked: () => this.#answers.waitAsked, failed: () => this.#failed(), again: () => this.#again() });
    core.runner = bindExtensions(core, options.cwd, {
      loadout: () => this.#loadout,
      setModel: (model) => this.choice.setModel(model),
      setThinkingLevel: (level) => this.choice.setThinkingLevel(level),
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
      fit: (content) => fitResult(content, core),
      resting: () => this.restsOn !== undefined,
      rest: (callId) => this.#rest(callId),
      goesOn: () => this.#rests.goesOn(),
    });
    this.#instructions = new Instructions(core, options.cwd, this.#loadout, (sections) => this.#install(sections));
    this.#instructions.prepare();
    this.choice = new ModelChoice(core, () => this.#instructions.prepare());
  }

  static async open(options: SessionOptions): Promise<Session> {
    const registry = createRegistry();
    let session: Session | undefined;
    const store = await openStore({
      ...{ file: options.file, cwd: options.cwd, id: options.id, registry },
      models: withStream(options.services.modelRuntime, (...request) => session!.#answers.stream(...request)),
      settings: () => (session ? { ...HARNESS, retry: session.#retries.policy } : HARNESS),
      onReport: ({ error }) => options.onProblem(error),
    });
    const opened = new Session(options, store, registry);
    session = opened;
    observe(store, {
      stored: (entries) => opened.#stored(entries),
      // After all the entries: what is told of a failed answer reads it.
      committed: (changes) => opened.isStreaming && opened.#retries.saw(changes),
      onBroken: (error) => !opened.isClosing && options.onBroken(error),
    });
    const { harness, root } = store;
    opened.#queue.restore(await harness.snapshot(WaitingDoc, root.id, ctx));
    const live = await harness.snapshot(LiveDoc, root.id, ctx);
    const callId = restsOn(live);
    if (callId !== undefined) opened.#restAgain(callId, live!.run!.inputs);
    else if (live?.run) await endLeftover(harness, opened.#core);
    harness.resume();
    return opened;
  }

  // --- What there is ---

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

  get waiting(): QueuedPlace[] {
    return this.#queue.places;
  }

  /** The call a turn that rests waits for. */
  get restsOn(): string | undefined {
    return this.#rests.callId;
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

  #install(sections: Readonly<Record<string, string>>): void {
    this.#registry.install(
      defineExtension({
        name: EXTENSION,
        tools: this.#loadout.active.map((tool) => this.#calls.registration(tool)),
        sections: Object.entries(sections).map(([key, text]) => section(key, () => text, { tag: false })),
        hooks: [
          hook(GenerationTask, { afterTools: () => this.#turnEnded(), beforeRequest: () => this.#retries.beforeRequest() }),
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
    if (expand && (await runCommand(this.#core.runner, text))) return options.taken?.("handled");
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
    if (!this.#run) await this.choice.checkSignIn();
    if (stops !== this.#stops) return options.taken?.("stopped");
    if (this.#run) return this.#wait({ text: prompt, ...(images?.length ? { images } : {}) }, options);
    await this.#start({ messageType: "user", prompt, ...(images ? { images: [...images] } : {}) }, () => options.taken?.("started"));
  }

  /** Goes on with a turn its last agent died in; `taken`: whether there is something left to do in it. */
  async goOn(time: number, taken: (goesOn: boolean) => void): Promise<void> {
    if (this.#run) return taken(true);
    if (this.restsOn) return this.takeUp(taken);
    if (isUnfinished(this.transcript.messages)) {
      await this.#core.append(...cutOffResults(this.transcript.messages));
      return this.#start({ messageType: "custom", message: goOnNote(time) }, () => taken(true));
    }
    const left = await this.#nextQueued(["steer", "followUp"]);
    if (left) await this.#startQueued(left, () => taken(true));
    else taken(false);
  }

  /** For the running turn. Said to wait once it is in the store. */
  async #wait(message: { readonly text: string; readonly images?: readonly ImageContent[] }, { queue, taken }: PromptOptionsIn): Promise<void> {
    if (!queue) throw new Error("The agent is at work, and the message says nothing of waiting for it.");
    this.#queue.push({ ...queue, ...message });
    await this.#keepQueue();
    taken?.("queued");
  }

  /** `sent`: the message taken last is dealt with. */
  #keepQueue(sent = false): Promise<void> {
    return this.#core.commit((tx) => this.#queue.keep(tx, this.#core.root.id, sent));
  }

  // --- A turn that rests on a question ---

  /** All that is left to do is a question: the turn is over until its person answers, and the process may go. */
  #rest(callId: string): void {
    const run = this.#run;
    if (!run) return;
    this.#rests.begin(run, callId);
    // Stopped, or a message waits: the question's call ends like the others, and the turn goes on from there.
    if (this.#stopped || this.#queue.items.length > 0) {
      this.#rests.leave();
      return void this.#rests.wake(false).catch(this.#core.onProblem);
    }
    this.#run = undefined;
    this.#calls.endRound();
    for (const note of this.#atTurnEnd.splice(0)) void this.#writeAfterCalls(note).catch(this.#core.onProblem);
    this.#answers.settled();
    // The extensions hear nothing: to them the turn is still going on.
    this.#core.emit({ type: "agent_end", messages: [], willRetry: false });
    this.#core.emit({ type: "agent_settled", aborted: false });
    this.#becameIdle();
  }

  /** As the last process left it. */
  #restAgain(callId: string, inputs: readonly SubmissionId[]): void {
    const run: Run = { stop: new AbortController(), busy: true, asked: [] };
    this.#rests.begin(run, callId);
    void this.#drive(run, () => this.#answeredAll(run, inputs)).catch(this.#core.onProblem);
  }

  /** The person answered: the turn goes on with that. */
  async takeUp(taken: (goesOn: boolean) => void): Promise<void> {
    const run = this.#rests.leave();
    if (!run) return taken(false);
    this.#run = run;
    this.#calls.goOn();
    taken(true);
    await this.#began();
    // Told as at the start of any turn, after the answer: it may be another device and another day.
    this.#atTurnEnd.push(...(await this.#beforeStart({ messageType: "user", prompt: "" })));
    this.#loadout.stopAwaiting();
    await this.#rests.wake(true);
  }

  /** Something else comes first: the question's call ends as unanswered, and the turn with it. */
  async #endRest(): Promise<void> {
    const run = this.#rests.leave();
    if (!run) return;
    this.#settling = true;
    run.quiet = Promise.withResolvers();
    this.#run = run;
    this.#calls.goOn();
    await this.#rests.wake(false);
    await run.quiet.promise;
  }

  #endQuietly({ quiet }: Run): void {
    this.#calls.endRun();
    this.#run = undefined;
    this.#settling = false;
    quiet?.resolve();
    // What came meanwhile goes after what ended the turn, which begins now.
    setImmediate(() => {
      for (const next of this.#afterSettling.splice(0)) void next();
    });
  }

  /** A `/compact` the person sent. */
  async #compactByHand(instructions: string): Promise<void> {
    await this.#endRest();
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
      await this.#keepQueue(true);
    }
  }

  /** Done once the last run has settled. */
  #later(send: () => Promise<void>): Promise<void> {
    const done = Promise.withResolvers<void>();
    this.#afterSettling.push(() => send().then(done.resolve, done.reject));
    return done.promise;
  }

  async #sendCustom(message: CustomMessage, options: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" } = {}): Promise<void> {
    if (options.deliverAs === "nextTurn") this.#forNextTurn.push(message);
    else if (options.triggerTurn && this.#settling) await this.#later(() => this.#sendCustom(message, options));
    else if (this.#run && options.triggerTurn !== false) this.#queue.push({ mode: options.deliverAs ?? "steer", custom: message });
    else if (options.triggerTurn) await this.#start({ messageType: "custom", message });
    else if (this.#run) this.#atTurnEnd.push(message);
    else if (this.restsOn) await this.#writeAfterCalls(message);
    else this.#core.write(customEntry(message));
  }

  /** Not between a call and its result: Durable stores it now, and places it once the call has one. */
  #writeAfterCalls(note: CustomMessage): Promise<unknown> {
    return this.#core.root.submit({ type: "write", entry: entryDraft(customEntry(note), this.transcript) }, ctx);
  }

  async clearQueue(): Promise<QueuedId[]> {
    const withdrawn = this.#queue.clear();
    await this.#keepQueue();
    return withdrawn;
  }

  async arrangeQueue(order: readonly QueueChange[]): Promise<AnswerOf<"arrange_queue">> {
    const expanded = order.map((item) => (item.message === undefined ? item : { ...item, message: this.#instructions.expand(item.message) }));
    const arranged = this.#queue.arrange(expanded);
    await this.#keepQueue();
    return arranged;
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

  async #start(trigger: Trigger, onStarted?: () => void): Promise<void> {
    if (this.restsOn) await this.#endRest();
    const run: Run = { stop: new AbortController(), busy: false, asked: [] };
    this.#run = run;
    this.#retries.reset();
    this.#goesOn = false;
    let first: Start;
    try {
      first = await this.#prepare(trigger);
    } catch (error) {
      this.#run = undefined;
      this.#writeNotes();
      this.#becameIdle();
      throw error;
    }
    this.#writeNotes();
    onStarted?.();
    this.#loadout.stopAwaiting();
    await this.#drive(run, async () => {
      await this.#began();
      await this.#instructions.tell();
      await this.#go(first);
    });
  }

  /** From `first`, which has Durable answer, until nothing is left to do. */
  async #drive(run: Run, first: () => Promise<void>): Promise<void> {
    try {
      await first();
      while (!run.quiet) {
        const next = this.#stopped ? undefined : ((await this.#whatNext()) ?? (await this.#cameLate()));
        if (!next || (next === "continue" && this.#stopped)) break;
        await this.#go(next);
      }
    } finally {
      if (this.#stopped) this.#retries.gaveUp("Retry cancelled");
      this.#instructions.end();
      this.#writeNotes();
      await this.#core.written;
      if (run.quiet) this.#endQuietly(run);
      else await this.#settle();
    }
  }

  /** The model is at work; said again when it goes on after an answer that had ended the work. */
  async #began(): Promise<void> {
    this.#boundaries.begin();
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

  /** What the extensions add to a turn that begins, or goes on after a rest. */
  async #beforeStart(trigger: Trigger): Promise<CustomMessage[]> {
    const { base } = this.#instructions;
    const { messages, systemPromptOptions } = await this.#core.tell((runner) => runner.emitBeforeAgentStart(trigger, base));
    this.#instructions.begin(systemPromptOptions, base);
    return messages.map((message): CustomMessage => ({ ...message, role: "custom", content: message.content ?? [], timestamp: Date.now() }));
  }

  async #prepare(trigger: Trigger): Promise<Start> {
    const last = this.#core.lastMessage("assistant");
    if (last) await this.#compactor.check(last, false);
    const said = await this.#beforeStart(trigger);
    const input =
      trigger.messageType === "custom" ? customInput(trigger.message) : { content: await fitPrompt(trigger.prompt, trigger.images ?? [], this.#core) };
    const notes = [...this.#forNextTurn.splice(0), ...said];
    return { ...input, after: notes.map((note) => entryDraft(customEntry(note), this.transcript)) };
  }

  /** Has Durable answer until the model has nothing more to do. */
  async #go(start: Start): Promise<void> {
    await this.#core.written;
    const run = this.#run!;
    this.#answered = undefined;
    const id = await this.#core.commit(async (tx) => {
      await this.#queue.keep(tx, this.#core.root.id, true);
      if (start === "continue") return this.#core.root.admit(tx, { type: "continue" });
      const { content, entry, after = [] } = start;
      const admitted = await this.#core.root.admit(tx, { type: "input", content, ...(entry ? { entry } : {}) });
      for (const draft of after) await tx.appendEntry(this.#core.root.id, draft);
      return admitted;
    });
    run.busy = true;
    if (this.#stopped) await this.#core.root.abort(ctx);
    await this.#answeredAll(run, [id]);
  }

  /** Until Durable is done with what it was given. */
  async #answeredAll(run: Run, inputs: readonly SubmissionId[]): Promise<void> {
    let over: SubmissionRecord | undefined;
    for (const id of inputs) over = (await (await this.#harness.submission(id, ctx))?.wait(ctx).catch(this.#unlessClosing)) as SubmissionRecord | undefined;
    // A message handed over between two requests may have had to begin anew, where a tool ended the round for good.
    for (const { submission, input } of run.asked.splice(0)) {
      const end = await submission.wait(ctx);
      // Withdrawn by a Stop before it had its place.
      if (end.status === "unanswered" && end.entry === undefined) await this.#core.append(inputDraft(input));
      over = end;
    }
    run.busy = false;
    await this.#retries.told();
    if (run.quiet) return;
    await this.#core.told;
    if (this.#stopped) await this.#endWithout("Request was aborted", true);
    else if (!this.#answered && over?.status === "unanswered") await this.#endWithout(unansweredBecause(over), false);
  }

  /** A turn that rests when the store closes is the next process's: nothing more is done about it here. */
  readonly #unlessClosing = (error: unknown): Promise<never> => (this.isClosing ? new Promise(() => {}) : Promise.reject(error));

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
    const run = this.#run;
    if (!run) return undefined;
    if (!run.quiet) await this.#boundaries.turnOver(this.#answered);
    // The calls ended by themselves when the run was stopped; now the run does.
    if (this.#stopped || run.quiet) return void this.#core.root.abort(ctx).catch(this.#core.onProblem);
    this.#writeNotes();
    await this.#core.written;
    const input = await this.#dequeue(["steer"], () => this.#beforeNextRequest());
    if (!input) await this.#beforeNextRequest();
    else {
      const id = await this.#core.commit(async (tx) => {
        if (this.#stopped) return this.#place(tx, input);
        await this.#queue.keep(tx, this.#core.root.id, true);
        return this.#core.root.admit(tx, { type: "input", ...input, whenBusy: "steer" });
      });
      const submission = id === undefined ? undefined : await this.#harness.submission(id, ctx);
      if (submission) run.asked.push({ input, submission });
    }
    return undefined;
  }

  /** The message taken last goes into the conversation as it is, for a request that is made anyway. */
  async #place(tx: Tx, input: Input): Promise<undefined> {
    await this.#queue.keep(tx, this.#core.root.id, true);
    await tx.appendEntry(this.#core.root.id, inputDraft(input));
  }

  async #beforeNextRequest(): Promise<void> {
    await this.#compactor.beforeRequest();
    await this.#instructions.refresh();
  }

  /** The model has given its answer. What is left to do in this run, if anything? */
  async #whatNext(): Promise<Start | undefined> {
    const answer = this.#answered;
    const goOn = await this.#boundaries.turnOver(this.#answered);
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
    await this.#boundaries.turnOver(answer);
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
    if (steer) await this.#core.commit((tx) => this.#place(tx, steer));
    await this.#core.written;
  }

  /** The last word before the run ends: an extension may still object. */
  async #beforeSettling(): Promise<Start | undefined> {
    if (this.#stopped) return undefined;
    return (await this.#boundaries.beforeSettling(this.#answered)) ? "continue" : this.#dequeue(["steer", "followUp"]);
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
    await this.#startQueued(left);
  }

  #startQueued(left: Queued, onStarted?: () => void): Promise<void> {
    this.#queue.take(left);
    return this.#start(triggerOf(left), onStarted);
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
    await this.#endRest();
    return this.#compactor.byHand(instructions);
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
