// How a run's card is shown, worked out once for every app from what the card carries: whether it stands open, and the
// line a closed one says after its title.

import { cutUriSafe } from "./entry-projection-fit.ts";
import { parseGookoFileUri, parseGookoFsUri } from "./files/markdown-rewrite.ts";
import type { RunResultCard } from "./protocol.ts";
import { plainPreview } from "./shared/plain-preview.ts";
import { cut } from "./shared/shell-steps.ts";

/** A phone shows some 40 characters of it, the widest window some 200. */
const PREVIEW_CHARS = 240;
/** As much of a reply as its first lines can come from. */
const PREVIEW_SOURCE_CHARS = 4096;

/** What the card would draw in place: a picture or a video, not an SVG (a file chip) or a document. */
const isVisual = (mediaType: string) => (mediaType.startsWith("image/") && !mediaType.startsWith("image/svg")) || mediaType.startsWith("video/");

/**
 * A card stands open when it waits on the person or has something to see: its screenshots, or a picture or video in
 * its reply. A file the reply only links to is no reason to.
 */
function isExpanded(card: RunResultCard): boolean {
  const shows = (id: string) => isVisual(card.files?.[id]?.mediaType ?? "");
  return card.state === "asking" || Boolean(card.questions?.length) || Boolean(card.galleryIds?.some(shows)) || Boolean(card.embeddedFileIds?.some(shows));
}

/** The reply on one line. A bare link to a file (`<gooko://…>`) reads as the file's name. */
function previewOf(card: RunResultCard): string {
  const named = cutUriSafe(card.reply, PREVIEW_SOURCE_CHARS).text.replace(/<(gooko:\/\/[^>\s]+)>/gi, (_link, uri: string) => {
    const file = parseGookoFileUri(uri);
    if (file) return card.files?.[file.id]?.name ?? "";
    return parseGookoFsUri(uri)?.path.split("/").findLast(Boolean) ?? "";
  });
  return cut(plainPreview(named), PREVIEW_CHARS);
}

/** The card with how it is shown (`expanded`, `preview`). */
export function runCardView(card: RunResultCard): RunResultCard {
  if (isExpanded(card)) return { ...card, expanded: true };
  const preview = previewOf(card);
  return { ...card, ...(preview ? { preview } : {}) };
}
