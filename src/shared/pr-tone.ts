// The one state a pull request shows: one color and one word wherever it shows, on every app. The server works it out as
// it sends a pull request; the desktop app does it itself only for a server from before it was sent (olderServer.ts).

import type { ConversationPrSummary, PrBadge, PrTone } from "../protocol.ts";

/** Merged or closed first (its checks no longer matter), then its checks, then whether it is a draft. */
export function prToneOf(pr: { readonly state: string; readonly draft?: boolean; readonly checks?: ConversationPrSummary["checks"] }): PrTone {
  const state = pr.state.toUpperCase();
  if (state === "MERGED") return "merged";
  if (state === "CLOSED") return "closed";
  if (pr.checks === "fail") return "failed";
  if (pr.checks === "pending") return "pending";
  return pr.draft || state === "DRAFT" ? "draft" : "open";
}

export const prBadgeOf = (pr: ConversationPrSummary): PrBadge => ({ ...pr, tone: prToneOf(pr) });
