// `Dock.next`: the quick replies the turn's last reply offers, while a
// tap would still answer it. Worked out from what is stored and what runs now, never kept: a restart works it out the
// same way. The to-do line itself stays on the message (`todo` in its projection).

import type { DockNext } from "./protocol.ts";
import { isTriggerIntent } from "./shared/timeline-events.ts";
import { replyWrapUp, wrapUpCallOf } from "./shared/wrap-up.ts";
import type { EntryRow } from "./store.ts";

/** How far back the last reply is looked for, past what may follow it (a compaction, a notice). */
export const DOCK_NEXT_REACH = 12;

const TRIGGER_TYPES = new Set(["gooko-job", "gooko-pr-follow"]);

/**
 * The replies the newest assistant message offers with the `wrap_up` it carries (`replyWrapUp`), if nothing has come
 * after it but, when the call is its own, that call's result: no other message, no trigger that woke the agent. A
 * compaction, a notice or a setting change after it does not count (the long-term assistant compacts right after a
 * turn). Not after a reply that broke off or failed.
 */
export function dockNextOf(rows: readonly EntryRow[]): DockNext | undefined {
  const results: { readonly callId?: string; readonly isError: boolean }[] = [];
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    const entry = row.entry as {
      type?: string;
      customType?: string;
      message?: { role?: string; content?: unknown; stopReason?: string; toolCallId?: string; isError?: boolean };
    };
    if (entry.type === "custom_message") {
      if ((row.intent && isTriggerIntent(row.intent)) || TRIGGER_TYPES.has(entry.customType ?? "")) return undefined;
      continue;
    }
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message?.role === "toolResult") {
      results.push({ callId: message.toolCallId, isError: message.isError === true });
      continue;
    }
    if (message?.role !== "assistant" || message.stopReason === "aborted" || message.stopReason === "error") return undefined;
    // The reply's own closing call is followed by its result; a reply written after the call is followed by nothing.
    const call = replyWrapUp(
      rows.map((r) => r.entry),
      i,
    );
    if (!call || call.value.replies.length === 0) return undefined;
    if (wrapUpCallOf(message.content)?.callId === call.callId) {
      const result = results.length === 1 ? results[0] : undefined;
      if (result?.callId !== call.callId || result.isError) return undefined;
    } else if (results.length > 0) return undefined;
    return { callId: call.callId, replies: call.value.replies };
  }
  return undefined;
}
