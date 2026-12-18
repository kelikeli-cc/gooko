// Pure live-event reducer for GookoClient's per-conversation ConversationView.
import type { Dock, LiveEvent, McpSignInNotice, PendingDecision, PendingSecretRequest, RoutineSecretNotice } from "../../../src/protocol.ts";
import { endedTool, runningParts, startedTool, streamedParts, tailedTool } from "../../../src/shared/draft-parts.ts";
import type { ConversationView } from "./clientTypes.ts";

/** What `reduceClientLiveEvent` takes: the protocol's `live` event. */
export type ClientLiveEvent = LiveEvent;

let nextCompactionErrorId = 0;

/** Extracts the active question/update card from `Dock.attention`, if any. */
export function dockDecisionOf(dock: Dock | undefined): PendingDecision | undefined {
  const item = dock?.attention.find((entry) => entry.kind === "question" || entry.kind === "update");
  if (!item) return undefined;
  if (item.kind === "question") {
    return {
      callId: item.payload.callId,
      questions: item.payload.questions,
      ...(item.submitting ? { submitting: true } : {}),
      ...(item.inTurn ? { inTurn: true } : {}),
    };
  }
  return {
    callId: item.id,
    questions: [],
    update: item.payload,
    ...(item.submitting ? { submitting: true } : {}),
  };
}

/** Extracts the active secret request card from `Dock.attention`, if any. */
export function dockSecretOf(dock: Dock | undefined): PendingSecretRequest | undefined {
  const item = dock?.attention.find((entry) => entry.kind === "secret");
  return item ? item.payload : undefined;
}

/** Extracts non-blocking routine missing-secret notices from `Dock.notices`. */
export function dockRoutineSecretsOf(dock: Dock | undefined): RoutineSecretNotice[] {
  if (!dock?.notices.length) return [];
  const out: RoutineSecretNotice[] = [];
  for (const notice of dock.notices) {
    if (notice.kind === "routine_secret") out.push({ routine: notice.routine, name: notice.name, secrets: notice.secrets });
  }
  return out;
}

/** Extracts non-blocking MCP sign-in notices from `Dock.notices`. */
export function dockMcpSignInsOf(dock: Dock | undefined): McpSignInNotice[] {
  if (!dock?.notices.length) return [];
  const out: McpSignInNotice[] = [];
  for (const notice of dock.notices) {
    if (notice.kind === "mcp_signin") {
      out.push({ server: notice.server, at: notice.at, ...(notice.resumes !== undefined ? { resumes: notice.resumes } : {}) });
    }
  }
  return out;
}

export function reduceClientLiveEvent(view: ConversationView, event: LiveEvent): ConversationView {
  const draft = view.draft;
  if (event.type === "compaction_start") {
    const reason = event.reason;
    return {
      ...view,
      state: { ...view.state, compacting: true, ...(reason ? { compactionReason: reason } : {}) },
    };
  }
  if (event.type === "compaction_end") {
    const aborted = Boolean(event.aborted);
    const errorMessage = typeof event.errorMessage === "string" ? event.errorMessage.trim() : "";
    const { compacting: _c, compactionReason: _r, ...restState } = view.state;
    return {
      ...view,
      state: restState,
      ...(!aborted && errorMessage ? { compactionError: { id: ++nextCompactionErrorId, message: errorMessage } } : {}),
    };
  }
  if (event.type === "message_start" && event.message.role === "assistant") return { ...view, draft: { ...draft, parts: runningParts(draft.parts) } };
  if (event.type === "message_update") {
    const update = event.assistantMessageEvent;
    const kind = update.type.startsWith("thinking") ? "thinking" : update.type.startsWith("text") ? "text" : undefined;
    if (!kind || update.contentIndex === undefined) return view;
    const parts = streamedParts(draft.parts, update.contentIndex, kind, { delta: update.delta, content: update.content, ended: update.type.endsWith("_end") });
    return { ...view, draft: { ...draft, parts } };
  }
  if (event.type === "tool_execution_start") {
    const call = { type: "tool_call" as const, callId: event.toolCallId, name: event.toolName, args: event.args, step: event.step, startedAt: Date.now() };
    return { ...view, draft: { ...draft, parts: startedTool(draft.parts, call) } };
  }
  if (event.type === "tool_execution_update") {
    const parts = tailedTool(draft.parts, event.toolCallId, event.tail);
    return parts === draft.parts ? view : { ...view, draft: { ...draft, parts } };
  }
  if (event.type === "tool_execution_end") {
    const parts = endedTool(draft.parts, event.toolCallId);
    return parts === draft.parts ? view : { ...view, draft: { ...draft, parts } };
  }
  if (event.type === "gooko_interrupted") return { ...view, interrupted: [...view.interrupted, ...event.messages] };
  if (event.type === "gooko_dock" && event.dock) {
    return { ...view, draft: { ...draft, dock: event.dock } };
  }
  return view;
}
