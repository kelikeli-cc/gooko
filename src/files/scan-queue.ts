// Projection-time bounded scanning and non-blocking background scan queue with `entry_updated` notifications.
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { mayReadPath } from "../access.ts";
import type { GookoHome } from "../home.ts";
import { parseGookoUri } from "../shared/gooko-uri.ts";
import type { Store } from "../store.ts";
import { archiveHostFileAsync, archiveHostFileSync } from "./ingest.ts";
import { extractMarkdownTargets } from "./markdown-rewrite.ts";
import { bumpConversationMediaRev, insertFileRef, queryEntryFileRefs, queryPendingFileEntries, writeFileScan } from "./store.ts";
import { extractToolImagePaths, resolveTarget, type TargetContext, toolImageRoots } from "./target.ts";
import { FILE_SCANNER_VERSION, type FileRefRow, type FileRole } from "./types.ts";

const MAX_TARGETS_PER_ENTRY = 64;

export interface EntryFileTarget {
  readonly target: string;
  readonly role: Extract<FileRole, "markdown_media" | "markdown_file" | "tool_path">;
  /** Resolved local path string to probe (for `gooko://fs?path=...` written by the model, this is the decoded path). */
  readonly probeTarget: string;
}

function textBlocks(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) =>
    block && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string"
      ? [(block as { text: string }).text]
      : [],
  );
}

/** Extracts archivable host targets from a raw Pi session entry (assistant Markdown & toolResult JSON paths). */
export function extractEntryFileTargets(entry: unknown): EntryFileTarget[] {
  const rec = entry as { type?: unknown; message?: { role?: unknown; content?: unknown } } | null;
  if (rec?.type !== "message" || !rec.message) return [];
  const media = new Map<string, EntryFileTarget>();
  const links = new Map<string, EntryFileTarget>();
  const texts = textBlocks(rec.message.content);

  if (rec.message.role === "assistant") {
    for (const text of texts) {
      for (const hit of extractMarkdownTargets(text)) {
        let probeTarget = hit.target;
        if (hit.isGookoScheme) {
          // Model-written `gooko://fs?...` is untrusted: probe its path through standard resolveTarget + mayReadPath.
          const uri = parseGookoUri(hit.target);
          if (uri?.kind !== "fs") continue;
          probeTarget = uri.path;
        }
        const item: EntryFileTarget = { target: hit.target, role: hit.role, probeTarget };
        // Keep distinct roles separate so `![doc](/a.pdf)` never shadows `[doc](/a.pdf)`.
        if (hit.role === "markdown_media") {
          if (!media.has(hit.target)) media.set(hit.target, item);
        } else if (!links.has(hit.target)) {
          links.set(hit.target, item);
        }
      }
    }
    return [...media.values(), ...links.values()].slice(0, MAX_TARGETS_PER_ENTRY);
  }
  if (rec.message.role === "toolResult") {
    const tools = new Map<string, EntryFileTarget>();
    for (const target of extractToolImagePaths(texts)) {
      tools.set(target, { target, role: "tool_path", probeTarget: target });
    }
    return [...tools.values()].slice(0, MAX_TARGETS_PER_ENTRY);
  }
  return [];
}

export function entryScanScope(home: GookoHome, store: Store, conversationId: string) {
  const conversation = store.conversation(conversationId);
  const sessionDir = join(home.sessionsDir, conversationId);
  const evidenceDir = join(sessionDir, "evidence");
  const tmpDir = join(sessionDir, "tmp");
  const targetCtx: TargetContext = {
    bases: conversation
      ? [conversation.cwd, ...conversation.workspaces.map((w) => w.path), ...conversation.extraDirs, evidenceDir, tmpDir]
      : [evidenceDir, tmpDir],
    evidenceDir,
  };
  const roots = toolImageRoots(
    conversation ? [conversation.cwd, ...conversation.extraDirs, ...conversation.workspaces.map((w) => w.path), home.sessionsDir] : [],
  );
  const reader = conversation ? { store, userId: conversation.userId } : undefined;
  return { targetCtx, roots, reader };
}

function existingTargetRoleKeys(refs: readonly FileRefRow[] | undefined): Set<string> {
  const set = new Set<string>();
  if (!refs) return set;
  for (const r of refs) {
    if (!r.target) continue;
    const roleKey = r.role === "markdown_dir" ? "markdown_file" : r.role;
    set.add(`${roleKey}:${r.target}`);
  }
  return set;
}

