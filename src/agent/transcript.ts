// A conversation as the rest of Gooko knows it (Pi's session entries) over what pi-durable stores. Durable keeps the
// messages; what it has no kind for (a model change, a custom entry, a compaction) is stored whole as `gooko.entry`.
import {
  buildSessionContext,
  buildSessionProjection,
  convertToLlm,
  getLatestCompactionEntry,
  type SessionEntry,
  type SessionHeader,
  type SessionMessageEntry,
  type SessionProjection,
  sessionEntryToContextMessages,
} from "@earendil-works/pi-coding-agent";
import type { EntryDraft, EntryId, EntryRecord, JsonObject } from "@earendil-works/pi-durable";
import { AssistantEntry, SystemEntry, ToolResultEntry, UserEntry } from "@earendil-works/pi-durable";

type AssistantMessage = Extract<AgentMessage, { role: "assistant" }>;
export type AgentMessage = SessionMessageEntry["message"];
type ToolResult = Extract<AgentMessage, { role: "toolResult" }>;
/** An entry before it is stored: its id and its parent come from the store. */
export type NewEntry = SessionEntry extends infer E
  ? E extends SessionEntry
    ? Omit<E, "id" | "parentId" | "timestamp"> & { timestamp?: string }
    : never
  : never;

const OWN = "gooko.entry";
const SESSION = "gooko.session";
const KINDS = { user: UserEntry.kind, assistant: AssistantEntry.kind, system: SystemEntry.kind, toolResult: ToolResultEntry.kind } as const;
/** Where a tool result's own `details` go when Gooko has more to say about the call than Durable stores with it. */
const EXTRAS = "gooko:extras";

export interface ToolExtras {
  readonly nestedCalls?: ToolResult["nestedCalls"];
  /** Written for the model alone: the call was cut off by the end of its agent, and nothing was seen of it. */
  readonly hidden?: true;
}

/** JSON as it will be read back: no `undefined`, no class instances. */
export const plain = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));

/** A record of Gooko's own as Durable keeps it, and read back as what it was written as. */
export const toStored = (record: object): JsonObject => JSON.parse(JSON.stringify(record));
export const fromStored = <T>(data: unknown): T => data as T;

/** Details as they are stored: `extras` beside the tool's own. */
export function packDetails(details: unknown, extras: ToolExtras): unknown {
  const { nestedCalls, hidden } = extras;
  if (!nestedCalls && !hidden) return plain(details);
  return plain({ [EXTRAS]: { nestedCalls, hidden }, details });
}

function unpackDetails(details: unknown): { details: unknown; extras: ToolExtras } {
  if (typeof details !== "object" || details === null || !(EXTRAS in details)) return { details, extras: {} };
  const packed = fromStored<{ [EXTRAS]: ToolExtras; details?: unknown }>(details);
  return { details: packed.details, extras: packed[EXTRAS] };
}

/** A message's entry; one the server handed over says which (`QueuedId.id`). */
export type SentEntry = SessionMessageEntry & { readonly sentAs?: string };

const iso = (ms: number) => new Date(ms).toISOString();

/** When a message was written down: an answer carries the time its request started. */
function writtenAt(message: AgentMessage): string {
  const took = message.role === "assistant" ? (message.durationMs ?? 0) : 0;
  return iso(message.timestamp + took);
}

/** A tool result with the text the model was given for it, which Durable's own results do not have. */
function shownMessage(message: AgentMessage): { message: AgentMessage; hidden: boolean } {
  if (message.role !== "toolResult") return { message: { ...message }, hidden: false };
  const { details, extras } = unpackDetails(message.details);
  const { details: _packed, ...rest } = message;
  const shown = { ...rest, ...(details === undefined ? {} : { details }), ...(extras.nestedCalls ? { nestedCalls: extras.nestedCalls } : {}) };
  return { message: shown as ToolResult, hidden: extras.hidden === true };
}

export class Transcript {
  readonly file: string;
  #header: SessionHeader | undefined;
  readonly #entries: SessionEntry[] = [];
  readonly #byId = new Map<string, SessionEntry>();
  readonly #numbers = new Map<string, EntryId>();
  /** The calls of the tool round that is running, in the order the model made them; results that came early wait. */
  #round: string[] = [];
  readonly #early = new Map<string, { entry: SessionEntry; hidden: boolean }>();
  readonly #systems: EntryId[] = [];
  #projection: SessionProjection | undefined;

  constructor(file: string) {
    this.file = file;
  }

