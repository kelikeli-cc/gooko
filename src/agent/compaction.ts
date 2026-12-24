// When a conversation outgrows its model, and what of it is summarised. Durable has a compaction of its own; Gooko keeps
// Pi's, so a conversation is cut at the same place and its summary asks the same questions. pi-coding-agent exports the
// summary (`compact`) but not the choice of what to summarise, which is here (after core/compaction, MIT).
import { getCurrentSystemMessage, type Usage } from "@earendil-works/pi-ai";
import {
  calculateContextTokens,
  type compact,
  estimateTokens,
  type FileOperations,
  type ProjectedSessionEntry,
  type SessionEntry,
  sessionEntryToContextMessages,
} from "@earendil-works/pi-coding-agent";
import type { AgentMessage, Transcript } from "./transcript.ts";

export type CompactionPreparation = Parameters<typeof compact>[0];

/** The tokens an answer says its request took; undefined for an answer that failed or says nothing. */
function reportedUsage(message: AgentMessage): Usage | undefined {
  if (message.role !== "assistant" || message.stopReason === "aborted" || message.stopReason === "error") return undefined;
  return message.usage && calculateContextTokens(message.usage) > 0 ? message.usage : undefined;
}

const sumTokens = (messages: readonly AgentMessage[]) => messages.reduce((sum, message) => sum + estimateTokens(message), 0);

/** The last answer's own count plus an estimate of what came after it. */
export function contextTokens(messages: readonly AgentMessage[]): { tokens: number; usageMessage?: AgentMessage } {
  const last = messages.findLastIndex((message) => reportedUsage(message) !== undefined);
  if (last < 0) return { tokens: sumTokens(messages) };
  return { tokens: calculateContextTokens(reportedUsage(messages[last]!)!) + sumTokens(messages.slice(last + 1)), usageMessage: messages[last]! };
}

/** The same, unless the context was edited or compacted since that answer: then its count is of something else. */
export function projectedTokens({ projection, getBranch }: Pick<Transcript, "projection" | "getBranch">): { tokens: number; counted: boolean } {
  const { tokens, usageMessage } = contextTokens(projection.messages);
  if (usageMessage) {
    const source = projection.entries.find((entry) => entry.messages.includes(usageMessage))?.sourceEntry.id;
    const branch = getBranch();
    const changed = branch.findLastIndex((entry) => entry.type === "context_edit" || entry.type === "compaction");
    if (branch.findIndex((entry) => entry.id === source) > changed) return { tokens, counted: true };
  }
  const system = getCurrentSystemMessage(projection.messages);
  const others = projection.messages.filter((message) => message.role !== "system");
  return { tokens: sumTokens(system ? [system, ...others] : others), counted: false };
}

const startsTurn = (message: AgentMessage) => message.role !== "assistant" && message.role !== "toolResult" && message.role !== "system";
const canCutAt = (message: AgentMessage) => message.role !== "toolResult" && message.role !== "system";
const isCompaction = (entry: ProjectedSessionEntry) => entry.sourceEntry.type === "compaction";
const isTurnStart = (entry: ProjectedSessionEntry) => !isCompaction(entry) && entry.messages.some(startsTurn);
/** An entry the model would read, had an edit not taken it out. */
const isOmitted = (entry: ProjectedSessionEntry) =>
  entry.messages.length === 0 && entry.sourceEntry.type !== "context_edit" && sessionEntryToContextMessages(entry.sourceEntry).length > 0;

/** Whether nothing but failed answers taken out of the context follows the cut: they go with what is summarised. */
function onlyOmittedAfter(entries: readonly ProjectedSessionEntry[]): boolean {
  const omitted = new Set(entries.filter(isOmitted).map((entry) => entry.sourceEntry.id));
  const visible = (entry: ProjectedSessionEntry) =>
    entry.sourceEntry.type !== "context_edit" && sessionEntryToContextMessages(entry.sourceEntry).length > 0 && !isOmitted(entry);
  const replaced = entries.some(
    ({ sourceEntry }) => sourceEntry.type === "context_edit" && sourceEntry.replacement !== null && !omitted.has(sourceEntry.targetId),
  );
  const failedAnswer = entries.some((entry) => entry.sourceEntry.type === "message" && entry.sourceEntry.message.role === "assistant" && isOmitted(entry));
  return failedAnswer && !replaced && !entries.some((entry) => isCompaction(entry) || visible(entry));
}

