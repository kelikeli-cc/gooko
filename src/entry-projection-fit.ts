// Wire-size budgeting for v12 `ProjectedEntry` values: caps oversized strings without splitting `gooko://files/<64-hex>`
// URIs, strips optional file metadata (`sourcePath`/`frames`) before fallback, and preserves entry identity.
import { fitToolArgs } from "./conversation-fit.ts";
import type { FileObject, InputDetails, ProjectedEntry } from "./protocol.ts";
import { safeSlice } from "./shared/message-format.ts";

/** Max bytes for one projected entry before truncation; page stays under `PAGE_BYTES`. */
const ENTRY_BYTES = 512 * 1024;
const STRING_CHARS = 32 * 1024;
const PAGE_BYTES = 4 * 2 ** 20;

const utf8Bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const GOOKO_URI_RE = /gooko:\/\/(?:files\/[0-9a-f]{64}(?:#L?\d+(?:-L?\d+)?)?|fs\?[^\s)"'>]+)/gi;

/** Truncates `text` to at most `maxChars` without splitting UTF-16 surrogates or a `gooko://files/<id>` / `gooko://fs?...` URI. */
export function cutUriSafe(text: string, maxChars: number): { readonly text: string; readonly cut: boolean } {
  if (text.length <= maxChars) return { text, cut: false };
  let cut = maxChars;
  const windowStart = Math.max(0, cut - 4096);
  const windowSlice = text.slice(windowStart, Math.min(text.length, cut + 4096));
  GOOKO_URI_RE.lastIndex = 0;
  for (const match of windowSlice.matchAll(GOOKO_URI_RE)) {
    const absStart = windowStart + (match.index ?? 0);
    const absEnd = absStart + match[0].length;
    if (absStart < cut && absEnd > cut) {
      cut = absStart;
      break;
    }
  }
  return { text: safeSlice(text, 0, cut), cut: true };
}

/** Truncates `text` to `STRING_CHARS` without slicing in the middle of a `gooko://files/<id>` or `gooko://fs?...` URI. */
function cutLongString(text: string): string {
  const { text: sliced, cut } = cutUriSafe(text, STRING_CHARS);
  if (!cut) return text;
  return `${sliced}\n… [Gooko: ${text.length - sliced.length} more characters not shown]`;
}

function slimFileObject(file: FileObject): FileObject {
  return {
    id: file.id,
    name: file.name,
    mediaType: file.mediaType,
    size: file.size,
    ...(file.width && file.height ? { width: file.width, height: file.height } : {}),
    ...(file.durationMs ? { durationMs: file.durationMs } : {}),
  };
}

function shrinkInputDetails(details: InputDetails): InputDetails {
  switch (details.kind) {
    case "job":
      return {
        ...details,
        jobs: details.jobs.slice(0, 32).map((job) => ({
          ...job,
          description: cutLongString(job.description),
          outcome: cutLongString(job.outcome),
        })),
      };
    case "pr_follow":
      return {
        ...details,
        summaryBody: cutLongString(details.summaryBody),
      };
    case "handover":
      return { ...details, title: cutLongString(details.title) };
    default:
      return details;
  }
}

function pruneAssistantFiles(
  parts: Extract<ProjectedEntry, { kind: "assistant" }>["parts"],
  files: Readonly<Record<string, FileObject>> | undefined,
  embeddedFileIds: readonly string[] | undefined,
  slimMeta: boolean,
): { readonly files?: Readonly<Record<string, FileObject>>; readonly embeddedFileIds?: readonly string[] } {
  if (!files) return {};
  const joined = parts.map((p) => (p.type === "text" ? p.text : "")).join("\n");
  const nextFiles: Record<string, FileObject> = {};
  for (const [id, file] of Object.entries(files)) {
    if (!joined.includes(`gooko://files/${id}`)) continue;
    nextFiles[id] = slimMeta ? slimFileObject(file) : file;
  }
  const nextEmbedded = embeddedFileIds?.filter((id) => Boolean(nextFiles[id]));
  return {
    ...(Object.keys(nextFiles).length > 0 ? { files: nextFiles } : {}),
    ...(nextEmbedded && nextEmbedded.length > 0 ? { embeddedFileIds: nextEmbedded } : {}),
  };
}

function shrinkProjectedEntry(entry: ProjectedEntry, slimFiles: boolean): ProjectedEntry {
  switch (entry.kind) {
    case "hidden":
      return entry;
    case "compaction":
      return { ...entry, summary: cutLongString(entry.summary) };
    case "trigger":
      return {
        ...entry,
        body: cutLongString(entry.body),
        ...(entry.details ? { details: shrinkInputDetails(entry.details) } : {}),
      };
    case "user":
      return {
        ...entry,
        text: cutLongString(entry.text),
        ...(entry.files ? { files: slimFiles ? entry.files.map(slimFileObject) : entry.files } : {}),
      };
    case "assistant": {
      const nextParts = entry.parts.map((part) => {
        if (part.type === "text") return { type: "text" as const, text: cutLongString(part.text) };
        if (part.type === "thinking") return { type: "thinking" as const, text: cutLongString(part.text) };
        return { ...part, args: fitToolArgs(part.args) };
      });
      const pruned = pruneAssistantFiles(nextParts, entry.files, entry.embeddedFileIds, slimFiles);
      const { files: _oldFiles, embeddedFileIds: _oldEmb, ...rest } = entry;
      return {
        ...rest,
        parts: nextParts,
        ...pruned,
      };
    }
    case "tool_result":
      return {
        ...entry,
        ...(entry.output ? { output: cutLongString(entry.output) } : {}),
        ...(entry.files ? { files: slimFiles ? entry.files.map((item) => ({ ...item, file: slimFileObject(item.file) })) : entry.files } : {}),
      };
    case "notice": {
      const n = entry.notice;
      if (n.kind === "notes") {
        return {
          ...entry,
          notice: {
            ...n,
            body: cutLongString(n.body),
            ...(n.cards
              ? {
                  cards: n.cards.map((c) => {
                    const nextReply = cutLongString(c.reply);
                    const gallerySet = new Set(c.galleryIds ?? []);
                    const nextFiles: Record<string, FileObject> = {};
                    if (c.files) {
                      for (const [fid, f] of Object.entries(c.files)) {
                        if (!gallerySet.has(fid) && !nextReply.includes(`gooko://files/${fid}`)) continue;
                        nextFiles[fid] = slimFiles ? slimFileObject(f) : f;
                      }
                    }
                    const nextEmbedded = c.embeddedFileIds?.filter((fid) => Boolean(nextFiles[fid]) && nextReply.includes(`gooko://files/${fid}`));
                    const { files: _oldF, embeddedFileIds: _oldE, ...cardRest } = c;
                    return {
                      ...cardRest,
                      reply: nextReply,
                      ...(Object.keys(nextFiles).length > 0 ? { files: nextFiles } : {}),
                      ...(nextEmbedded && nextEmbedded.length > 0 ? { embeddedFileIds: nextEmbedded } : {}),
                    };
                  }),
                }
              : {}),
            ...(n.rest ? { rest: { ...n.rest, body: cutLongString(n.rest.body) } } : {}),
          },
        };
      }
      return { ...entry, notice: { ...n, body: cutLongString(n.body) } };
    }
  }
}

function tooLargeFallback(entry: ProjectedEntry): ProjectedEntry {
  const placeholder = "[Gooko: this entry is too large to show]";
  switch (entry.kind) {
    case "assistant":
      return {
        seq: entry.seq,
        id: entry.id,
        ...(entry.timestamp !== undefined ? { timestamp: entry.timestamp } : {}),
        kind: "assistant",
        parts: [{ type: "text", text: placeholder }],
        ...(entry.todo ? { todo: entry.todo } : {}),
        ...(entry.turnMs !== undefined ? { turnMs: entry.turnMs } : {}),
        ...(entry.stop ? { stop: entry.stop } : {}),
        ...(entry.expectingTools ? { expectingTools: true } : {}),
        tooLarge: true,
      };
    case "tool_result": {
      const rich: ProjectedEntry = {
        seq: entry.seq,
        id: entry.id,
        ...(entry.timestamp !== undefined ? { timestamp: entry.timestamp } : {}),
        kind: "tool_result",
        callId: entry.callId,
        ...(entry.toolName ? { toolName: entry.toolName } : {}),
        isError: entry.isError,
        ...(entry.aborted ? { aborted: true } : {}),
        ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
        ...(entry.turnMs !== undefined ? { turnMs: entry.turnMs } : {}),
        ...(entry.receipt ? { receipt: entry.receipt } : {}),
        output: placeholder,
        ...(entry.files ? { files: entry.files.map((item) => ({ ...item, file: slimFileObject(item.file) })) } : {}),
        tooLarge: true,
      };
      if (utf8Bytes(rich) <= ENTRY_BYTES) return rich;
      return {
        seq: entry.seq,
        id: entry.id,
        ...(entry.timestamp !== undefined ? { timestamp: entry.timestamp } : {}),
        kind: "tool_result",
        callId: entry.callId,
        ...(entry.toolName ? { toolName: entry.toolName } : {}),
        isError: entry.isError,
        ...(entry.aborted ? { aborted: true } : {}),
        ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
        ...(entry.turnMs !== undefined ? { turnMs: entry.turnMs } : {}),
        output: placeholder,
        tooLarge: true,
      };
    }
    case "user": {
      const rich: ProjectedEntry = {
        seq: entry.seq,
        id: entry.id,
        ...(entry.timestamp !== undefined ? { timestamp: entry.timestamp } : {}),
        kind: "user",
        text: placeholder,
        ...(entry.files ? { files: entry.files.map(slimFileObject) } : {}),
        ...(entry.peer ? { peer: entry.peer } : {}),
        ...(entry.answers ? { answers: entry.answers } : {}),
      };
      if (utf8Bytes(rich) <= ENTRY_BYTES) return rich;
      return {
        seq: entry.seq,
        id: entry.id,
        ...(entry.timestamp !== undefined ? { timestamp: entry.timestamp } : {}),
        kind: "user",
        text: placeholder,
        ...(entry.peer ? { peer: entry.peer } : {}),
      };
    }
    case "trigger":
      return {
        seq: entry.seq,
        id: entry.id,
        ...(entry.timestamp !== undefined ? { timestamp: entry.timestamp } : {}),
        kind: "trigger",
        intent: entry.intent,
        name: entry.name,
        absorb: entry.absorb,
        line: entry.line,
        ...(entry.lines ? { lines: entry.lines } : {}),
        body: placeholder,
      };
    case "compaction":
      return { ...entry, summary: placeholder };
    case "notice": {
      const n = entry.notice;
      if (n.kind === "notes") return { ...entry, notice: { kind: "notes", count: n.count, preview: placeholder, body: placeholder } };
      return { ...entry, notice: { ...n, body: placeholder } };
    }
    case "hidden":
      return entry;
  }
}

function fitProjectedSized(entry: ProjectedEntry): { value: ProjectedEntry; size: number } {
  const initialSize = utf8Bytes(entry);
  if (initialSize <= ENTRY_BYTES) return { value: entry, size: initialSize };
  const cutText = shrinkProjectedEntry(entry, false);
  const cutTextSize = utf8Bytes(cutText);
  if (cutTextSize <= ENTRY_BYTES) return { value: cutText, size: cutTextSize };
  const slimmed = shrinkProjectedEntry(entry, true);
  const slimmedSize = utf8Bytes(slimmed);
  if (slimmedSize <= ENTRY_BYTES) return { value: slimmed, size: slimmedSize };
  const fallback = tooLargeFallback(entry);
  return { value: fallback, size: utf8Bytes(fallback) };
}

/** Caps a single `ProjectedEntry` within `ENTRY_BYTES` without ever dropping its identity (`kind`, `id`, `callId`, `stop`, `todo`). */
export function fitProjectedEntry(entry: ProjectedEntry): ProjectedEntry {
  return fitProjectedSized(entry).value;
}

/** Keeps the newest entries that fit within `PAGE_BYTES` using exact serialized sizes of every `ProjectedEntry`. */
export function fitProjectedPage(entries: readonly ProjectedEntry[]): ProjectedEntry[] {
  const out: ProjectedEntry[] = [];
  let size = 0;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const fitted = fitProjectedSized(entries[i]!);
    size += fitted.size + 2;
    if (size > PAGE_BYTES && out.length > 0) break;
    out.push(fitted.value);
  }
  out.reverse();
  return out;
}

/** Keeps the anchor entry first, then expands outward symmetrically within `PAGE_BYTES`. */
export function fitProjectedAround(entries: readonly ProjectedEntry[], anchorSeq: number): ProjectedEntry[] {
  if (entries.length === 0) return [];
  let anchorIdx = entries.length - 1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < entries.length; i += 1) {
    const dist = Math.abs(entries[i]!.seq - anchorSeq);
    if (dist < bestDist) {
      bestDist = dist;
      anchorIdx = i;
    }
  }
  const kept = new Map<number, ProjectedEntry>();
  const center = fitProjectedSized(entries[anchorIdx]!);
  kept.set(anchorIdx, center.value);
  let size = center.size + 2;
  let left = anchorIdx - 1;
  let right = anchorIdx + 1;
  while (left >= 0 || right < entries.length) {
    let added = false;
    if (right < entries.length) {
      const fitted = fitProjectedSized(entries[right]!);
      if (size + fitted.size + 2 <= PAGE_BYTES) {
        size += fitted.size + 2;
        kept.set(right, fitted.value);
        right += 1;
        added = true;
      } else {
        right = entries.length;
      }
    }
    if (left >= 0) {
      const fitted = fitProjectedSized(entries[left]!);
      if (size + fitted.size + 2 <= PAGE_BYTES) {
        size += fitted.size + 2;
        kept.set(left, fitted.value);
        left -= 1;
        added = true;
      } else {
        left = -1;
      }
    }
    if (!added) break;
  }
  return [...kept.entries()].sort((a, b) => a[0] - b[0]).map(([, entry]) => entry);
}
