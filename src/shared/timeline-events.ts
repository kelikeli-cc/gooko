// Canonical placement policy for every non-human timeline entry in Gooko:
// - `CUSTOM_MESSAGE_POLICIES`: every Pi `custom_message` (`customType`)
// - `INTENT_POLICIES`: every `InputIntent` recorded on `commands` / `entries` (P2)
//
// `scripts/guard.mjs` checks that every `customType` and `intent` emitted in `src/` or `extensions/` is
// registered here. System events are NEVER right-aligned user bubbles: they either stay hidden, fold into the turn's
// collapsed process header (`turn-trigger`), or sit as one quiet left-aligned line (`quiet-line`).
//
// Keep zero Node.js imports here so Vite can bundle it directly into the desktop renderer.

import type { EntryFrom, InputDetails, InputIntent, JobOutcomeDetail, PendingNoteSummary, QueuedSender, SecretOutcomeDetail } from "../protocol.ts";

/**
 * Where a timeline event belongs in the conversation view (docs/design-system.md §10):
 * - `hidden`: runtime plumbing / housekeeping, never shown in the chat timeline.
 * - `turn-trigger`: system wake-up folded into the following assistant turn's collapsed process header (or one quiet
 *   left-aligned line if no reply followed yet).
 * - `quiet-line`: one muted left-aligned collapsible line (`NotesLine`), details one click away.
 * - `content`: reader-facing content (routine report, delegation result cards).
 * - `status`: actionable error or interruption strip.
 * - `user`: right-aligned user/peer message bubble or decision answer receipt.
 */
export type TimelineSurface = "hidden" | "turn-trigger" | "quiet-line" | "content" | "status" | "user";

export interface TimelineEventPolicy {
  /** Placement in long-lived assistant conversations (`main`, `assistant`). */
  readonly inAssistant: TimelineSurface;
  /** Placement in coding sessions (`session`). */
  readonly inSession: TimelineSurface;
  /** Short rationale for reviewers and future contributors. */
  readonly why: string;
}

/** Every `customType` emitted by server or extensions (`scripts/guard.mjs` enforces completeness). */
export const CUSTOM_MESSAGE_POLICIES = {
  "gooko-client-context": {
    inAssistant: "hidden",
    inSession: "hidden",
    why: "Device, host LAN, and date metadata for the model only",
  },
  "gooko-reply-language": {
    inAssistant: "hidden",
    inSession: "hidden",
    why: "Per-turn reply language reminder for the model only",
  },
  "gooko-memory-recall": {
    inAssistant: "hidden",
    inSession: "hidden",
    why: "Automatic per-turn memory snippets injected for the model only",
  },
  "gooko-memory-flush": {
    inAssistant: "hidden",
    inSession: "hidden",
    why: "Pre-compaction memory flush nudge for the model only",
  },
  "gooko-history-hint": {
    inAssistant: "hidden",
    inSession: "hidden",
    why: "Tells a compacted session's model where the original messages are",
  },
  "gooko-settle-check": {
    inAssistant: "hidden",
    inSession: "hidden",
    why: "Points a second read of a session's run raised before it settled, for the session's model only",
  },
  "gooko-greet": {
    inAssistant: "hidden",
    inSession: "hidden",
    why: "Opening greeting trigger for a brand-new assistant",
  },
  "gooko-dream": {
    inAssistant: "quiet-line",
    inSession: "hidden",
    why: "Explicit `/gooko-dream` confirmation (automatic passes stay silent)",
  },
  "gooko-notes": {
    inAssistant: "content",
    inSession: "quiet-line",
    why: "Delegation result cards, routine findings, or quiet wake notes; idle internal notes stay hidden",
  },
  "gooko-job": {
    inAssistant: "turn-trigger",
    inSession: "turn-trigger",
    why: "Background command completion custom message; folded into the turn process header",
  },
  "gooko-pr-follow": {
    inAssistant: "turn-trigger",
    inSession: "turn-trigger",
    why: "PR follow-up custom message; folded into the turn process header",
  },
  "gooko-routine-result": {
    inAssistant: "content",
    inSession: "content",
    why: "Scheduled report delivered directly for the person to read",
  },
  "gooko-extension-error": {
    inAssistant: "status",
    inSession: "status",
    why: "Extension failure the person needs to notice",
  },
} as const satisfies Record<string, TimelineEventPolicy>;

export type CustomMessageType = keyof typeof CUSTOM_MESSAGE_POLICIES;