/** The first entry to keep: about `keepTokens` of the newest, never starting at a tool result. */
function cutPoint(entries: readonly ProjectedSessionEntry[], start: number, keepTokens: number): { kept: number; turnStart: number } {
  const candidates = entries.flatMap((entry, index) => (index >= start && !isCompaction(entry) && entry.messages.some(canCutAt) ? [index] : []));
  if (candidates.length === 0) return { kept: start, turnStart: -1 };
  let kept = candidates[0]!;
  for (let index = entries.length - 1, tokens = 0; index >= start; index--) {
    const size = sumTokens(entries[index]!.messages);
    tokens += size;
    if (size === 0 || tokens < keepTokens) continue;
    kept = candidates.find((candidate) => candidate >= index) ?? candidates.at(-1)!;
    if (onlyOmittedAfter(entries.slice(kept + 1))) kept += 1;
    break;
  }
  while (kept > start && !isCompaction(entries[kept - 1]!) && entries[kept - 1]!.messages.length === 0) kept -= 1;
  const whole = entries[kept] !== undefined && isTurnStart(entries[kept]!);
  const turnStart = whole ? -1 : entries.findLastIndex((entry, index) => index <= kept && index >= start && isTurnStart(entry));
  return { kept, turnStart };
}

type Call = { readonly name: string; readonly arguments?: Record<string, unknown> | undefined };

function calledTools(message: AgentMessage): readonly Call[] {
  if (message.role === "toolResult") return (message.nestedCalls?.calls ?? []) as readonly Call[];
  return message.role === "assistant" ? message.content.filter((part) => part.type === "toolCall") : [];
}

function touchedFiles(messages: readonly AgentMessage[], previous: SessionEntry | undefined): FileOperations {
  const files: FileOperations = { read: new Set(), written: new Set(), edited: new Set() };
  if (previous?.type === "compaction" && !previous.fromHook) {
    const { readFiles = [], modifiedFiles = [] } = (previous.details ?? {}) as { readFiles?: string[]; modifiedFiles?: string[] };
    for (const path of readFiles) files.read.add(path);
    for (const path of modifiedFiles) files.edited.add(path);
  }
  const sets = { read: files.read, write: files.written, edit: files.edited };
  for (const { name, arguments: args } of messages.flatMap(calledTools)) {
    if (typeof args?.path === "string" && Object.hasOwn(sets, name)) sets[name as keyof typeof sets].add(args.path);
  }
  return files;
}

/** What a compaction now would summarise and keep; undefined when there is nothing to summarise. */
export function prepareCompaction(transcript: Transcript, settings: CompactionPreparation["settings"]): CompactionPreparation | undefined {
  if (transcript.getLeafEntry()?.type === "compaction") return undefined;
  const { entries } = transcript.projection;
  const previousIndex = entries.findIndex((entry) => isCompaction(entry) && entry.messages.length > 0);
  const previous = entries[previousIndex]?.sourceEntry;
  const start = previousIndex + 1;
  const { kept, turnStart } = cutPoint(entries, start, settings.keepRecentTokens);
  const firstKept = entries[kept]?.sourceEntry.id;
  if (!firstKept) return undefined;
  const isSplitTurn = turnStart !== -1;
  const read = (from: number, to: number) =>
    entries
      .slice(from, to)
      .filter((entry) => !isCompaction(entry))
      .flatMap((entry) => entry.messages.filter((message) => message.role !== "system"));
  const messagesToSummarize = read(start, isSplitTurn ? turnStart : kept);
  const turnPrefixMessages = isSplitTurn ? read(turnStart, kept) : [];
  if (messagesToSummarize.length === 0 && turnPrefixMessages.length === 0) return undefined;
  return {
    firstKeptEntryId: firstKept,
    messagesToSummarize,
    turnPrefixMessages,
    isSplitTurn,
    tokensBefore: projectedTokens(transcript).tokens,
    ...(previous?.type === "compaction" ? { previousSummary: previous.summary } : {}),
    fileOps: touchedFiles([...messagesToSummarize, ...turnPrefixMessages], previous),
    settings,
  };
}
