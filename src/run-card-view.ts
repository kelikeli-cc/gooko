// How a run's card is shown, worked out once for every app from what the card carries: whether it stands open, and the
// line a closed one says after its title.

import type { RunResultCard } from "./protocol.ts";
import { parseGookoUri } from "./shared/gooko-uri.ts";
import { isRenderableInlineImageMime, isVideoMime } from "./shared/media-type.ts";
import { cut } from "./shared/message-format.ts";
import { plainPreview } from "./shared/plain-preview.ts";

/** A phone shows some 40 characters of it, the widest window some 200. */
const PREVIEW_CHARS = 240;

/**
 * A card stands open when it waits on the person or has something to see: its screenshots, or a picture or video in
 * its reply. A file the reply only links to is no reason to.
 */
function isExpanded(card: RunResultCard): boolean {
  const shows = (id: string) => {
    const type = card.files?.[id]?.mediaType ?? "";
    return isRenderableInlineImageMime(type) || isVideoMime(type);
  };
  return card.state === "asking" || Boolean(card.questions?.length) || Boolean(card.galleryIds?.some(shows)) || Boolean(card.embeddedFileIds?.some(shows));
}

/** The reply on one line. A bare link to a file (`<gooko://…>`) reads as the file's name. */
function previewOf(card: RunResultCard): string {
  const named = card.reply.replace(/<(gooko:\/\/[^>\s]+)>/gi, (_link, uri: string) => {
    const target = parseGookoUri(uri);
    if (target?.kind === "file") return card.files?.[target.id]?.name ?? "";
    return target?.kind === "fs" ? (target.path.split("/").findLast(Boolean) ?? "") : "";
  });
  return cut(plainPreview(named), PREVIEW_CHARS);
}

/** The card with how it is shown (`expanded`, `preview`). */
export function runCardView(card: RunResultCard): RunResultCard {
  if (isExpanded(card)) return { ...card, expanded: true };
  const preview = previewOf(card);
  return { ...card, ...(preview ? { preview } : {}) };
}
