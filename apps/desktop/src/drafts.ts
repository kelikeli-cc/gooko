// Per-conversation & new-session composer draft store:
// - Keeps text drafts in memory (sync) and persists to localStorage (debounced + flushed on pagehide/beforeunload)
//   with a 14-day automatic TTL expiry and 50-entry LRU bound.
// - Syncs conversation drafts across devices through the Gooko server (600ms debounced push, immediate clear,
//   timestamp LWW merge with offline dirty tracking so deletes never resurrect and offline edits never get lost).
// - Keeps staged attachments in memory across conversation switches (including in-flight uploads) and revokes blob URLs
//   only when attachments are removed, sent, evicted, or cleared on archive/unpair.
import { useCallback, useSyncExternalStore } from "react";
import { parseQuote } from "../../../src/shared/message-quote.ts";
import type { DraftRecord, FileObject, MessageQuote, QueuedMessage } from "./client.ts";
import { isRenderableInlineImageMime, isSvgMime, isVideoMime } from "./files/resolver.ts";

export interface DraftAttachment {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly isImage: boolean;
  /** A video: `previewUrl` is the local file, shown as its first frame. */
  readonly isVideo?: boolean;
  /** Upload progress, 0..1, while uploading. */
  readonly progress?: number;
  readonly previewUrl?: string;
  readonly file?: File;
  readonly status: "uploading" | "ready" | "error";
  readonly uploaded?: FileObject;
  readonly error?: string;
  /** Stops its upload, for one taken out meanwhile; does nothing once it is up. */
  readonly cancel?: () => void;
}

interface StoredTextDraft {
  readonly text: string;
  readonly updatedAt: number;
  /** The draft's files already on the host: synced with the text, and kept across a reload. */
  readonly files?: readonly FileObject[];
  /** What the draft replies to: synced and kept like its files. */
  readonly quote?: MessageQuote;
  /** True when edited locally and not yet acknowledged by the server (protects offline edits on reconnect). */
  readonly dirtyCloud?: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type CloudDraftPusher = (conversation: string, text: string, updatedAt: number, files: readonly FileObject[], quote?: MessageQuote) => Promise<void>;

const STORAGE_KEY = "gooko.composerDrafts.v2";
const MAX_DRAFTS = 50;
const MAX_DRAFT_CHARS = 64 * 1024;
export const DRAFT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const SAVE_DEBOUNCE_MS = 200;
const CLOUD_DEBOUNCE_MS = 600;
const EMPTY_ATTACHMENTS: readonly DraftAttachment[] = [];

const isCloudKey = (key: string) => Boolean(key) && !key.startsWith("__");

export const isImageFile = (file: File) => {
  if (isSvgMime(file.type) || /\.svg$/i.test(file.name)) return false;
  return isRenderableInlineImageMime(file.type) || /\.(png|jpe?g|webp|gif|avif|bmp|hei[cf])$/i.test(file.name);
};
/** No browser draws a HEIC: the host makes a JPEG of it on upload (its word on `mediaType` then stands), and that shows. */
export const isHeicFile = (file: File) => /\.hei[cf]$/i.test(file.name) || /^image\/hei[cf]/i.test(file.type);

type DraftContent = Pick<StoredTextDraft, "text" | "files" | "quote">;

/** Text, files or a quote: anything to keep. */
const hasContent = (entry: DraftContent | undefined) => Boolean(entry && (entry.text.trim() || entry.files?.length || entry.quote));

const sameQuote = (a: MessageQuote | undefined, b: MessageQuote | undefined) => a?.text === b?.text && a?.seq === b?.seq;

const sameFiles = (a: readonly FileObject[] = [], b: readonly FileObject[] = []) =>
  a.length === b.length && a.every((ref, i) => ref.id === b[i]?.id && ref.name === b[i]?.name);

/** A synced file as the composer shows it: ready, its thumbnail loaded via `gooko-file://files/<id>?variant=thumb`. */
function fromFile(file: FileObject): DraftAttachment {
  return {
    id: `host:${file.id}`,
    name: file.name,
    size: file.size,
    isImage: isRenderableInlineImageMime(file.mediaType),
    ...(isVideoMime(file.mediaType) ? { isVideo: true } : {}),
    status: "ready",
    uploaded: file,
  };
}

function revokeBlobUrl(url?: string): void {
  if (url?.startsWith("blob:") && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore already-revoked or non-browser environments.
    }
  }
}

