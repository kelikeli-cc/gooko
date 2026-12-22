// Unified background delivery source interface and wire types.
// Zero `node:sqlite` imports so production and Tear models share the exact same contract.

import type { InputDetails } from "../protocol.ts";

export type BackgroundIntent = "job" | "pr_follow" | "notes_wake";

export type BackgroundCustomType = "gooko-job" | "gooko-pr-follow" | "gooko-notes";

export type BackgroundReleaseReason = "send_message_error" | "settled" | "exit" | "wake_failed" | "retired";

export interface BackgroundClaim {
  readonly intent: BackgroundIntent;
  readonly customType: BackgroundCustomType;
  readonly content: string;
  readonly display: boolean;
  /** Extra fields merged into Pi's custom_message `details` (e.g. `mode`, `noteIds`, `cards`, `rest`, `suggestionIds`). */
  readonly messageDetails?: Readonly<Record<string, unknown>>;
  /** Structured `InputDetails` written to `commands.details` for client projection (`ProjectedEntry.details`). */
  readonly commandDetails?: InputDetails;
  /** Source-local IDs claimed for this delivery (passed back to `delivered` or `release`). */
  readonly ids: readonly string[];
}

export interface WakeClaimMessage {
  readonly customType: BackgroundCustomType;
  readonly content: string;
  readonly display: boolean;
  readonly details: Record<string, unknown>;
}

export interface WakeClaimResponse {
  readonly messages: readonly WakeClaimMessage[];
}

export interface BackgroundSource {
  readonly intent: BackgroundIntent;
  /** Whether this source has ready (unthrottled) items for `conversationId` right now. */
  pending(conversationId: string): boolean;
  /** Delay in ms until throttled pending items become ready, or `undefined` if none/already ready. */
  readyInMs?(conversationId: string): number | undefined;
  /** Builds delivery content from current facts and marks items as claimed (in-flight). */
  claim(conversationId: string): BackgroundClaim | undefined;
  /** Confirms delivery once the corresponding custom message entry landed in `entries`. */
  delivered(conversationId: string, ids: readonly string[]): void;
  /** Returns claimed-but-unpersisted items back to pending (never called on a fixed timer). */
  release(conversationId: string, ids: readonly string[]): void;
  /** A tool result was stored: items that went with it (claimed for its call, not by the pump) are delivered. */
  callStored?(conversationId: string, callId: string): void;
  /** Returns items claimed for tool calls whose result was not stored back to pending; how many. */
  releaseCalls?(conversationId: string): number;
  /** Conversations that currently hold pending (ready or throttled) items (used at boot and on slot release). */
  pendingConversations?(): readonly string[];
}

export function intentForCustomType(customType: string | null | undefined): BackgroundIntent | undefined {
  switch (customType) {
    case "gooko-job":
      return "job";
    case "gooko-pr-follow":
      return "pr_follow";
    case "gooko-notes":
      return "notes_wake";
    default:
      return undefined;
  }
}
