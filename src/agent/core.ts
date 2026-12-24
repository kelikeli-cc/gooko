// What the parts of a session share: the store it is kept in, the extensions that hear of everything, and the model.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { AgentSessionServices, ExtensionRunner, Skill } from "@earendil-works/pi-coding-agent";
import { AgentDoc, type Conversation, type EntryDraft, type HarnessSettings, type Tx } from "@earendil-works/pi-durable";
import type { AgentEvent } from "./channel.ts";
import { type AgentMessage, entryDraft, type NewEntry, type Transcript } from "./transcript.ts";

export const ctx = BACKGROUND_CONTEXT;

export type CustomMessage = Extract<AgentMessage, { role: "custom" }>;
export type StreamCall = Parameters<AgentSessionServices["modelRuntime"]["streamSimple"]>;

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** When to compact and what goes next is decided here, not by Durable. */
export const HARNESS: HarnessSettings = {
  compaction: { enabled: false },
  steeringMode: "one-at-a-time",
  afterFailedRun: "keep",
};

export interface CoreOptions {
  readonly services: AgentSessionServices;
  readonly emit: (event: AgentEvent) => void;
  readonly onProblem: (error: unknown) => void;
  /** The skills `/skill:name` finds, given those loaded at start: some may have been saved since. */
  readonly skillsByHand: (loaded: readonly Skill[]) => readonly Skill[];
}

export class Core {
  readonly root: Conversation;
  readonly transcript: Transcript;
  readonly emit: (event: AgentEvent) => void;
  readonly onProblem: (error: unknown) => void;
  readonly skillsByHand: CoreOptions["skillsByHand"];
  readonly settings: AgentSessionServices["settingsManager"];
  readonly models: AgentSessionServices["modelRuntime"];
  readonly resources: AgentSessionServices["resourceLoader"];
  runner!: ExtensionRunner;
  model: Model<string> | undefined;
  thinkingLevel: ModelThinkingLevel = "off";
  /** Everything told to the extensions goes one after the other. */
  #told: Promise<unknown> = Promise.resolve();
  /** Entries on their way into the store. */
  #writing: Promise<unknown> = Promise.resolve();

  constructor(root: Conversation, transcript: Transcript, { services, emit, onProblem, skillsByHand }: CoreOptions) {
    this.root = root;
    this.transcript = transcript;
    this.emit = emit;
    this.onProblem = onProblem;
    this.skillsByHand = skillsByHand;
    this.settings = services.settingsManager;
    this.models = services.modelRuntime;
    this.resources = services.resourceLoader;
  }

  /** Resolves once the extensions have heard all there is so far. */
  get told(): Promise<unknown> {
    return this.#told;
  }

  /** Resolves once everything written so far is stored. */
  get written(): Promise<unknown> {
    return this.#writing;
  }

  tell<T>(say: (runner: ExtensionRunner) => Promise<T>): Promise<T> {
    const said = this.#told.then(() => say(this.runner));
    this.#told = said.catch(() => undefined);
    return said;
  }

  /** One commit after another, in the order they were asked for. */
  commit<T>(change: (tx: Tx) => T | Promise<T>): Promise<T> {
    const done = this.#writing.then(() => this.root.commit(change, ctx));
    this.#writing = done.catch(() => undefined);
    return done;
  }

  append(...drafts: readonly EntryDraft[]): Promise<void> {
    return this.commit(async (tx) => {
      for (const draft of drafts) await tx.appendEntry(this.root.id, draft);
    });
  }

  /** Writes an entry without waiting for it: what follows (a request, another entry) waits. */
  write(entry: NewEntry): void {
    this.commit((tx) => tx.appendEntry(this.root.id, entryDraft(entry, this.transcript))).catch(this.onProblem);
  }

  /** The model does not read its failed answer again, nor what was said to the calls in it. */
  omit(answer: AssistantMessage): void {
    for (const { id } of this.transcript.withResults(answer)) this.write({ type: "context_edit", targetId: id, replacement: null });
  }

  /** Durable makes its requests with the model and level chosen here. */
  configure(): void {
    if (!this.model) return;
    const model = { provider: this.model.provider, modelId: this.model.id };
    const { thinkingLevel } = this;
    this.#writing = this.#writing.then(() => this.root.configure({ model, thinkingLevel }, ctx)).catch(this.onProblem);
  }

  /** Whether the model can be asked: a message to one that cannot is refused before it is stored. */
  async checkSignIn(): Promise<void> {
    if (!this.model) throw new Error("No model selected.");
    const { provider } = this.model;
    if (this.models.hasConfiguredAuth(provider) || (await this.models.checkAuth(provider))) return;
    if (this.models.isUsingOAuth(provider)) throw new Error(`Authentication failed for "${provider}". Credentials may have expired or network is unavailable.`);
    throw new Error(`No API key found for ${provider}.`);
  }

  /** The tools a search loaded are these from now on. */
  keepLoaded(names: readonly string[]): void {
    this.commit(async (tx) => {
      (await tx.doc(AgentDoc, this.root.id)).modelTools = { add: [...names] };
    }).catch(this.onProblem);
  }

  lastMessage<R extends AgentMessage["role"]>(role: R) {
    return this.transcript.messages.findLast((message): message is Extract<AgentMessage, { role: R }> => message.role === role);
  }
}
