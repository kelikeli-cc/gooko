// Size fitting for projected entries, pages, anchor windows, live drafts, live events, and unsent messages.
import { randomUUID } from "node:crypto";
import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { stripCommandKeyMarker } from "./gooko/input-format.ts";
import type { GookoHome } from "./home.ts";
import type { PiEvent, PiProcess } from "./pi/rpc.ts";
import { projectResources } from "./project.ts";
import { BASE_RULES } from "./prompt.ts";
import type { DraftToolCall, LiveDraft, LiveEvent, QueuedMessage, RetryStatus } from "./protocol.ts";
import { withScratch } from "./scratch.ts";
import { endedTool, isBlockIndex, runningParts, startedTool, streamedParts, tailedTool } from "./shared/draft-parts.ts";
import { safeSlice } from "./shared/message-format.ts";
import { toolStepOf } from "./shared/tool-step.ts";
import { WRAP_UP_TOOL } from "./shared/wrap-up.ts";
import type { ConversationRow, Store } from "./store.ts";

export function dedupeExtensionErrors(listener: (event: PiEvent) => void): (event: PiEvent) => void {
  const seen = new Set<string>();
  return (event) => {
    if (event.type === "turn_end" || event.type === "agent_settled") seen.clear();
    if (event.type === "extension_error") {
      const key = JSON.stringify([event.extensionPath, event.event, event.error]);
      if (seen.has(key)) return;
      seen.add(key);
    }
    listener(event);
  };
}

export function extensionErrorEntry({ extensionPath, event, error }: Extract<PiEvent, { type: "extension_error" }>) {
  return {
    id: `gooko:extension-error:${randomUUID()}`,
    type: "custom_message",
    customType: "gooko-extension-error",
    display: true,
    timestamp: new Date().toISOString(),
    content: fitStatusError(error),
    details: { extensionPath: safeSlice(extensionPath, 0, 1024), event: safeSlice(event, 0, 128) },
  };
}

function fitStatusError(error: string): string {
  return error.length > 2000 ? `${safeSlice(error, 0, 2000)}…` : error;
}

export function reduceRetryStatus(retry: RetryStatus | undefined, event: JsonAgentSessionEvent): RetryStatus | undefined {
  if (event.type === "auto_retry_start") {
    const { attempt, maxAttempts, delayMs, errorMessage } = event;
    return { attempt, maxAttempts, delayMs, errorMessage: fitStatusError(errorMessage) };
  }
  return event.type === "auto_retry_end" || event.type === "agent_settled" || (event.type === "agent_end" && !event.willRetry) ? undefined : retry;
}

/** Accepted commands missing from Pi's session are reported (`Store.unsentMessages`), not replayed automatically. True if there are any. */
export function interruptUndelivered(store: Store, id: string, inFlight: ReadonlySet<string>): boolean {
  const lost = store.undeliveredCommands(id, inFlight);
  for (const command of lost) store.setCommandState(command.key, "interrupted");
  return lost.length > 0;
}

export async function readPiEntries(pi: PiProcess, since?: string): Promise<readonly { id: string }[]> {
  try {
    return (await pi.call<{ entries: { id: string }[] }>({ type: "get_entries", ...(since ? { since } : {}) })).entries;
  } catch {
    // The cursor is not in this session (a new session file): take everything; known ids are skipped.
    return (await pi.call<{ entries: { id: string }[] }>({ type: "get_entries" })).entries;
  }
}

type BaseLaunch = { readonly args: readonly string[]; readonly appendSystemPrompt: string; readonly env?: Record<string, string> };

/** What a conversation's Pi child is started with: Gooko's launch (or the default), plus the search tools and its TMPDIR. */
export async function conversationLaunch<L extends BaseLaunch>(home: GookoHome, row: ConversationRow, hook?: (row: ConversationRow) => L | Promise<L>) {
  return withScratch(home, row.id, hook ? await hook(row) : defaultConversationLaunch(row));
}