/** Every `InputIntent` recorded on commands/entries (`scripts/guard.mjs` enforces completeness). */
export const INTENT_POLICIES = {
  chat: {
    inAssistant: "user",
    inSession: "user",
    why: "The person's own message",
  },
  answer: {
    inAssistant: "user",
    inSession: "user",
    why: "Structured decision card submission from the person",
  },
  peer: {
    inAssistant: "user",
    inSession: "user",
    why: "Delegated prompt or reply from another assistant (rendered with peer eyebrow)",
  },
  handover: {
    inAssistant: "quiet-line",
    inSession: "quiet-line",
    why: "Task hand-over from the Tasks page; rendered as a quiet action line without internal IDs",
  },
  job: {
    inAssistant: "turn-trigger",
    inSession: "turn-trigger",
    why: "Background command completion wakes the conversation; folded into the turn process header",
  },
  pr_follow: {
    inAssistant: "turn-trigger",
    inSession: "turn-trigger",
    why: "PR follow-up activity wakes the session; folded into the turn process header",
  },
  secret_resume: {
    inAssistant: "turn-trigger",
    inSession: "turn-trigger",
    why: "Secret authorization or cancellation wake-up; folded into the following turn's process header",
  },
  notes_wake: {
    inAssistant: "content",
    inSession: "quiet-line",
    why: "Background notes wake-up delivered via custom message",
  },
  greet: {
    inAssistant: "hidden",
    inSession: "hidden",
    why: "Opening greeting trigger for a brand-new assistant",
  },
} as const satisfies Record<InputIntent, TimelineEventPolicy>;

/** Whether a user entry with this `intent` renders as a system/quiet trigger rather than a user/peer bubble. */
export function isTriggerIntent(intent: InputIntent | null | undefined): boolean {
  if (!intent) return false;
  const surface = INTENT_POLICIES[intent]?.inAssistant;
  return surface === "turn-trigger" || surface === "quiet-line";
}

/**
 * Whether handed notes (a `gooko-notes` entry's details, or its `rest`) carry what the person reads as their headline:
 * a routine's finding or a message from another person's Gooko (src/sessions/news.ts notesHeadline).
 */
export function hasNotesHeadline(part: { readonly finding?: unknown; readonly member?: unknown } | undefined): boolean {
  return Boolean(part && typeof part === "object" && (part.finding || part.member));
}

export function isSystemSender(sender: QueuedSender | undefined): sender is QueuedSender & { readonly kind: "system" } {
  return sender?.kind === "system";
}

export interface TimelineEntryLike {
  readonly type: string;
  readonly customType?: string;
  readonly display?: boolean;
  readonly content?: unknown;
  readonly details?: {
    readonly mode?: unknown;
    readonly cards?: unknown;
    readonly rest?: unknown;
    readonly suggestionIds?: unknown;
    readonly finding?: unknown;
    readonly member?: unknown;
  };
}

/**
 * Whether a stored `custom_message` should be omitted from the conversation timeline.
 * In long-lived assistants (`main` / `assistant`), `gooko-notes` stays visible only when it carries
 * delegation result cards, waiting task suggestions, a routine finding, or a cross-member message;
 * internal operational wake-ups (MCP ready, setup retry, restart recovery) stay out of the chat stream.
 */
export function isHiddenCustomMessage(entry: TimelineEntryLike, longTerm: boolean): boolean {
  if (entry.type !== "custom_message") return false;
  if (!entry.display) return true;
  const customType = entry.customType;
  if (customType && Object.hasOwn(CUSTOM_MESSAGE_POLICIES, customType)) {
    const policy = CUSTOM_MESSAGE_POLICIES[customType as CustomMessageType];
    const surface = longTerm ? policy.inAssistant : policy.inSession;
    if (surface === "hidden") return true;
  }
  if (customType === "gooko-notes" && longTerm) {
    const hasCards = Array.isArray(entry.details?.cards) && entry.details.cards.length > 0;
    if (hasCards) return false;
    const hasSuggestions = Array.isArray(entry.details?.suggestionIds) && entry.details.suggestionIds.length > 0;
    if (hasSuggestions) return false;
    return !hasNotesHeadline(entry.details);
  }
  return false;
}

/**
 * Whether the leftover `rest` text beneath `RunResultCards` in a `gooko-notes` entry is worth showing.
 * In long-lived assistants, only routine findings and cross-member messages surface alongside result cards.
 */