/** Bounded synchronous scan for live projection: defers videos and >1 MiB files so the event loop never stalls. */
export function scanEntryFilesSync(
  home: GookoHome,
  store: Store,
  db: DatabaseSync,
  conversationId: string,
  entryId: string,
  targets: readonly EntryFileTarget[],
  options?: { readonly rescan?: boolean; readonly existing?: readonly FileRefRow[]; readonly byteBudget?: number },
): { readonly bytes: number; readonly hitBudget: boolean; readonly changed: boolean } {
  const { targetCtx, roots, reader } = entryScanScope(home, store, conversationId);
  // Never archive host files if the conversation (and its user ownership) cannot be resolved.
  if (!reader) return { bytes: 0, hitBudget: false, changed: false };

  const rescan = options?.rescan ?? false;
  const existingKeys = existingTargetRoleKeys(options?.existing);
  const byteBudget = options?.byteBudget;
  let bytes = 0;
  let hitBudget = false;
  let missing = false;
  let changed = false;

  for (const item of targets) {
    if (rescan && existingKeys.has(`${item.role}:${item.target}`)) continue;
    if (byteBudget !== undefined && bytes >= byteBudget) {
      hitBudget = true;
      break;
    }
    const resolved = resolveTarget(item.probeTarget, targetCtx, item.role === "tool_path" ? roots : undefined, home);
    if (!resolved) {
      missing = true;
      continue;
    }
    if (!mayReadPath(reader.store, home.root, reader.userId, resolved.real)) {
      continue;
    }
    if (resolved.kind === "dir") {
      if (item.role !== "markdown_file") continue;
      if (
        insertFileRef(db, {
          fileId: null,
          conversationId,
          entryId,
          role: "markdown_dir",
          name: basename(resolved.real) || resolved.real,
          mediaType: "inode/directory",
          target: item.target,
          sourcePath: resolved.real,
        })
      ) {
        changed = true;
      }
      continue;
    }

    const perTargetCap = byteBudget !== undefined ? Math.min(byteBudget - bytes, 1024 * 1024) : undefined;
    const archived = archiveHostFileSync(home, db, resolved.real, item.role, perTargetCap);
    if (archived.deferred) {
      hitBudget = true;
      continue;
    }
    bytes += archived.bytes;
    if (archived.file) {
      if (
        insertFileRef(db, {
          fileId: archived.file.id,
          conversationId,
          entryId,
          role: item.role,
          name: archived.file.name,
          mediaType: archived.file.mediaType,
          target: item.target,
          sourcePath: resolved.real,
        })
      ) {
        changed = true;
      }
    } else if (!archived.rejected) {
      missing = true;
    }
  }

  writeFileScan(db, conversationId, entryId, {
    state: hitBudget || missing ? "pending" : "done",
    scanner: FILE_SCANNER_VERSION,
    bumpAttempt: !hitBudget,
  });
  return { bytes, hitBudget, changed };
}

/** Non-blocking background scan (streams hashes and runs ffprobe/ffmpeg off the main thread). */
export async function scanEntryFilesAsync(
  home: GookoHome,
  store: Store,
  db: DatabaseSync,
  conversationId: string,
  entryId: string,
  targets: readonly EntryFileTarget[],
  options?: { readonly rescan?: boolean; readonly existing?: readonly FileRefRow[] },
): Promise<{ readonly changed: boolean }> {
  const { targetCtx, roots, reader } = entryScanScope(home, store, conversationId);
  if (!reader) return { changed: false };

  const rescan = options?.rescan ?? false;
  const existingKeys = existingTargetRoleKeys(options?.existing);
  let missing = false;
  let changed = false;

  for (const item of targets) {
    if (rescan && existingKeys.has(`${item.role}:${item.target}`)) continue;
    const resolved = resolveTarget(item.probeTarget, targetCtx, item.role === "tool_path" ? roots : undefined, home);
    if (!resolved) {
      missing = true;
      continue;
    }
    if (!mayReadPath(reader.store, home.root, reader.userId, resolved.real)) {
      continue;
    }
    if (resolved.kind === "dir") {
      if (item.role !== "markdown_file") continue;
      if (
        insertFileRef(db, {
          fileId: null,
          conversationId,
          entryId,
          role: "markdown_dir",
          name: basename(resolved.real) || resolved.real,
          mediaType: "inode/directory",
          target: item.target,
          sourcePath: resolved.real,
        })
      ) {
        changed = true;
      }
      continue;
    }

    const archived = await archiveHostFileAsync(home, db, resolved.real, item.role);
    if (archived.file) {
      if (
        insertFileRef(db, {
          fileId: archived.file.id,
          conversationId,
          entryId,
          role: item.role,
          name: archived.file.name,
          mediaType: archived.file.mediaType,
          target: item.target,
          sourcePath: resolved.real,
        })
      ) {
        changed = true;
      }
    } else if (!archived.rejected) {
      missing = true;
    }
  }

  writeFileScan(db, conversationId, entryId, {
    state: missing ? "pending" : "done",
    scanner: FILE_SCANNER_VERSION,
    bumpAttempt: true,
  });
  return { changed };
}

