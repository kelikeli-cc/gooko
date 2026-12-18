// The room above each thing in a conversation, decided here in one place by what it is and what is above it, instead
// of by margins each piece sets for itself (which kept drifting apart). iOS keeps the same idea in ChatRow.gapAbove.
// Pure: the root tests import this file.

import type { ProjectedEntry } from "../../../../../src/protocol.ts";
import { isRenderableInlineImageMime } from "../../files/resolver.ts";

/** What a piece of the conversation is, as far as spacing goes. A routine's report reads like a reply; a pure decision receipt has no hover footer below it. */
export type Rhythm = "user" | "assistant" | "decision" | "line";

/** Between turns: room for the 26px hover footer (4px top padding + 22px controls/time) plus 2px breathing room. */
const TURN = 28;

export function gapAbove(prev: Rhythm | undefined, current: Rhythm): number {
  if (!prev) return 0;
  // A quiet line (background notes, earlier context organized) belongs to what it led to, and to the lines beside it.
  if (prev === "line") return current === "user" ? 16 : 6;
  // A pure decision receipt (no prose/copy footer) bridges directly into the continuation turn it unlocked.
  if (prev === "decision") {
    if (current === "user") return 34;
    if (current === "decision") return 12;
    if (current === "line") return 14;
    return 16;
  }
  // The owner speaking again after a reply: a new exchange starts.
  if (prev === "assistant" && current === "user") return TURN + 14;
  // Two messages of the owner's in a row read as one go (exact clearance for the 26px hover footer).
  if (prev === "user" && current === "user") return TURN - 2;
  return TURN;
}

/** Gaps for things drawn one after another, each from the one before it. */
export function rhythmChain(start: Rhythm | undefined): (next: Rhythm) => number {
  let prev = start;
  return (next) => {
    const gap = gapAbove(prev, next);
    prev = next;
    return gap;
  };
}

/** The run cards a `notes` notice carries (src/sessions/result-cards.ts), for rhythm before they render. */
export function runCardReplies(entry: Extract<ProjectedEntry, { readonly kind: "notice" }>): { reply: string; images: boolean; expanded: boolean }[] {
  if (entry.notice.kind !== "notes" || !entry.notice.cards?.length) return [];
  return entry.notice.cards.map((card) => {
    const embeddedImages = Boolean(
      card.embeddedFileIds?.some((id) => {
        const file = card.files?.[id];
        return Boolean(file && isRenderableInlineImageMime(file.mediaType));
      }),
    );
    const images = (card.galleryIds?.length ?? 0) > 0 || embeddedImages;
    const questions = (card.questions?.length ?? 0) > 0;
    return {
      reply: card.reply,
      images,
      expanded: card.state === "asking" || images || questions,
    };
  });
}