/** Without Gooko's hooks (spikes): the base rules, and the project's resources for sessions. */
function defaultConversationLaunch(row: ConversationRow): { readonly args: readonly string[]; readonly appendSystemPrompt: string } {
  const project = row.kind === "session" ? projectResources(row.cwd) : { args: ["--no-approve"], appendSystemPrompt: undefined };
  return {
    args: project.args,
    appendSystemPrompt: [`You are running inside Gooko as a ${row.kind} conversation.`, BASE_RULES, project.appendSystemPrompt].filter(Boolean).join("\n\n"),
  };
}

const LIVE_TOOL_ARG_STR_CHARS = 4096;
const LIVE_TOOL_ARGS_BYTES = 16 * 1024;

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Caps large tool arguments (e.g. `write` file bodies) in live events and snapshots so streaming never spikes bandwidth. */
export function fitToolArgs(args: unknown): unknown {
  if (args === null || args === undefined) return args;
  const trim = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") {
      return value.length > LIVE_TOOL_ARG_STR_CHARS ? `${safeSlice(value, 0, LIVE_TOOL_ARG_STR_CHARS)}…` : value;
    }
    if (depth >= 4) return "[…]";
    if (Array.isArray(value)) return value.slice(0, 32).map((item) => trim(item, depth + 1));
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 32)) {
        out[k] = trim(v, depth + 1);
      }
      return out;
    }
    return value;
  };
  const trimmed = trim(args, 0);
  if (bytes(trimmed) <= LIVE_TOOL_ARGS_BYTES) return trimmed;
  if (trimmed && typeof trimmed === "object" && !Array.isArray(trimmed)) {
    const compact: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(trimmed as Record<string, unknown>)) {
      if (typeof v === "string") compact[k] = v.length > 256 ? `${safeSlice(v, 0, 256)}…` : v;
      else if (typeof v === "number" || typeof v === "boolean") compact[k] = v;
    }
    return compact;
  }
  return undefined;
}

/**
 * Projects a Pi session event down to the minimal payload clients consume:
 * strips multi-MB `tool_execution_end.result` & `message_start` attachments, drops unused `toolcall_delta` token storms
 * and per-token `usage`, and caps `tool_execution_start.args`. Returns `undefined` when clients have no handler for it.
 */
export function projectLiveEvent(event: JsonAgentSessionEvent): LiveEvent | undefined {
  if (isUnshownToolEvent(event)) return undefined;
  switch (event.type) {
    case "agent_start":
    case "agent_settled":
      return { type: event.type };
    case "message_start":
      return event.message?.role === "assistant" ? { type: "message_start", message: { role: "assistant" } } : undefined;
    case "message_update": {
      const update = event.assistantMessageEvent as { type?: string; contentIndex?: number; delta?: string; content?: string } | undefined;
      if (!update?.type || !isBlockIndex(update.contentIndex)) return undefined;
      const kind = update.type;
      if (
        kind !== "text_start" &&
        kind !== "text_delta" &&
        kind !== "text_end" &&
        kind !== "thinking_start" &&
        kind !== "thinking_delta" &&
        kind !== "thinking_end"
      ) {
        return undefined;
      }
      return {
        type: "message_update",
        assistantMessageEvent: {
          type: kind,
          contentIndex: update.contentIndex,
          ...(typeof update.delta === "string" ? { delta: update.delta } : {}),
          ...(typeof update.content === "string" ? { content: update.content } : {}),
        },
      };
    }
    case "tool_execution_start":
      return {
        type: "tool_execution_start",
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        args: fitToolArgs(event.args),
        step: toolStepOf(event.toolName, event.args),
      };
    case "tool_execution_update": {
      const tail = toolOutputTail(event.partialResult);
      return tail ? { type: "tool_execution_update", toolCallId: event.toolCallId, tail } : undefined;
    }
    case "tool_execution_end":
      return {
        type: "tool_execution_end",
        toolCallId: event.toolCallId,
        ...(typeof event.durationMs === "number" ? { durationMs: Math.round(event.durationMs) } : {}),
      };
    case "compaction_start":
      return { type: "compaction_start", reason: event.reason };
    case "compaction_end":
      return {
        type: "compaction_end",
        reason: event.reason,
        aborted: event.aborted,
        ...(event.errorMessage ? { errorMessage: event.errorMessage } : {}),
      };
    default:
      return undefined;
  }
}