/** One text under another in the same draft. */
export const joinDraft = (first: string, second: string) => (!first.trim() ? second : !second.trim() ? first : `${first.trimEnd()}\n\n${second}`);

/** What a draft has besides `sent`, a message on its way that it still holds at its start; undefined when it does not. */
const besidesSent = (text: string, sent: string) => {
  if (text === sent) return "";
  const head = `${sent.trimEnd()}\n\n`;
  return sent.trim() && text.startsWith(head) ? text.slice(head.length) : undefined;
};

/** The draft with a message that could not be sent back in front of what has come since, unless it still has it. */
export const withUnsent = (sent: string, since: string) => (besidesSent(since, sent) === undefined ? joinDraft(sent, since) : since);

/** An attachment leaves the composer: its picture is let go of, and an upload still going stops. */
export function release(item: DraftAttachment): void {
  item.cancel?.();
  revokeBlobUrl(item.previewUrl);
}

export interface DraftStore {
  getText(key: string): string;
  setText(key: string, text: string): void;
  /** Messages that were sent and reached no agent go back behind what the draft has: words, files, and the first quote if it has none. Returns the ones that fit. */
  putBack<M extends Pick<QueuedMessage, "text" | "files" | "quote">>(key: string, messages: readonly M[]): readonly M[];
  restoreUnsent(key: string, text: string, files: readonly FileObject[]): (() => void) | undefined;
  getQuote(key: string): MessageQuote | undefined;
  /** What the draft replies to: a new quote takes the place of the last, undefined takes it out. */
  setQuote(key: string, quote: MessageQuote | undefined): void;
  getAttachments(key: string): readonly DraftAttachment[];
  appendAttachment(key: string, item: DraftAttachment, seedText?: string): void;
  updateAttachment(key: string, id: string, patch: Partial<DraftAttachment>): void;
  removeAttachment(key: string, id: string): void;
  clearSubmitted(key: string, expectedText: string, submittedIds: ReadonlySet<string>, quote?: MessageQuote): void;
  clear(key: string, options?: { readonly syncCloud?: boolean }): void;
  clearAll(): void;
  hasDraft(key: string): boolean;
  draftPreview(key: string): string | undefined;
  flush(): void;
  setCloudPusher(pusher?: CloudDraftPusher): void;
  applyRemoteSnapshot(remoteDrafts: Readonly<Record<string, DraftRecord>>): void;
  applyRemoteDraft(conversation: string, text: string, updatedAt: number, files?: readonly FileObject[], quote?: MessageQuote): void;
  subscribe(listener: () => void, ignoreKey?: string): () => void;
  /** The draft's text changed from outside its composer: another device's (`putBack` false), or messages put back into it. */
  subscribeRemote(key: string, listener: (text: string, putBack: boolean) => void): () => void;
  version(): number;
}