export function isVisibleNotesRest(entry: TimelineEntryLike, longTerm: boolean): boolean {
  const rest = entry.details?.rest as { readonly text?: unknown; readonly finding?: unknown; readonly member?: unknown } | undefined;
  if (typeof rest?.text !== "string" || !rest.text.trim()) return false;
  if (Array.isArray(entry.details?.suggestionIds) && entry.details.suggestionIds.length > 0) return true;
  return !longTerm || hasNotesHeadline(rest);
}

/**
 * Filters pending unread notes at the bottom of a long-lived assistant conversation:
 * only routine findings stay visible before the next turn; internal status notes wait silently for the model.
 */
export function visiblePendingNotes(notes: readonly PendingNoteSummary[], longTerm: boolean): readonly PendingNoteSummary[] {
  if (!longTerm) return notes;
  return notes.filter((note) => note.routine !== undefined);
}

export type ParsedJobOutcome = JobOutcomeDetail;

export type ParsedSystemTrigger =
  | {
      readonly kind: "jobs";
      readonly name: string;
      readonly jobs: readonly JobOutcomeDetail[];
      readonly failed: boolean;
      readonly rawBody: string;
    }
  | {
      readonly kind: "pr-follow";
      readonly name: string;
      readonly prNumbers: readonly number[];
      readonly failedChecks: number;
      readonly hasConflict: boolean;
      readonly commentCount: number;
      readonly summaryBody: string;
      readonly rawBody: string;
    }
  | {
      readonly kind: "task-handover";
      readonly name: string;
      readonly title: string;
      readonly project?: string;
      readonly rawBody: string;
    }
  | {
      readonly kind: "secret";
      readonly name: string;
      readonly items: readonly SecretOutcomeDetail[];
      readonly rawBody: string;
    }
  | {
      readonly kind: "system";
      readonly name: string;
      readonly rawBody: string;
    };

/** Whether a system trigger should fold into the following assistant turn's process header (`turn-trigger`) vs stay as its own quiet line (`quiet-line`). */
export function shouldAbsorbTrigger(trigger: ParsedSystemTrigger): boolean {
  return trigger.kind !== "task-handover";
}

/** Converts a peer `EntryFrom` into the `QueuedSender` shape expected by avatar/eyebrow components. */
export function peerSenderFromEntry(from: EntryFrom | undefined): QueuedSender | undefined {
  if (from?.intent !== "peer") return undefined;
  const conversationId = from.conversationId ?? (from.origin.startsWith("assistant:") ? from.origin.slice("assistant:".length) : "");
  const id = from.id ?? conversationId;
  const name = from.name ?? id;
  if (!id || !name) return undefined;
  return { kind: "assistant", id, conversationId, name };
}

/**
 * Builds a structured `ParsedSystemTrigger` directly from server-supplied `intent` and `details` (D9/D10/D21).
 * Pre-P2 history entries without `details` degrade cleanly to a generic one-line notice with expandable raw body.
 */
export function buildSystemTrigger(input: {
  readonly intent?: InputIntent;
  readonly name?: string;
  readonly details?: InputDetails;
  readonly rawBody: string;
}): ParsedSystemTrigger {
  const { intent, details, rawBody } = input;
  const name = input.name || "System";
  if (details?.kind === "job") {
    return { kind: "jobs", name, jobs: details.jobs, failed: details.failed, rawBody };
  }
  if (details?.kind === "pr_follow") {
    return {
      kind: "pr-follow",
      name,
      prNumbers: details.prNumbers,
      failedChecks: details.failedChecks,
      hasConflict: details.hasConflict,
      commentCount: details.commentCount,
      summaryBody: details.summaryBody,
      rawBody,
    };
  }
  if (details?.kind === "handover") {
    return {
      kind: "task-handover",
      name,
      title: details.title,
      ...(details.project ? { project: details.project } : {}),
      rawBody,
    };
  }
  if (details?.kind === "secret_resume") {
    return { kind: "secret", name, items: details.items, rawBody };
  }
  // D21: pre-P2 history without structured `details` renders as a generic one-line notice with expandable raw text.
  if (intent === "job") return { kind: "jobs", name, jobs: [], failed: false, rawBody };
  if (intent === "pr_follow") {
    return { kind: "pr-follow", name, prNumbers: [], failedChecks: 0, hasConflict: false, commentCount: 0, summaryBody: rawBody, rawBody };
  }
  if (intent === "handover") return { kind: "task-handover", name, title: "", rawBody };
  if (intent === "secret_resume") return { kind: "secret", name, items: [], rawBody };
  return { kind: "system", name, rawBody };
}
