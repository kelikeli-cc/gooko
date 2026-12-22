// Cross-entry deduplication of server-projected tool images for one assistant turn.
import type { FileObject, ProjectedEntry } from "../../../../../src/protocol.ts";

/** A picture for the strip (the same shape as TurnProcess's `ProcessImage`). */
export interface ToolImage {
  readonly key: string;
  readonly file: FileObject;
  readonly source: "inline" | "path";
}

export type ProjectedToolResultEntry = Extract<ProjectedEntry, { readonly kind: "tool_result" }>;

function isInlineImageMime(mediaType: string): boolean {
  const mime = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  return mime.startsWith("image/") && mime !== "image/svg+xml";
}

/** The pictures of one call's result that no earlier call of the turn (`seenFileIds`) showed. */
export function collectCallImages(
  call: { readonly callId: string; readonly name: string; readonly args: unknown },
  results: ReadonlyMap<string, ProjectedToolResultEntry>,
  seenFileIds: Set<string>,
): ToolImage[] {
  const out: ToolImage[] = [];
  const res = results.get(call.callId);
  if (!res?.files?.length) return out;
  const readArgs = call.name === "read" ? (call.args as { path?: unknown } | undefined) : undefined;
  const readPath = typeof readArgs?.path === "string" ? readArgs.path : undefined;

  for (let i = 0; i < res.files.length; i++) {
    const item = res.files[i]!;
    if (!isInlineImageMime(item.file.mediaType)) continue;
    const seenKey = `file:${item.file.id}`;
    if (seenFileIds.has(seenKey)) continue;
    seenFileIds.add(seenKey);
    const file = !item.file.sourcePath && readPath ? { ...item.file, sourcePath: readPath } : item.file;
    out.push({
      key: `${call.callId}-${item.file.id}-${i}`,
      file,
      source: item.source,
    });
  }
  return out;
}

/**
 * Whether the answer's Markdown already embeds this tool image:
 * - Always matches by `file.id` against `embeddedFileIds`.
 * - For `source === "inline"` (resized Pi `read` images), also deduplicates by `sourcePath` against embedded files.
 * - For `source === "path"` (path-referenced screenshots), only matches by `file.id` so reused paths stay distinct.
 */
export function shownInAnswer(image: ToolImage, embeddedFileIds: ReadonlySet<string>, embeddedSourcePaths: ReadonlySet<string>): boolean {
  if (embeddedFileIds.has(image.file.id)) return true;
  if (image.source === "inline" && image.file.sourcePath && embeddedSourcePaths.has(image.file.sourcePath)) {
    return true;
  }
  return false;
}