export interface FileScanQueueDeps {
  readonly home: GookoHome;
  readonly store: Store;
  readonly db: DatabaseSync;
  readonly onEntryUpdated?: (conversationId: string, entryId: string, mediaRev: number) => void;
  readonly onFilesArchived?: (conversationId: string, entryId: string) => void;
}

interface InFlightScan {
  promise: Promise<boolean>;
  notifyOnComplete: boolean;
}

/**
 * Coordinates both `prescan` (pre-broadcast 1.5s race) and `#scanLater` (background pending sweep) through a single
 * per-entry dedup map so timed-out prescans and background retries never double-scan or emit duplicate `entry_updated`.
 */
export class FileScanQueue {
  readonly #deps: FileScanQueueDeps;
  readonly #inFlight = new Map<string, InFlightScan>();
  readonly #drainingConversations = new Set<string>();
  readonly #rerunConversations = new Set<string>();
  #closed = false;

  constructor(deps: FileScanQueueDeps) {
    this.#deps = deps;
  }

  /** True while an async scan for `(conversationId, entryId)` is still running (including after a prescan timeout). */
  isInFlight(conversationId: string, entryId: string): boolean {
    return this.#inFlight.has(`${conversationId}:${entryId}`);
  }

  async close(timeoutMs = 2_000): Promise<void> {
    this.#closed = true;
    const pending = [...this.#inFlight.values()].map((item) => item.promise);
    if (pending.length === 0) return;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Prescans an entry before initial broadcast, racing against `timeoutMs`.
   * If the scan exceeds `timeoutMs`, it keeps running in the background and fires `onEntryUpdated` once done.
   */
  async prescanEntry(conversationId: string, entryId: string, entry: unknown, timeoutMs = 1500): Promise<void> {
    if (this.#closed) return;
    const targets = extractEntryFileTargets(entry);
    if (targets.length === 0) return;

    const handle = this.#runEntryScan(conversationId, entryId, targets, false, false);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        handle.promise,
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            handle.notifyOnComplete = true;
            resolve();
          }, timeoutMs);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Schedules a background pass over pending entries for `conversationId`, emitting `entry_updated` once per changed entry. */
  enqueuePending(conversationId: string): void {
    if (this.#closed) return;
    if (this.#drainingConversations.has(conversationId)) {
      this.#rerunConversations.add(conversationId);
      return;
    }
    this.#drainingConversations.add(conversationId);
    queueMicrotask(() => {
      void this.#drainPendingLoop(conversationId)
        .catch(() => undefined)
        .finally(() => {
          this.#drainingConversations.delete(conversationId);
          this.#rerunConversations.delete(conversationId);
        });
    });
  }

  async #drainPendingLoop(conversationId: string): Promise<void> {
    do {
      this.#rerunConversations.delete(conversationId);
      try {
        await this.#drainPendingOnce(conversationId);
      } catch {
        return;
      }
    } while (!this.#closed && this.#rerunConversations.has(conversationId));
  }

  async #drainPendingOnce(conversationId: string): Promise<void> {
    if (this.#closed) return;
    const rows = queryPendingFileEntries(this.#deps.db, conversationId);
    for (const row of rows) {
      if (this.#closed) return;
      const targets = extractEntryFileTargets(row.entry);
      if (targets.length === 0) {
        writeFileScan(this.#deps.db, conversationId, row.entryId, { state: "done", bumpAttempt: false });
        continue;
      }
      const handle = this.#runEntryScan(conversationId, row.entryId, targets, true, true);
      await handle.promise;
    }
  }

  #runEntryScan(conversationId: string, entryId: string, targets: readonly EntryFileTarget[], rescan: boolean, notifyOnComplete: boolean): InFlightScan {
    const key = `${conversationId}:${entryId}`;
    const existing = this.#inFlight.get(key);
    if (existing !== undefined) {
      if (notifyOnComplete) existing.notifyOnComplete = true;
      return existing;
    }

    const record: InFlightScan = {
      notifyOnComplete,
      promise: Promise.resolve(false),
    };

    const job = (async () => {
      try {
        if (this.#closed) return false;
        const existingRefs = rescan ? queryEntryFileRefs(this.#deps.db, conversationId, [entryId]).get(entryId) : undefined;
        const { changed } = await scanEntryFilesAsync(this.#deps.home, this.#deps.store, this.#deps.db, conversationId, entryId, targets, {
          rescan,
          existing: existingRefs,
        });
        if (changed && !this.#closed) {
          const mediaRev = bumpConversationMediaRev(this.#deps.db, conversationId);
          this.#deps.onFilesArchived?.(conversationId, entryId);
          if (record.notifyOnComplete) {
            this.#deps.onEntryUpdated?.(conversationId, entryId, mediaRev);
          }
        }
        return changed;
      } catch {
        return false;
      }
    })().finally(() => {
      if (this.#inFlight.get(key) === record) this.#inFlight.delete(key);
    });

    record.promise = job;
    this.#inFlight.set(key, record);
    return record;
  }
}