export function createDraftStore(
  options: { storage?: StorageLike | null; debounceMs?: number; cloudDebounceMs?: number; attachWindowListeners?: boolean; now?: () => number } = {},
): DraftStore {
  const storage: StorageLike | null = options.storage !== undefined ? options.storage : typeof localStorage !== "undefined" ? localStorage : null;
  const debounceMs = options.debounceMs ?? SAVE_DEBOUNCE_MS;
  const cloudDebounceMs = options.cloudDebounceMs ?? CLOUD_DEBOUNCE_MS;
  const now = options.now ?? Date.now;
  const textMap = new Map<string, StoredTextDraft>();
  const recoveredDrafts = new WeakSet<StoredTextDraft>();
  const attachmentMap = new Map<string, DraftAttachment[]>();
  const listeners = new Map<() => void, string | undefined>();
  const remoteListeners = new Map<string, Set<(text: string, putBack: boolean) => void>>();
  const cloudTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let cloudPusher: CloudDraftPusher | undefined;
  let rev = 0;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;

  const isExpired = (updatedAt: number) => now() - updatedAt > DRAFT_TTL_MS;

  // Hydrate persisted text drafts (including dirty deletion tombstones) on startup, dropping expired (>14d) entries.
  if (storage) {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          let pruned = false;
          for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            if (!k || !v || typeof v !== "object") continue;
            const entry = v as { text?: unknown; updatedAt?: unknown; dirtyCloud?: unknown; files?: unknown; quote?: unknown };
            if (typeof entry.text !== "string") continue;
            const files =
              Array.isArray(entry.files) && entry.files.length > 0
                ? (entry.files as FileObject[]).filter((f) => f && typeof f.id === "string" && typeof f.name === "string" && typeof f.mediaType === "string")
                : undefined;
            const validFiles = files && files.length > 0 ? files : undefined;
            const quote = parseQuote(entry.quote);
            const empty = !entry.text.trim() && !validFiles && !quote;
            const isTombstone = empty && entry.dirtyCloud === true && isCloudKey(k);
            if (empty && !isTombstone) continue;
            const updatedAt = typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt) ? entry.updatedAt : now();
            if (isExpired(updatedAt)) {
              pruned = true;
              continue;
            }
            textMap.set(k, {
              text: isTombstone ? "" : entry.text.slice(0, MAX_DRAFT_CHARS),
              updatedAt,
              ...(validFiles ? { files: validFiles } : {}),
              ...(quote ? { quote } : {}),
              ...(entry.dirtyCloud === true ? { dirtyCloud: true } : {}),
            });
            if (validFiles) attachmentMap.set(k, validFiles.map(fromFile));
          }
          enforceLimit();
          if (pruned) scheduleSave();
        }
      }
    } catch {
      // Ignore corrupt storage data.
    }
  }

  function emit(changedKey?: string): void {
    rev += 1;
    for (const [listener, ignoreKey] of listeners) {
      if (changedKey && ignoreKey === changedKey) continue;
      listener();
    }
  }

  function emitRemote(key: string, text: string, putBack = false): void {
    const subs = remoteListeners.get(key);
    if (!subs) return;
    for (const listener of subs) listener(text, putBack);
  }

  function enforceLimit(): void {
    if (textMap.size <= MAX_DRAFTS) return;
    const sorted = [...textMap.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt);
    while (textMap.size > MAX_DRAFTS && sorted.length > 0) {
      const oldest = sorted.shift();
      if (oldest) textMap.delete(oldest[0]);
    }
  }

  function dropExpiredDraft(key: string, entry: StoredTextDraft): boolean {
    if (!isExpired(entry.updatedAt)) return false;
    textMap.delete(key);
    cancelCloudTimer(key);
    if (entry.files?.length) adoptRemoteAttachments(key, []);
    if (entry.text) {
      queueMicrotask(() => {
        if (!textMap.has(key)) emitRemote(key, "");
      });
    }
    return true;
  }

  function currentDraft(key: string): StoredTextDraft | undefined {
    const entry = textMap.get(key);
    if (entry && dropExpiredDraft(key, entry)) {
      scheduleSave();
      return undefined;
    }
    return entry;
  }

  function pruneExpired(): boolean {
    let removed = false;
    for (const [key, entry] of textMap) {
      if (dropExpiredDraft(key, entry)) removed = true;
    }
    if (removed) scheduleSave();
    return removed;
  }

  function flush(): void {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    if (!dirty || !storage) return;
    dirty = false;
    try {
      if (textMap.size === 0) {
        storage.removeItem(STORAGE_KEY);
      } else {
        const obj: Record<string, StoredTextDraft> = {};
        for (const [k, v] of textMap) if (!recoveredDrafts.has(v)) obj[k] = v;
        storage.setItem(STORAGE_KEY, JSON.stringify(obj));
      }
    } catch {
      // Ignore quota / private-mode storage errors; in-memory drafts still work.
    }
  }

  function scheduleSave(): void {
    dirty = true;
    if (!storage) return;
    if (debounceMs <= 0) {
      flush();
      return;
    }
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, debounceMs);
  }

  function cancelCloudTimer(key: string): void {
    const pendingTimer = cloudTimers.get(key);
    if (pendingTimer !== undefined) {
      clearTimeout(pendingTimer);
      cloudTimers.delete(key);
    }
  }

  function pushCloudNow(key: string, text: string, updatedAt: number): void {
    cancelCloudTimer(key);
    if (!cloudPusher || !isCloudKey(key)) return;
    const { files = [], quote } = textMap.get(key) ?? {};
    void cloudPusher(key, text, updatedAt, files, quote)
      .then(() => {
        const current = textMap.get(key);
        if (current && current.updatedAt === updatedAt && current.dirtyCloud) {
          if (!hasContent(current)) textMap.delete(key);
          else textMap.set(key, { ...current, dirtyCloud: undefined });
          scheduleSave();
        }
      })
      .catch(() => {
        // Keep dirtyCloud=true (including empty tombstones) so the next reconnect reconciles it.
      });
  }

  function scheduleCloudPush(key: string, text: string, updatedAt: number, immediate = false): void {
    if (!isCloudKey(key)) return;
    const prev = cloudTimers.get(key);
    if (prev !== undefined) clearTimeout(prev);
    if (immediate || cloudDebounceMs <= 0) {
      cloudTimers.delete(key);
      pushCloudNow(key, text, updatedAt);
      return;
    }
    cloudTimers.set(
      key,
      setTimeout(() => {
        cloudTimers.delete(key);
        pushCloudNow(key, text, updatedAt);
      }, cloudDebounceMs),
    );
  }

  if (options.attachWindowListeners !== false && typeof window !== "undefined") {
    const onHide = () => flush();
    window.addEventListener("pagehide", onHide);
    window.addEventListener("beforeunload", onHide);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flush();
      });
    }
  }

  /** Changes one part of a draft on this device: the rest of it stays, and all of it is stamped now and owed to the cloud. */
  function edit(key: string, change: Partial<DraftContent>): StoredTextDraft {
    const next = { text: "", ...textMap.get(key), ...change, updatedAt: now(), dirtyCloud: true };
    textMap.set(key, next);
    return next;
  }

  function releaseList(list: readonly DraftAttachment[] | undefined): void {
    if (!list) return;
    for (const item of list) release(item);
  }

  /** After the composer's attachments changed: when the ones on the host are not what the draft has, the draft takes
   * them (stamped now) and goes to the cloud, so another device sees them. */
  function syncRefs(key: string, seedText?: string, push = true): boolean {
    if (!isCloudKey(key)) return false;
    const refs = (attachmentMap.get(key) ?? []).flatMap((item) => (item.status === "ready" && item.uploaded ? [item.uploaded] : []));
    const entry = textMap.get(key);
    const text = seedText?.trim() ? seedText.slice(0, MAX_DRAFT_CHARS) : (entry?.text ?? "");
    if (text === (entry?.text ?? "") && sameFiles(entry?.files, refs) && !(entry && recoveredDrafts.has(entry))) return false;
    const { updatedAt } = edit(key, { text, files: refs.length ? refs : undefined });
    enforceLimit();
    scheduleSave();
    if (push) scheduleCloudPush(key, text, updatedAt, true);
    return true;
  }

  /** A newer draft from the host: its files replace the ready ones here; ones still uploading here stay. */
  function adoptRemoteAttachments(key: string, refs: readonly FileObject[]): void {
    const prev = attachmentMap.get(key) ?? [];
    const byId = new Map(prev.flatMap((item) => (item.status === "ready" && item.uploaded ? [[item.uploaded.id, item] as const] : [])));
    const kept = refs.map((ref) => byId.get(ref.id) ?? fromFile(ref));
    const keptIds = new Set(kept.map((item) => item.id));
    for (const item of prev) if (item.status === "ready" && !keptIds.has(item.id)) revokeBlobUrl(item.previewUrl);
    const next = [...kept, ...prev.filter((item) => item.status !== "ready")];
    if (next.length === 0) attachmentMap.delete(key);
    else attachmentMap.set(key, next);
  }

  return {
    getText(key: string): string {
      return currentDraft(key)?.text ?? "";
    },

    putBack(key, messages) {
      const before = currentDraft(key);
      let text = before?.text ?? "";
      const taken = [];
      for (const message of messages) {
        const next = joinDraft(text, message.text.trim());
        if (next.length > MAX_DRAFT_CHARS) break;
        text = next;
        taken.push(message);
      }
      if (taken.length === 0) return taken;
      const items = [...(attachmentMap.get(key) ?? [])];
      for (const file of taken.flatMap((message) => message.files ?? [])) if (!items.some((item) => item.uploaded?.id === file.id)) items.push(fromFile(file));
      if (items.length > 0) attachmentMap.set(key, items);
      const refs = items.flatMap((item) => (item.status === "ready" && item.uploaded ? [item.uploaded] : []));
      const next = edit(key, {
        text,
        files: refs.length ? refs : undefined,
        quote: before?.quote ?? taken.find((message) => message.quote)?.quote,
      });
      enforceLimit();
      // Kept here before the host is told to let go of them.
      dirty = true;
      flush();
      scheduleCloudPush(key, next.text, next.updatedAt, true);
      emitRemote(key, next.text, true);
      emit();
      return taken;
    },

    restoreUnsent(key, text, files) {
      if (hasContent(currentDraft(key)) || attachmentMap.get(key)?.length || !files.length) return;
      const entry = { text: text.slice(0, MAX_DRAFT_CHARS), updatedAt: now(), files };
      const items = files.map(fromFile);
      recoveredDrafts.add(entry);
      textMap.set(key, entry);
      attachmentMap.set(key, items);
      emitRemote(key, entry.text);
      emit();
      return () => {
        if (textMap.get(key) !== entry || attachmentMap.get(key) !== items) return;
        textMap.delete(key);
        attachmentMap.delete(key);
        releaseList(items);
        emitRemote(key, "");
        emit();
      };
    },

    setText(key: string, text: string): void {
      const clamped = text.length > MAX_DRAFT_CHARS ? text.slice(0, MAX_DRAFT_CHARS) : text;
      const prevEntry = currentDraft(key);
      const existing = prevEntry?.text ?? "";
      if (clamped === existing) return;
      if (!clamped.trim()) {
        if (!prevEntry?.text.trim()) return;
        // Keep a dirty tombstone until the server acknowledges the clear so reconnect never resurrects it.
        if (isCloudKey(key) || prevEntry.files) scheduleCloudPush(key, "", edit(key, { text: "" }).updatedAt, true);
        else textMap.delete(key);
        scheduleSave();
        emit(key);
        return;
      }
      const { updatedAt } = edit(key, { text: clamped });
      enforceLimit();
      scheduleSave();
      scheduleCloudPush(key, clamped, updatedAt, false);
      emit(key);
    },

    getQuote(key: string): MessageQuote | undefined {
      return currentDraft(key)?.quote;
    },

    setQuote(key: string, picked: MessageQuote | undefined): void {
      // Cut as the host cuts it: a whole long message is not kept here and sent again with every change to the text.
      const quote = parseQuote(picked);
      if (!isCloudKey(key) || sameQuote(currentDraft(key)?.quote, quote)) return;
      const { text, updatedAt } = edit(key, { quote });
      enforceLimit();
      scheduleSave();
      scheduleCloudPush(key, text, updatedAt, true);
      emit();
    },

    getAttachments(key: string): readonly DraftAttachment[] {
      currentDraft(key);
      return attachmentMap.get(key) ?? EMPTY_ATTACHMENTS;
    },

    appendAttachment(key: string, item: DraftAttachment, seedText?: string): void {
      const entry = currentDraft(key);
      const prev = attachmentMap.get(key) ?? [];
      attachmentMap.set(key, [...prev, item]);
      syncRefs(key, !hasContent(entry) && prev.length === 0 ? seedText : undefined);
      emit();
    },

    updateAttachment(key: string, id: string, patch: Partial<DraftAttachment>): void {
      currentDraft(key);
      const prev = attachmentMap.get(key);
      if (!prev) return;
      let changed = false;
      const next = prev.map((it) => {
        if (it.id !== id) return it;
        changed = true;
        return { ...it, ...patch };
      });
      if (!changed) return;
      attachmentMap.set(key, next);
      syncRefs(key);
      emit(key);
    },

    removeAttachment(key: string, id: string): void {
      currentDraft(key);
      const prev = attachmentMap.get(key);
      if (!prev) return;
      const target = prev.find((it) => it.id === id);
      if (!target) return;
      release(target);
      const next = prev.filter((it) => it.id !== id);
      if (next.length === 0) attachmentMap.delete(key);
      else attachmentMap.set(key, next);
      syncRefs(key);
      emit();
    },

    clearSubmitted(key: string, expectedText: string, submittedIds: ReadonlySet<string>, quote?: MessageQuote): void {
      let changed = false;
      // The draft goes to the cloud once, without the text and the attachments sent: two saves stamped the same
      // millisecond would show the attachments alone on the other devices meanwhile.
      let push = false;
      if (submittedIds.size > 0) {
        const prev = attachmentMap.get(key);
        if (prev) {
          const kept: DraftAttachment[] = [];
          for (const item of prev) {
            if (submittedIds.has(item.id)) {
              revokeBlobUrl(item.previewUrl);
              changed = true;
            } else {
              kept.push(item);
            }
          }
          if (kept.length === 0) attachmentMap.delete(key);
          else attachmentMap.set(key, kept);
          push = syncRefs(key, undefined, false);
        }
      }
      const stored = textMap.get(key);
      // The quote goes with the message sent; one picked meanwhile is for the next.
      const quoteSent = Boolean(quote && sameQuote(stored?.quote, quote));
      // Messages put back while it was on its way went behind it: they stay.
      const left = stored && besidesSent(stored.text, expectedText);
      if (stored && (quoteSent || left !== undefined)) {
        const text = left ?? stored.text;
        if (text || isCloudKey(key)) edit(key, { text, ...(quoteSent ? { quote: undefined } : {}) });
        else textMap.delete(key);
        scheduleSave();
        push = true;
        // A composer opened while it was on its way shows the text again from here: it goes from there too.
        if (left !== undefined) emitRemote(key, text, text !== "");
        changed = true;
      }
      const entry = textMap.get(key);
      if (push) scheduleCloudPush(key, entry?.text ?? "", entry?.updatedAt ?? now(), true);
      if (changed) emit();
    },

    clear(key: string, opts?: { readonly syncCloud?: boolean }): void {
      cancelCloudTimer(key);
      const prevEntry = textMap.get(key);
      const hadContent = hasContent(prevEntry);
      if (prevEntry) {
        if (opts?.syncCloud !== false && isCloudKey(key)) {
          const ts = now();
          textMap.set(key, { text: "", updatedAt: ts, dirtyCloud: true });
          scheduleSave();
          scheduleCloudPush(key, "", ts, true);
        } else {
          textMap.delete(key);
          scheduleSave();
        }
      }
      const hadAtts = attachmentMap.get(key);
      if (hadAtts) {
        releaseList(hadAtts);
        attachmentMap.delete(key);
      }
      if (hadContent || hadAtts) emit();
    },

    clearAll(): void {
      const hadAny = textMap.size > 0 || attachmentMap.size > 0;
      for (const timer of cloudTimers.values()) clearTimeout(timer);
      cloudTimers.clear();
      textMap.clear();
      for (const list of attachmentMap.values()) releaseList(list);
      attachmentMap.clear();
      dirty = true;
      flush();
      if (hadAny) emit();
    },

    hasDraft(key: string): boolean {
      return hasContent(currentDraft(key)) || (attachmentMap.get(key)?.length ?? 0) > 0;
    },

    draftPreview(key: string): string | undefined {
      const entry = currentDraft(key);
      if (entry?.text.trim()) {
        return entry.text.replace(/\s+/g, " ").trim();
      }
      const atts = attachmentMap.get(key);
      if (atts && atts.length > 0) {
        return atts[0]?.name;
      }
      return entry?.quote?.text.replace(/\s+/g, " ").trim();
    },

    flush,

    setCloudPusher(pusher?: CloudDraftPusher): void {
      cloudPusher = pusher;
    },

    applyRemoteSnapshot(remoteDrafts: Readonly<Record<string, DraftRecord>>): void {
      let changed = pruneExpired();
      const remoteKeys = new Set<string>();
      for (const [key, remote] of Object.entries(remoteDrafts)) {
        if (!isCloudKey(key) || !hasContent(remote) || isExpired(remote.updatedAt)) continue;
        remoteKeys.add(key);
        const stored = textMap.get(key);
        const local = stored && !recoveredDrafts.has(stored) ? stored : undefined;
        if (!local || remote.updatedAt > local.updatedAt) {
          cancelCloudTimer(key);
          const clamped = remote.text.slice(0, MAX_DRAFT_CHARS);
          const refs = remote.files ?? [];
          if (
            local?.text !== clamped ||
            local.updatedAt !== remote.updatedAt ||
            local.dirtyCloud ||
            !sameFiles(local.files, refs) ||
            !sameQuote(local.quote, remote.quote)
          ) {
            textMap.set(key, {
              text: clamped,
              updatedAt: remote.updatedAt,
              ...(refs.length ? { files: refs } : {}),
              ...(remote.quote ? { quote: remote.quote } : {}),
            });
            adoptRemoteAttachments(key, refs);
            changed = true;
            emitRemote(key, clamped);
          }
        } else if (local.updatedAt > remote.updatedAt || local.dirtyCloud) {
          pushCloudNow(key, local.text, local.updatedAt);
        }
      }
      for (const [key, local] of [...textMap.entries()]) {
        if (!isCloudKey(key) || remoteKeys.has(key) || recoveredDrafts.has(local)) continue;
        if (local.dirtyCloud) {
          if (!hasContent(local)) {
            textMap.delete(key);
            changed = true;
          } else {
            pushCloudNow(key, local.text, local.updatedAt);
          }
        } else {
          textMap.delete(key);
          if (local.files) adoptRemoteAttachments(key, []);
          changed = true;
          emitRemote(key, "");
        }
      }
      if (changed) {
        enforceLimit();
        scheduleSave();
        emit();
      }
    },

    applyRemoteDraft(conversation: string, text: string, updatedAt: number, files: readonly FileObject[] = [], quote?: MessageQuote): void {
      if (!isCloudKey(conversation)) return;
      const stored = textMap.get(conversation);
      const local = stored && !recoveredDrafts.has(stored) ? stored : undefined;
      if (local && local.updatedAt > updatedAt) return;
      const empty = !hasContent({ text, files, ...(quote ? { quote } : {}) });
      if (stored && !local && empty) return;
      cancelCloudTimer(conversation);
      const clamped = text.slice(0, MAX_DRAFT_CHARS);
      const hadRefs = (attachmentMap.get(conversation) ?? []).some((item) => item.status === "ready");
      if (empty) {
        const had = textMap.delete(conversation);
        if (hadRefs) adoptRemoteAttachments(conversation, []);
        if (had || hadRefs) {
          scheduleSave();
          emit();
        }
        emitRemote(conversation, "");
        return;
      }
      if (local?.text === clamped && local.updatedAt === updatedAt && !local.dirtyCloud && sameFiles(local.files, files) && sameQuote(local.quote, quote))
        return;
      textMap.set(conversation, { text: clamped, updatedAt, ...(files.length ? { files } : {}), ...(quote ? { quote } : {}) });
      adoptRemoteAttachments(conversation, files);
      enforceLimit();
      scheduleSave();
      emit();
      emitRemote(conversation, clamped);
    },

    subscribe(listener: () => void, ignoreKey?: string): () => void {
      listeners.set(listener, ignoreKey);
      return () => listeners.delete(listener);
    },

    subscribeRemote(key: string, listener: (text: string, putBack: boolean) => void): () => void {
      let set = remoteListeners.get(key);
      if (!set) {
        set = new Set();
        remoteListeners.set(key, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) remoteListeners.delete(key);
      };
    },

    version(): number {
      return rev;
    },
  };
}

export const draftStore = createDraftStore();

const getDraftVersion = () => draftStore.version();

export function useDraftRevision(ignoreKey?: string): number {
  const subscribe = useCallback((listener: () => void) => draftStore.subscribe(listener, ignoreKey), [ignoreKey]);
  return useSyncExternalStore(subscribe, getDraftVersion);
}
