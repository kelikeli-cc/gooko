// Input-vs-attention resolution rules (docs/guardrails/runs-and-attention.md).
// Applied ONLY at the two effective moments: (1) Pi accepts a starting prompt (`started`), or (2) a queued input's
// entry lands in `entries` (one earlier moment: I4 on that page). Inputs refused or cancelled before Pi accepts them
// never resolve any attention item.

import type { InputIntent, InputOrigin } from "../protocol.ts";
import type { AttentionRow, AttentionStore } from "./store.ts";

export interface AcceptedInputEvent {
  readonly conversationId: string;
  readonly commandKey: string;
  readonly origin: InputOrigin;
  readonly intent: InputIntent;
  /** For `intent === "answer"`, the `attention.id` being answered. */
  readonly request?: string;
  /** Optional predicate restricting which open rows this input may supersede (e.g. chronology guard on entry sync). */
  readonly rowFilter?: (row: AttentionRow) => boolean;
}

/**
 * Applies the input-vs-attention rules once Pi has accepted the input (or its entry persisted).
 * Returns the attention rows resolved by this input (empty if none).
 */
export function applyInputToAttention(attention: AttentionStore, input: AcceptedInputEvent): AttentionRow[] {
  const allow = input.rowFilter;
  switch (input.intent) {
    case "chat":
    case "handover":
      // Owner chat & task handover supersede open `question` and `update`; leave `secret` untouched.
      if (input.origin !== "owner") return [];
      return attention.resolveConversation(
        input.conversationId,
        "superseded",
        input.commandKey,
        (row) => (row.kind === "question" || row.kind === "update") && (!allow || allow(row)),
      );

    case "answer": {
      if (input.origin !== "owner" || !input.request) return [];
      const resolved = attention.commitAnswerClaim(input.request, input.commandKey);
      return resolved ? [resolved] : [];
    }

    case "peer": {
      // A peer message resolves open `question`/`update` ONLY if that assistant was previously held
      // in `held_for`; leaves `secret` untouched.
      if (!input.origin.startsWith("assistant:")) return [];
      const peerConvId = input.origin.slice("assistant:".length);
      return attention.resolveConversation(
        input.conversationId,
        "superseded",
        input.commandKey,
        (row) => (row.kind === "question" || row.kind === "update") && row.heldFor.includes(peerConvId) && (!allow || allow(row)),
      );
    }

    case "secret_resume":
    case "job":
    case "pr_follow":
    case "notes_wake":
    case "greet":
      // Secret items resolve when the owner submits/cancels the card; background wakes never resolve attention.
      return [];
  }
}

/** Records `key` in a bounded applied-key set so an input never applies across both handoff and entry persistence. */
export function markAttentionKeyApplied(appliedKeys: Set<string>, key: string): boolean {
  if (appliedKeys.has(key)) return false;
  appliedKeys.add(key);
  if (appliedKeys.size > 200) {
    const oldest = appliedKeys.values().next().value;
    if (oldest !== undefined) appliedKeys.delete(oldest);
  }
  return true;
}

/** Applies surviving queued items that Pi started immediately during a queue mutation (Effective Moment #1). */
export function applyStartedQueueItemsToAttention(
  attention: AttentionStore,
  conversationId: string,
  startedItems: readonly { readonly commandKey: string; readonly sender?: { readonly conversationId: string }; readonly intent?: InputIntent }[],
  appliedKeys: Set<string>,
  lookupMeta: (key: string) => { readonly details?: { readonly kind: string; readonly request?: string } } | undefined,
): void {
  for (const started of startedItems) {
    if (!started.commandKey || !markAttentionKeyApplied(appliedKeys, started.commandKey)) continue;
    const meta = lookupMeta(started.commandKey);
    applyInputToAttention(attention, {
      conversationId,
      commandKey: started.commandKey,
      origin: started.sender ? `assistant:${started.sender.conversationId}` : "owner",
      intent: started.intent ?? "chat",
      ...(meta?.details?.kind === "answer" ? { request: meta.details.request } : {}),
    });
  }
}