  /** Takes a stored entry in; returns what is new for a reader (results come in the order of their calls). */
  add(record: EntryRecord): SessionEntry[] {
    this.#projection = undefined;
    if (record.kind === SESSION) {
      this.#header = fromStored<SessionHeader>(record.data);
      return [];
    }
    if (record.kind === OWN) {
      const { id, ...entry } = fromStored<SessionEntry>(record.data);
      return [
        ...(entry.type === "compaction" ? this.#endRound() : []),
        this.#present({ ...entry, id: id ?? this.#name(record.id) } as SessionEntry, record.id),
      ];
    }
    const [stored] = record.model ?? [];
    if (stored?.role === "system") this.#systems.push(record.id);
    const data = record.data as { hidden?: true; pi?: { id: string; timestamp: string }; sentAs?: string } | undefined;
    if (!stored || data?.hidden) return [];
    const { message, hidden } = shownMessage(stored);
    const entry = {
      type: "message",
      id: data?.pi?.id ?? this.#name(record.id),
      parentId: null,
      timestamp: data?.pi?.timestamp ?? writtenAt(message),
      message,
      ...(data?.sentAs === undefined ? {} : { sentAs: data.sentAs }),
    } as SentEntry;
    this.#numbers.set(entry.id, record.id);
    if (message.role === "toolResult" && this.#round.includes(message.toolCallId)) {
      this.#early.set(message.toolCallId, { entry, hidden });
      return this.#releaseResults();
    }
    const shown = [...this.#endRound(), ...(hidden ? [] : [this.#present(entry, record.id)])];
    if (message.role === "assistant") this.#round = message.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : []));
    return shown;
  }

  /** Durable counts entries per conversation; Gooko's ids are told apart across them. */
  #name(number: EntryId): string {
    return `${this.getSessionId().slice(0, 8)}-${number}`;
  }

  #present(entry: SessionEntry, number: EntryId): SessionEntry {
    const placed = { ...entry, parentId: this.#entries.at(-1)?.id ?? null } as SessionEntry;
    this.#entries.push(placed);
    this.#byId.set(placed.id, placed);
    this.#numbers.set(placed.id, number);
    return placed;
  }

  #releaseResults(): SessionEntry[] {
    const shown: SessionEntry[] = [];
    for (let next = this.#round[0]; next !== undefined && this.#early.has(next); next = this.#round[0]) {
      const { entry, hidden } = this.#early.get(next)!;
      this.#round.shift();
      this.#early.delete(next);
      if (!hidden) shown.push(this.#present(entry, this.#numbers.get(entry.id)!));
    }
    return shown;
  }

  /** The conversation went on without some results (their agent died): the ones that did come are shown. */
  #endRound(): SessionEntry[] {
    const shown: SessionEntry[] = [];
    while (this.#round.length > 0) {
      shown.push(...this.#releaseResults());
      this.#round.shift();
    }
    return shown;
  }

  /** Durable's number of an entry. */
  number(id: string): EntryId | undefined {
    return this.#numbers.get(id);
  }

  /** The system messages from an entry on: a compaction puts one in their place. */
  systemsFrom(number: EntryId): EntryId[] {
    return this.#systems.filter((system) => system >= number);
  }

  /** What the model reads, entry by entry. */
  get projection(): SessionProjection {
    this.#projection ??= buildSessionProjection(this.#entries, undefined, this.#byId);
    return this.#projection;
  }

  get messages(): AgentMessage[] {
    return this.projection.messages;
  }

  /** The entry of an answer and what came after it; nothing when it is not stored. */
  from(answer: AssistantMessage): SessionEntry[] {
    const index = this.#entries.findLastIndex(
      (entry) => entry.type === "message" && entry.message.role === "assistant" && entry.message.timestamp === answer.timestamp,
    );
    return index < 0 ? [] : this.#entries.slice(index);
  }