const TAIL_CHARS = 160;

/** The last non-empty line a running tool printed so far (ANSI stripped, cut), shown as its live status. */
export function toolOutputTail(partial: unknown): string | undefined {
  const content = (partial as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return undefined;
  for (let i = content.length - 1; i >= 0; i--) {
    const block = content[i] as { type?: unknown; text?: unknown } | undefined;
    if (block?.type !== "text" || typeof block.text !== "string") continue;
    // Only the end matters: a long output is not split whole.
    const lines = block.text.slice(-4096).split(/\r?\n|\r/);
    for (let j = lines.length - 1; j >= 0; j--) {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal escape sequences
      const line = lines[j]!.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").trim();
      if (!line) continue;
      // Either cut can split a surrogate pair; a lone half is not valid JSON text for the apps.
      const whole = (line.length > TAIL_CHARS ? `${line.slice(0, TAIL_CHARS - 1)}…` : line).replace(/[\uD800-\uDFFF]/gu, "");
      if (whole) return whole;
    }
  }
  return undefined;
}

/** What is streaming, in a snapshot: its text and its running tools' args capped (the stored message replaces it anyway). */
export function fitDraft(draft: LiveDraft): LiveDraft {
  const cap = 256 * 1024;
  return {
    parts: draft.parts.map((part) => {
      if (part.type === "tool_call") return { ...part, args: fitToolArgs(part.args) };
      // The cut never leaves half of an emoji: a lone half is not valid JSON text for the apps, which drop the whole snapshot.
      return part.text.length > cap ? { ...part, text: `… ${safeSlice(part.text, part.text.length - cap)}` } : part;
    }),
    ...(draft.dock ? { dock: draft.dock } : {}),
  };
}

/** What is streaming with the unified dock object, for a snapshot. */
export function composeLiveDraft(base: LiveDraft, dock: NonNullable<LiveDraft["dock"]>): LiveDraft {
  return fitDraft({
    ...base,
    dock,
  });
}

/** As much text as a composer's draft keeps (`MAX_DRAFT_CHARS`, apps/desktop/src/drafts.ts). */
const UNSENT_TEXT_CHARS = 64 * 1024;

/** Unsent messages for the wire: the newest 20, the rest once those are taken back. Their text goes back into a composer, so it is not cut short. */
export function fitUnsent(messages: readonly QueuedMessage[]): QueuedMessage[] {
  return messages.slice(-20).map((m) => (m.text.length > UNSENT_TEXT_CHARS ? { ...m, text: safeSlice(m.text, 0, UNSENT_TEXT_CHARS) } : m));
}

/**
 * A call another tool made while it ran (`ctx.executeTool()`, as a codemode script does). It never reaches the model as a
 * tool call: like Pi's own interface, clients show it within the calling tool's row (its result's `nestedCalls`), not as
 * a row of its own.
 */
export function isNestedToolEvent(event: JsonAgentSessionEvent): boolean {
  return (
    (event.type === "tool_execution_start" || event.type === "tool_execution_update" || event.type === "tool_execution_end") &&
    event.parentToolCallId !== undefined
  );
}

/** A tool event clients do not show: a nested call (above), or `wrap_up`, whose arguments are the line under the reply. */
export function isUnshownToolEvent(event: JsonAgentSessionEvent): boolean {
  return (
    isNestedToolEvent(event) ||
    ((event.type === "tool_execution_start" || event.type === "tool_execution_update" || event.type === "tool_execution_end") &&
      event.toolName === WRAP_UP_TOOL)
  );
}

/** Keeps the answer being streamed and the running tools, for snapshots taken mid-run. */
export function reduceLiveDraft(draft: LiveDraft, event: JsonAgentSessionEvent): LiveDraft {
  if (isUnshownToolEvent(event)) return draft;
  if (event.type === "message_start" && event.message.role === "assistant") return { parts: runningParts(draft.parts) };
  if (event.type === "message_update") {
    const update = event.assistantMessageEvent as { type: string; contentIndex?: number; delta?: string; content?: string };
    const kind = update.type.startsWith("thinking") ? "thinking" : update.type.startsWith("text") ? "text" : undefined;
    if (!kind || update.contentIndex === undefined) return draft;
    return {
      parts: streamedParts(draft.parts, update.contentIndex, kind, { delta: update.delta, content: update.content, ended: update.type.endsWith("_end") }),
    };
  }
  if (event.type === "tool_execution_start") {
    const call: DraftToolCall = {
      type: "tool_call",
      callId: event.toolCallId,
      name: event.toolName,
      args: fitToolArgs(event.args),
      step: toolStepOf(event.toolName, event.args),
      startedAt: Date.now(),
    };
    return { ...draft, parts: startedTool(draft.parts, call) };
  }
  if (event.type === "tool_execution_update") {
    const parts = tailedTool(draft.parts, event.toolCallId, toolOutputTail(event.partialResult));
    return parts === draft.parts ? draft : { ...draft, parts };
  }
  if (event.type === "tool_execution_end") {
    const parts = endedTool(draft.parts, event.toolCallId);
    return parts === draft.parts ? draft : { ...draft, parts };
  }
  return draft;
}

export type CommandActor =
  | { readonly kind: "owner"; readonly continuation?: true }
  | { readonly kind: "assistant"; readonly conversationId: string }
  | { readonly kind: "system"; readonly ownerConversation?: string };

/** One settled run, as `HostHooks.settled` gets it. */
export interface SettledRun {
  readonly fromSeq: number;
  readonly aborted: boolean;
  readonly exited?: boolean;
  readonly actors: readonly CommandActor[];
  readonly abortedBy?: CommandActor;
  readonly decisionAnswerContinuation?: boolean;
}

const actorKey = (actor: CommandActor): string =>
  actor.kind === "owner" ? "owner" : actor.kind === "assistant" ? `assistant:${actor.conversationId}` : `system:${actor.ownerConversation ?? ""}`;

export function appendUniqueActor(list: CommandActor[], actor: CommandActor): void {
  const key = actorKey(actor);
  if (!list.some((existing) => actorKey(existing) === key)) list.push(actor);
}

/** Events forwarded live to watching clients (not stored; the stored message replaces them). */
export const LIVE = new Set([
  "agent_start",
  "agent_settled",
  "message_start",
  "message_update",
  "tool_execution_start",
  "tool_execution_update",
  "tool_execution_end",
  "queue_update",
  "compaction_start",
  "compaction_end",
]);

/**
 * Whether a running tool's new last output line goes to clients now: only when it changed, at most every 400 ms per
 * conversation. A line held back is not kept in the draft, so the next update with it still counts as a change.
 */
export function toolTailDue(state: { readonly draft: LiveDraft; tailSentAt?: number }, next: LiveDraft, now = Date.now()): boolean {
  if (next === state.draft || now - (state.tailSentAt ?? 0) < 400) return false;
  state.tailSentAt = now;
  return true;
}

/**
 * Keeps the newest output line the throttle held back and hands it to `flush` once the 400 ms window has passed, so a
 * tool that goes quiet still shows its last line. A line sent in the meantime clears it (the caller resets `heldTail`).
 */
export function holdToolTail<E>(state: { heldTail?: E; tailTimer?: ReturnType<typeof setTimeout> }, event: E, flush: (event: E) => void): void {
  state.heldTail = event;
  state.tailTimer ??= setTimeout(() => {
    state.tailTimer = undefined;
    const held = state.heldTail;
    state.heldTail = undefined;
    if (held) flush(held);
  }, 400);
  state.tailTimer.unref?.();
}
