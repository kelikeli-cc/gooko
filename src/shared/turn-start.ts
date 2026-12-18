// Where a turn begins: the one rule for every window a conversation is cut to, the host's snapshots and history pages
// (`alignedEntries` in src/conversation-runtime.ts) and the desktop's render window
// (apps/desktop/src/views/conversation/renderWindow.ts). A window that starts inside a turn shows its steps without the
// message that asked for them. A turn begins at the owner's message or at a trigger that woke the agent; a reply to
// questions does not begin one (it folds into the turn that asked them), nor does a greeting (never shown).

/**
 * Inputs whose stored user message does not begin a turn, by `entries.intent`. The host's side of `opensTurn` is
 * `turnStartBetween` in src/store-windows.ts: a user message without these intents, or a shown custom message that is a
 * trigger (a job or a PR follow-up waking the agent).
 */
export const NOT_TURN_START_INTENTS = ["answer", "greet"] as const;

/**
 * A window reaches back at most this many entries to where its turn began; a longer turn is cut where it is and the rest
 * comes a page at a time. No more than the desktop renders whole when it opens (`WINDOW_OPEN_OVER`), or the render
 * window would cut the turn again.
 */
export const TURN_REACH_MAX = 192;

/** Whether this projected entry begins a turn. */
export function opensTurn(entry: { readonly kind: string; readonly answers?: unknown }): boolean {
  return (entry.kind === "user" && !entry.answers) || entry.kind === "trigger";
}

/**
 * When a live turn began, as the apps count it: the run's opening (`ConversationInfo.runStartedAt`), or the stored
 * message that began the turn once it is there, whichever is later. Until that message is stored, the newest one that
 * is belongs to an earlier turn (hours ago, after a long pause). Without the run's time (a server from before it): no
 * start, so no count rather than a wrong one. `entries` oldest first; iOS repeats this in `LiveTurnStart.swift`.
 */
export function liveTurnStartedAt(
  runStartedAt: number | undefined,
  entries: readonly { readonly kind: string; readonly answers?: unknown; readonly timestamp?: number }[],
): number | undefined {
  if (runStartedAt === undefined) return undefined;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    const at = entry.timestamp;
    // Stored before the run opened: neither this nor anything older began it.
    if (typeof at === "number" && at < runStartedAt) return runStartedAt;
    if (opensTurn(entry)) return typeof at === "number" ? at : runStartedAt;
  }
  return runStartedAt;
}