  /** The entry of an answer and those of what its calls gave. */
  withResults(answer: AssistantMessage): SessionEntry[] {
    const [entry, ...later] = this.from(answer);
    if (!entry) return [];
    const calls = new Set(answer.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : [])));
    return [entry, ...later.filter((one) => one.type === "message" && one.message.role === "toolResult" && calls.has(one.message.toolCallId))];
  }

  since(id: string): SessionEntry[] | undefined {
    const index = this.#entries.findIndex((entry) => entry.id === id);
    return index < 0 ? undefined : this.#entries.slice(index + 1);
  }

  /** What the model would read with `drafts` at the end. */
  preview(drafts: readonly NewEntry[]) {
    const { entries: contextEntries, messages: contextMessages } = drafts.length > 0 ? this.#projectionWith(drafts) : this.projection;
    return { contextEntries, contextMessages, llmMessages: convertToLlm(contextMessages) };
  }

  #projectionWith(drafts: readonly NewEntry[]): SessionProjection {
    const branch = this.getEntries();
    for (const draft of drafts) {
      branch.push({ timestamp: iso(Date.now()), ...draft, id: `draft-${branch.length}`, parentId: branch.at(-1)?.id ?? null } as SessionEntry);
    }
    return buildSessionProjection(branch);
  }

  // What Pi's extensions read of a session (`ctx.sessionManager`).
  getHeader = () => this.#header ?? null;
  getCwd = () => this.#header?.cwd ?? process.cwd();
  getSessionId = () => this.#header?.id ?? "";
  getSessionFile = () => this.file;
  getEntries = () => [...this.#entries];
  getBranch = () => [...this.#entries];
  getEntry = (id: string) => this.#byId.get(id);
  getLeafEntry = () => this.#entries.at(-1);
  getLeafId = () => this.#entries.at(-1)?.id ?? null;
  getLatestCompaction = () => getLatestCompactionEntry(this.#entries);
  getSessionName = () => this.#entries.findLast((entry) => entry.type === "session_info")?.name;
  buildSessionProjection = () => this.projection;
  buildSessionContext = () => buildSessionContext(this.#entries);
}

/** The session's own record, first in every file. */
export const sessionDraft = (header: Omit<SessionHeader, "type">): EntryDraft => ({
  kind: SESSION,
  data: toStored({ type: "session", ...header }),
});

type Original = { readonly id: string; readonly timestamp: string };

/** A message as Durable stores it. `original` keeps the id and time of an entry that comes from elsewhere. */
export function messageDraft(message: AgentMessage, extra: { original?: Original; hidden?: true; edits?: EntryDraft["edits"] } = {}): EntryDraft {
  const kind = KINDS[message.role as keyof typeof KINDS];
  const model = convertToLlm([message]);
  const { original, hidden, edits } = extra;
  const data = toStored({ pi: original, hidden });
  return { kind, model: plain(model), ...(Object.keys(data).length > 0 ? { data } : {}), ...(edits?.length ? { edits } : {}) };
}

/** What an entry of ours adds to what the model reads. */
const modelText = (entry: SessionEntry) => plain(convertToLlm(sessionEntryToContextMessages(entry)));

/** Any other entry. */
export function entryDraft(entry: NewEntry & { id?: string }, transcript: Pick<Transcript, "number" | "getEntry">): EntryDraft {
  const stamped = { ...entry, timestamp: entry.timestamp ?? iso(Date.now()) } as SessionEntry;
  const draft = { kind: OWN, data: toStored(stamped) };
  if (stamped.type === "compaction") {
    // Pi keeps nothing before a compaction that names an entry it does not have (a damaged old file).
    const head = transcript.number(stamped.firstKeptEntryId) ?? "self";
    const { systemMessage: _system, ...summary } = stamped;
    return { ...draft, head, model: modelText(summary) };
  }
  if (stamped.type === "context_edit") {
    const target = transcript.number(stamped.targetId);
    const edited = transcript.getEntry(stamped.targetId);
    if (target === undefined || !edited) return draft;
    if (stamped.replacement === null) return { ...draft, edits: [{ target, action: "omit" }] };
    const messages = buildSessionProjection([
      { ...edited, parentId: null },
      { ...stamped, id: "edit", parentId: edited.id },
    ]).messages;
    return { ...draft, edits: [{ target, action: "replace", messages: plain(convertToLlm(messages)) }] };
  }
  const model = modelText(stamped);
  return model.length > 0 ? { ...draft, model } : draft;
}

/** A compaction, and after it the one system message the model reads from then on, with all that was said before the cut and after it. */
export function compactionDrafts(
  entry: Extract<NewEntry, { type: "compaction" }> & { id?: string },
  transcript: Pick<Transcript, "number" | "getEntry" | "systemsFrom">,
): EntryDraft[] {
  const draft = entryDraft(entry, transcript);
  if (!entry.systemMessage) return [draft];
  const edits = (typeof draft.head === "number" ? transcript.systemsFrom(draft.head) : []).map((target) => ({ target, action: "omit" as const }));
  return [draft, messageDraft(entry.systemMessage, { hidden: true, edits })];
}
