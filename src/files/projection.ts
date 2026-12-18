// Projection-time file scanning and Markdown AST rewriting (`gooko://files/<id>` & `gooko://fs?path=...`)
// with delayed `entry_updated` broadcasts for `ConversationHost` (`src/conversations.ts`).
import type { DatabaseSync } from "node:sqlite";
import { mayReadPath } from "../access.ts";
import type { GookoHome } from "../home.ts";
import type { FileObject } from "../protocol.ts";
import type { EntryRow, Store } from "../store.ts";
import { parseGookoFileUri, parseGookoFsUri, type RewriteMarkdownResult, rewriteMarkdownTargets } from "./markdown-rewrite.ts";
import { entryScanScope, extractEntryFileTargets, FileScanQueue, scanEntryFilesSync } from "./scan-queue.ts";
import { bumpConversationMediaRev, queryEntryFileRefs, queryFileScanStates, queryOwnedFileMeta, writeFileScan } from "./store.ts";
import { resolveTarget } from "./target.ts";
import { type FileRefRow, fileMimeForPath, fileScanAction, toFileObject } from "./types.ts";

const FILES_INLINE_BYTES = 8 * 2 ** 20;
const PRESCAN_WAIT_MS = 1_500;

export interface FileProjectionScannerOptions {
  readonly onEntryUpdated?: (conversationId: string, entryId: string, mediaRev: number) => void;
  readonly onFilesArchived?: (conversationId: string, entryId: string) => void;
}

/**
 * Coordinates bounded projection-time file scanning, pre-broadcast `prescan` (1.5s race), and background pending rescans.
 * Emits `onEntryUpdated` whenever a delayed scan archives new files for an already-broadcast entry.
 */
export class FileProjectionScanner {
  readonly #home: GookoHome;
  readonly #store: Store;
  readonly #db: DatabaseSync;
  readonly #queue: FileScanQueue;
  readonly #onFilesArchived?: (conversationId: string, entryId: string) => void;

