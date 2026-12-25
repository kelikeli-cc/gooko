// Data-derived image catalog for the Lightbox: the conversation's images in order, including the ones not in the DOM
// (tool screenshots inside folded steps), merged with the mounted ones. Pure, for Node unit tests.
import type { FileObject, ProjectedEntry } from "../../../../../src/protocol.ts";
import { isOversizedImage } from "../../../../../src/shared/file-preview.ts";
import { isRenderableInlineImageMime } from "../../files/resolver.ts";

type NoticeEntry = Extract<ProjectedEntry, { readonly kind: "notice" }>;
type UserEntry = Extract<ProjectedEntry, { readonly kind: "user" }>;
type AssistantEntry = Extract<ProjectedEntry, { readonly kind: "assistant" }>;
export type GalleryToolResultEntry = Extract<ProjectedEntry, { readonly kind: "tool_result" }>;

export type GalleryItemLike =
  | { readonly kind: "compaction"; readonly id: string; readonly entry: Extract<ProjectedEntry, { readonly kind: "compaction" }> }
  | { readonly kind: "notice"; readonly id: string; readonly entry: NoticeEntry }
  | { readonly kind: "trigger"; readonly id: string; readonly entry: Extract<ProjectedEntry, { readonly kind: "trigger" }> }
  | { readonly kind: "user"; readonly id: string; readonly entry: UserEntry }
  | { readonly kind: "assistant"; readonly id: string; readonly entries: readonly AssistantEntry[] };

export interface GalleryEntry {
  readonly id: string;
  readonly url: string;
  readonly thumbUrl?: string;
  readonly name: string;
  readonly alt?: string;
  readonly meta?: string;
  readonly hostPath?: string;
  readonly oversized?: boolean;
}

type FileUrlOf = (id: string, opts?: { variant?: "thumb" }) => string | undefined;

/** A picture as the lightbox shows it; nothing for a file that is no picture, or one with no address yet. */
export function galleryEntry(file: FileObject, fileUrl: FileUrlOf): GalleryEntry | undefined {
  if (!isRenderableInlineImageMime(file.mediaType)) return undefined;
  const url = fileUrl(file.id);
  if (!url) return undefined;
  const thumbUrl = fileUrl(file.id, { variant: "thumb" });
  return {
    id: `file:${file.id}`,
    url,
    ...(thumbUrl && thumbUrl !== url ? { thumbUrl } : {}),
    name: file.name || "image",
    ...(file.width && file.height ? { meta: `${file.width} × ${file.height}` } : {}),
    ...(file.sourcePath ? { hostPath: file.sourcePath } : {}),
    ...(isOversizedImage(file.width, file.height) ? { oversized: true } : {}),
  };
}

export function extractGalleryCatalog(
  items: readonly GalleryItemLike[],
  fileUrl: FileUrlOf,
  toolResults?: ReadonlyMap<string, GalleryToolResultEntry>,
): GalleryEntry[] {
  const seen = new Set<string>();
  const out: GalleryEntry[] = [];

  const pushFile = (file: FileObject) => {
    const entry = galleryEntry(file, fileUrl);
    if (!entry || seen.has(entry.id)) return;
    seen.add(entry.id);
    out.push(entry);
  };

  for (const item of items) {
    if (item.kind === "assistant") {
      for (const entry of item.entries) {
        if (toolResults) {
          for (const part of entry.parts) {
            if (part.type !== "tool_call") continue;
            const res = toolResults.get(part.callId);
            if (!res?.files?.length) continue;
            for (const toolFile of res.files) {
              pushFile(toolFile.file);
            }
          }
        }
        if (entry.files && entry.embeddedFileIds?.length) {
          for (const fileId of entry.embeddedFileIds) {
            const file = entry.files[fileId];
            if (file) pushFile(file);
          }
        }
      }
    } else if (item.kind === "notice" && item.entry.notice.kind === "notes") {
      for (const card of item.entry.notice.cards ?? []) {
        for (const fileId of [...(card.embeddedFileIds ?? []), ...(card.expanded ? (card.galleryIds ?? []) : [])]) {
          const file = card.files?.[fileId];
          if (file) pushFile(file);
        }
      }
    } else if (item.kind === "user" && item.entry.files?.length) {
      for (const file of item.entry.files) {
        // User-uploaded SVG renders as a clickable chip, never inline in the image gallery.
        pushFile(file);
      }
    }
  }
  return out;
}

export interface GalleryMergeLiveItem extends GalleryEntry {
  /** Sort token (e.g. DOM element or numeric order) used to interleave non-catalog mounted items chronologically. */
  readonly sortKey: unknown;
}

/**
 * Merges the data-derived offscreen catalog with currently mounted live DOM image items:
 * - Preserves defined catalog metadata (`meta`, `hostPath`, `thumbUrl`, `alt`) when a live item passes `undefined`.
 * - Interleaves mounted non-catalog items at their document position relative to mounted catalog entries.
 * - Preserves an active non-catalog Lightbox image snapshot if its element unmounts mid-view.
 */
export function mergeGalleryItems(
  catalog: readonly GalleryEntry[] | undefined,
  liveById: ReadonlyMap<string, GalleryMergeLiveItem>,
  compareSortKey: (a: unknown, b: unknown) => number,
  activeSnapshot?: GalleryEntry,
): GalleryEntry[] {
  const mergeWithLive = (entry: GalleryEntry, live: GalleryMergeLiveItem): GalleryEntry => ({
    id: entry.id,
    url: live.url || entry.url,
    name: live.name || entry.name,
    ...((live.thumbUrl ?? entry.thumbUrl) ? { thumbUrl: live.thumbUrl ?? entry.thumbUrl } : {}),
    ...((live.alt ?? entry.alt) ? { alt: live.alt ?? entry.alt } : {}),
    ...((live.meta ?? entry.meta) ? { meta: live.meta ?? entry.meta } : {}),
    ...((live.hostPath ?? entry.hostPath) ? { hostPath: live.hostPath ?? entry.hostPath } : {}),
  });

  if (!catalog || catalog.length === 0) {
    const out = [...liveById.values()].sort((a, b) => compareSortKey(a.sortKey, b.sortKey)).map(({ sortKey: _sortKey, ...rest }) => rest);
    if (activeSnapshot && !liveById.has(activeSnapshot.id)) {
      out.push(activeSnapshot);
    }
    return out;
  }

  const catalogIds = new Set<string>();
  const slots: { entry: GalleryEntry; liveSortKey?: unknown }[] = [];
  for (const entry of catalog) {
    catalogIds.add(entry.id);
    const live = liveById.get(entry.id);
    slots.push({
      entry: live ? mergeWithLive(entry, live) : entry,
      liveSortKey: live?.sortKey,
    });
  }

  const extras = [...liveById.values()].filter((item) => !catalogIds.has(item.id)).sort((a, b) => compareSortKey(a.sortKey, b.sortKey));

  for (const extra of extras) {
    const { sortKey, ...plain } = extra;
    let insertAt = slots.length;
    for (let i = 0; i < slots.length; i++) {
      const anchorKey = slots[i]!.liveSortKey;
      if (anchorKey !== undefined && compareSortKey(sortKey, anchorKey) < 0) {
        insertAt = i;
        break;
      }
    }
    slots.splice(insertAt, 0, { entry: plain, liveSortKey: sortKey });
  }

  const out = slots.map((s) => s.entry);
  if (activeSnapshot && !catalogIds.has(activeSnapshot.id) && !liveById.has(activeSnapshot.id)) {
    out.push(activeSnapshot);
  }
  return out;
}