function entryTimestampMs(entry: unknown): number | undefined {
  const rec = entry as { timestamp?: unknown; message?: { timestamp?: unknown } } | null;
  if (typeof rec?.message?.timestamp === "number" && Number.isFinite(rec.message.timestamp)) return rec.message.timestamp;
  if (typeof rec?.timestamp === "number" && Number.isFinite(rec.timestamp)) return rec.timestamp;
  if (typeof rec?.timestamp === "string") {
    const parsed = Date.parse(rec.timestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/** Collects attention IDs opened by tool calls strictly after index `fromIndex` in `added`. */
function collectLaterOpenedAttention(
  added: readonly { readonly entry: unknown }[],
  fromIndex: number,
): { readonly ids: Set<string>; readonly hasUpdateCall: boolean } {
  const ids = new Set<string>();
  let hasUpdateCall = false;
  for (let j = fromIndex + 1; j < added.length; j++) {
    const msg = (added[j]!.entry as { message?: { role?: string; toolName?: string; content?: unknown } } | null)?.message;
    if (!msg) continue;
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        const b = block as { type?: string; name?: string; id?: string } | null;
        if (b?.type !== "toolCall") continue;
        if (b.name === "ask_user" && typeof b.id === "string" && b.id) ids.add(b.id);
        if (b.name === "request_update") hasUpdateCall = true;
      }
    } else if (msg.role === "toolResult" && msg.toolName === "request_update" && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        const text = (block as { type?: string; text?: string } | null)?.text;
        if (typeof text !== "string") continue;
        try {
          const parsed = JSON.parse(text) as { request?: unknown };
          if (typeof parsed.request === "string" && parsed.request) ids.add(parsed.request);
        } catch {
          // ignore malformed tool result text
        }
      }
    }
  }
  return { ids, hasUpdateCall };
}

/** Applies newly persisted queued user entries to `AttentionStore` (Effective Moment #2, skipping `started` entries). */
export function applyPersistedEntriesToAttention(
  attention: AttentionStore,
  conversationId: string,
  added: readonly {
    readonly entryId: string;
    readonly entry: unknown;
    readonly commandKey?: string | null;
    readonly origin?: InputOrigin | null;
    readonly intent?: InputIntent | null;
  }[],
  appliedKeys: Set<string>,
  lookupMeta: (
    keys: readonly string[],
  ) => Map<string, { readonly disposition: string | null; readonly details?: { readonly kind: string; readonly request?: string } }>,
  options?: { readonly consumeQueuedUnmarkedOwnerChat?: () => boolean },
): void {
  const userKeys = added.flatMap((row) => ((row.entry as { message?: { role?: string } }).message?.role === "user" && row.commandKey ? [row.commandKey] : []));
  const cmdMeta = userKeys.length > 0 ? lookupMeta(userKeys) : undefined;
  for (let i = 0; i < added.length; i++) {
    const row = added[i]!;
    const role = (row.entry as { message?: { role?: string } }).message?.role;
    if (role !== "user" || !row.origin || !row.intent) continue;
    const cmdKey = row.commandKey;
    // Plain owner `chat` carries no command-key marker: only apply here when a queued plain chat is expected,
    // so `started` turns (already applied at handoff) and pre-restart entries never supersede cards opened after them.
    if (!cmdKey && row.origin === "owner" && row.intent === "chat" && options?.consumeQueuedUnmarkedOwnerChat && !options.consumeQueuedUnmarkedOwnerChat()) {
      continue;
    }
    const meta = cmdKey ? cmdMeta?.get(cmdKey) : undefined;
    if (cmdKey && (appliedKeys.has(cmdKey) || meta?.disposition === "started")) continue;
    if (cmdKey) markAttentionKeyApplied(appliedKeys, cmdKey);
    const request = meta?.details?.kind === "answer" ? meta.details.request : undefined;
    const later = collectLaterOpenedAttention(added, i);
    const entryTs = entryTimestampMs(row.entry);
    applyInputToAttention(attention, {
      conversationId,
      commandKey: cmdKey ?? row.entryId,
      origin: row.origin,
      intent: row.intent,
      ...(request ? { request } : {}),
      rowFilter: (openRow) =>
        !later.ids.has(openRow.id) && !(later.hasUpdateCall && openRow.kind === "update") && (entryTs === undefined || openRow.createdAt <= entryTs),
    });
  }
}