  constructor(home: GookoHome, store: Store, db: DatabaseSync, options?: FileProjectionScannerOptions) {
    this.#home = home;
    this.#store = store;
    this.#db = db;
    this.#onFilesArchived = options?.onFilesArchived;
    this.#queue = new FileScanQueue({
      home,
      store,
      db,
      onEntryUpdated: options?.onEntryUpdated,
      onFilesArchived: options?.onFilesArchived,
    });
  }

  close(timeoutMs?: number): Promise<void> {
    return this.#queue.close(timeoutMs);
  }

  /**
   * Resolves all `file_refs` for `rows` (`upload`, `markdown_*`, `tool_*`), scanning unscanned assistant/toolResult
   * targets synchronously up to `FILES_INLINE_BYTES` and deferring videos / large files to the background queue.
   */
  resolve(conversationId: string, rows: readonly EntryRow[]): Map<string, readonly FileRefRow[]> {
    if (rows.length === 0) return new Map();
    const allEntryIds = rows.map((r) => r.entryId);
    const existingRefs = queryEntryFileRefs(this.#db, conversationId, allEntryIds);

    const scannable = rows.flatMap((row) => {
      const targets = extractEntryFileTargets(row.entry);
      return targets.length > 0 ? [{ entryId: row.entryId, targets }] : [];
    });
    if (scannable.length === 0) return existingRefs;

    const scanIds = scannable.map((item) => item.entryId);
    const scanStates = queryFileScanStates(this.#db, conversationId, scanIds);
    let bytes = 0;
    let scannedAny = false;
    let hasDeferred = false;

    for (const item of scannable) {
      const action = fileScanAction(scanStates.get(item.entryId));
      if (action === "skip" || this.#queue.isInFlight(conversationId, item.entryId)) continue;
      if (bytes >= FILES_INLINE_BYTES) {
        if (!scanStates.has(item.entryId)) {
          writeFileScan(this.#db, conversationId, item.entryId, { state: "pending", bumpAttempt: false });
        }
        hasDeferred = true;
        continue;
      }
      scannedAny = true;
      const rescan = action === "rescan";
      const result = scanEntryFilesSync(this.#home, this.#store, this.#db, conversationId, item.entryId, item.targets, {
        rescan,
        existing: rescan ? existingRefs.get(item.entryId) : undefined,
        byteBudget: FILES_INLINE_BYTES - bytes,
      });
      bytes += result.bytes;
      if (result.changed) {
        bumpConversationMediaRev(this.#db, conversationId);
        this.#onFilesArchived?.(conversationId, item.entryId);
      }
      if (result.hitBudget) hasDeferred = true;
    }

    if (hasDeferred) this.#queue.enqueuePending(conversationId);
    return scannedAny ? queryEntryFileRefs(this.#db, conversationId, allEntryIds) : existingRefs;
  }

  /** Schedules a background rescan over pending entries in `conversationId`. */
  rescanPending(conversationId: string): void {
    this.#queue.enqueuePending(conversationId);
  }

  /**
   * Prescans newly appended entries off the event loop, waiting up to `PRESCAN_WAIT_MS` before broadcast.
   * Any entry still scanning after the timeout finishes in the background and fires `onEntryUpdated`.
   */
  async prescan(conversationId: string, rows: readonly EntryRow[]): Promise<void> {
    const jobs: Promise<void>[] = [];
    for (const row of rows) {
      if (extractEntryFileTargets(row.entry).length === 0) continue;
      jobs.push(this.#queue.prescanEntry(conversationId, row.entryId, row.entry, PRESCAN_WAIT_MS));
    }
    if (jobs.length > 0) await Promise.all(jobs);
  }
}

/**
 * Rewrites local paths and validates model-written `gooko://` URIs in an assistant Markdown text part using
 * `mdast-util-from-markdown`, resolving archived files to `gooko://files/<id>[#L...]` and verified dirs/live files
 * to `gooko://fs?kind=...&path=...`. Unresolvable or unauthorized targets are never rewritten to `gooko://fs`.
 */
export function rewriteAssistantMarkdown(
  home: GookoHome,
  store: Store,
  db: DatabaseSync,
  conversationId: string,
  markdown: string,
  entryRefs: readonly FileRefRow[] | undefined,
): RewriteMarkdownResult {
  const { targetCtx, reader } = entryScanScope(home, store, conversationId);

  const byRoleAndTarget = new Map<string, FileRefRow>();
  const byTarget = new Map<string, FileRefRow>();
  if (entryRefs) {
    for (const ref of entryRefs) {
      if (!ref.target) continue;
      const roleKey = ref.role === "markdown_dir" ? "markdown_file" : ref.role;
      byRoleAndTarget.set(`${roleKey}:${ref.target}`, ref);
      if (!byTarget.has(ref.target)) byTarget.set(ref.target, ref);
    }
  }

  const isMediaType = (mime: string) => mime.startsWith("image/") || mime.startsWith("video/");
  const matchRef = (role: "markdown_media" | "markdown_file", target: string): FileRefRow | undefined => {
    const exact = byRoleAndTarget.get(`${role}:${target}`);
    if (exact) return exact;
    const fallback = byTarget.get(target);
    if (!fallback) return undefined;
    if (role === "markdown_media" && (fallback.role === "markdown_dir" || !isMediaType(fallback.mediaType))) return undefined;
    return fallback;
  };

  return rewriteMarkdownTargets(markdown, (hit) => {
    if (hit.isGookoScheme) {
      const fileUri = parseGookoFileUri(hit.target);
      if (fileUri) {
        if (!reader) return { kind: "drop" };
        const owned = queryOwnedFileMeta(db, reader.userId, fileUri.id);
        if (!owned) return { kind: "drop" };
        if (hit.role === "markdown_media" && !isMediaType(owned.mediaType)) return { kind: "drop" };
        const file: FileObject = {
          id: owned.file.id,
          name: owned.name,
          mediaType: owned.mediaType,
          size: owned.file.size,
          ...(owned.file.width && owned.file.height ? { width: owned.file.width, height: owned.file.height } : {}),
          ...(owned.file.durationMs ? { durationMs: owned.file.durationMs } : {}),
          ...(owned.file.frames?.length ? { frames: owned.file.frames } : {}),
        };
        return { kind: "file", file, fragment: fileUri.fragment };
      }

      const fsUri = parseGookoFsUri(hit.target);
      if (fsUri) {
        // If already archived by scan, upgrade to immutable `gooko://files/<id>`.
        const ref = matchRef(hit.role, hit.target);
        if (ref?.role === "markdown_dir" && ref.sourcePath) {
          return hit.role === "markdown_file" ? { kind: "dir", realPath: ref.sourcePath } : { kind: "drop" };
        }
        const archivedFile = ref ? toFileObject(ref) : undefined;
        if (archivedFile) return { kind: "file", file: archivedFile, fragment: fsUri.fragment };
        if (!reader) return { kind: "drop" };
        const resolved = resolveTarget(fsUri.path, targetCtx, undefined, home);
        if (!resolved || !mayReadPath(reader.store, home.root, reader.userId, resolved.real)) return { kind: "drop" };
        if (resolved.kind === "dir") return hit.role === "markdown_file" ? { kind: "dir", realPath: resolved.real } : { kind: "drop" };
        if (hit.role === "markdown_media" && !isMediaType(fileMimeForPath(resolved.real))) return { kind: "drop" };
        return { kind: "live", realPath: resolved.real, fragment: fsUri.fragment };
      }

      // Any other `gooko://` URI (e.g. `gooko://pair#...`) is neutralized.
      return { kind: "drop" };
    }

    const ref = matchRef(hit.role, hit.target);
    if (ref) {
      if (ref.role === "markdown_dir" && ref.sourcePath) {
        return hit.role === "markdown_file" ? { kind: "dir", realPath: ref.sourcePath } : undefined;
      }
      const file = toFileObject(ref);
      if (file) return { kind: "file", file };
    }

    // Fallback for deferred/unarchived live host targets: only rewrite when verified existing AND readable.
    if (!reader) return undefined;
    const resolved = resolveTarget(hit.target, targetCtx, undefined, home);
    if (!resolved || !mayReadPath(reader.store, home.root, reader.userId, resolved.real)) return undefined;
    if (resolved.kind === "dir") {
      return hit.role === "markdown_file" ? { kind: "dir", realPath: resolved.real } : undefined;
    }
    if (hit.role === "markdown_media" && !isMediaType(fileMimeForPath(resolved.real))) return undefined;
    return { kind: "live", realPath: resolved.real };
  });
}
