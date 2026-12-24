// Electron main-process history-cache mirroring, initial subscribe piggybacking,
// and macOS network-interface change watcher (split out from file-proxy.ts).
import os from "node:os";
import type { HostInfo, ServerMessage, SubscribeSpec } from "../../../src/protocol.ts";
import type { HistoryCache } from "./history-cache.ts";
import { handleIpc, type IpcRegistrar, type Trusted } from "./ipc-main.ts";

const EPHEMERAL_IFACE_RE = /^(awdl|llw|anpi|ap|bridge|lo)/i;

/** Computes a deterministic fingerprint of routable non-loopback network interfaces (ignoring macOS awdl/llw/fe80 noise). */
export function networkFingerprint(): string {
  const ifaces = os.networkInterfaces();
  const addrs: string[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (EPHEMERAL_IFACE_RE.test(name)) continue;
    for (const item of list ?? []) {
      if (item.internal) continue;
      if (item.family === "IPv6" && item.address.toLowerCase().startsWith("fe80:")) continue;
      addrs.push(`${name}:${item.family}:${item.address}`);
    }
  }
  addrs.sort();
  return addrs.join("|");
}

/** Watches for OS network-interface changes (Wi-Fi switch, a proxy or VPN turned on or off) with 700ms debounce. */
export function startNetworkWatcher(onChange: () => void, intervalMs = 4_000, debounceMs = 700): () => void {
  let last = networkFingerprint();
  let debounceTimer: NodeJS.Timeout | undefined;
  const poll = setInterval(() => {
    const next = networkFingerprint();
    if (next === last) return;
    last = next;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      onChange();
    }, debounceMs);
    debounceTimer.unref?.();
  }, intervalMs);
  poll.unref?.();
  return () => {
    clearInterval(poll);
    clearTimeout(debounceTimer);
  };
}

export interface InitialSubscribeTracker {
  noteSubscribe(conversation: unknown): void;
  noteUnsubscribe(conversation: unknown): void;
  /** What the next `hello` asks for: the conversation on screen, from its last cached entry when there is one. */
  build(): SubscribeSpec | undefined;
  reconcileAfterWelcome(sendUnsubscribe: (conversation: string) => void): void;
  consumeIfRedundant(conversation: string, hasSince: boolean): boolean;
  resetPiggyback(): void;
  unsubscribed(conversation: string): void;
  clearAll(): void;
}

/**
 * Tracks the renderer's desired active conversation across transient disconnects so `hello` can piggyback
 * `subscribe` (saving 1 RTT on reconnect), avoids swallowing explicit full-snapshot resubscribes, and unsubscribes
 * cleanly if the user switched conversations before `welcome` arrived.
 */
export function createInitialSubscribeTracker(getHistoryCache: () => Pick<HistoryCache, "loadLatest">): InitialSubscribeTracker {
  const desired = new Set<string>();
  let piggybacked: { conversation: string; hadSince: boolean; at: number } | undefined;
  return {
    noteSubscribe(conversation) {
      if (typeof conversation !== "string" || !conversation) return;
      desired.delete(conversation);
      desired.add(conversation);
    },
    noteUnsubscribe(conversation) {
      if (typeof conversation !== "string" || !conversation) return;
      desired.delete(conversation);
    },
    build() {
      const conv = [...desired].at(-1);
      if (!conv) {
        piggybacked = undefined;
        return undefined;
      }
      let since: SubscribeSpec["since"];
      try {
        const cached = getHistoryCache().loadLatest(conv, 1);
        const last = cached?.entries?.at(-1);
        const entryId = last?.id;
        if (last && typeof entryId === "string" && entryId) {
          since = {
            seq: last.seq,
            entryId,
            ...(typeof cached?.mediaRev === "number" ? { mediaRev: cached.mediaRev } : {}),
          };
        }
      } catch {}
      piggybacked = { conversation: conv, hadSince: Boolean(since), at: Date.now() };
      return since ? { conversation: conv, since } : { conversation: conv };
    },
    reconcileAfterWelcome(sendUnsubscribe) {
      if (!piggybacked) return;
      if (!desired.has(piggybacked.conversation)) {
        const stale = piggybacked.conversation;
        piggybacked = undefined;
        sendUnsubscribe(stale);
      }
    },
    consumeIfRedundant(conversation, hasSince) {
      if (!piggybacked) return false;
      const fresh = Date.now() - piggybacked.at < 2_500;
      // Never swallow an explicit force-full subscribe (`!hasSince`) when `hello` only requested a delta (`hadSince`).
      const match = fresh && piggybacked.conversation === conversation && (!piggybacked.hadSince || hasSince);
      piggybacked = undefined;
      return match;
    },
    resetPiggyback() {
      piggybacked = undefined;
    },
    /** The server got an unsubscribe for it: a later subscribe is a new one, not the `hello`'s again. */
    unsubscribed(conversation) {
      if (piggybacked?.conversation === conversation) piggybacked = undefined;
    },
    clearAll() {
      desired.clear();
      piggybacked = undefined;
    },
  };
}

export interface HistoryWriteQueue {
  enqueue(job: () => void): void;
  flush(): void;
  clear(): void;
}

/** Serialized off-hot-path HistoryCache write queue so `snapshot`/`entry` IPC reaches the renderer first. */
export function createHistoryWriteQueue(): HistoryWriteQueue {
  const pending: (() => void)[] = [];
  let scheduled = false;
  const flush = () => {
    scheduled = false;
    if (pending.length === 0) return;
    const batch = pending.splice(0, pending.length);
    for (const job of batch) {
      try {
        job();
      } catch {}
    }
  };
  return {
    enqueue(job) {
      pending.push(job);
      if (!scheduled) {
        scheduled = true;
        setImmediate(flush);
      }
    },
    flush,
    clear() {
      pending.length = 0;
      scheduled = false;
    },
  };
}

export interface HistoryCacheIpcDeps {
  readonly ipcMain: Pick<IpcRegistrar, "handle">;
  readonly trusted: Trusted;
  readonly getHistoryCache: () => Pick<HistoryCache, "loadLatest" | "loadOlder" | "searchLocal">;
  readonly flushHistoryCacheWrites: () => void;
}

/** Registers history-cache IPC handlers (`gooko:cacheLoadLatest`, `gooko:cacheLoadOlder`, `gooko:cacheSearch`). */
export function registerHistoryCacheIpc({ ipcMain, trusted, getHistoryCache, flushHistoryCacheWrites }: HistoryCacheIpcDeps) {
  return handleIpc(ipcMain, {
    "gooko:cacheLoadLatest": (event, conversation, limit) => {
      if (!trusted(event) || typeof conversation !== "string" || !conversation) return undefined;
      const safeLimit = typeof limit === "number" && Number.isFinite(limit) ? Math.max(1, Math.min(200, Math.floor(limit))) : 100;
      try {
        flushHistoryCacheWrites();
        return getHistoryCache().loadLatest(conversation, safeLimit);
      } catch {
        return undefined;
      }
    },
    "gooko:cacheLoadOlder": (event, conversation, epoch, beforeSeq, limit) => {
      if (!trusted(event) || typeof conversation !== "string" || !conversation) return undefined;
      if (typeof epoch !== "number" || !Number.isSafeInteger(epoch)) return undefined;
      if (typeof beforeSeq !== "number" || !Number.isSafeInteger(beforeSeq) || beforeSeq <= 1) return undefined;
      const safeLimit = typeof limit === "number" && Number.isFinite(limit) ? Math.max(1, Math.min(200, Math.floor(limit))) : 160;
      try {
        flushHistoryCacheWrites();
        return getHistoryCache().loadOlder(conversation, epoch, beforeSeq, safeLimit);
      } catch {
        return undefined;
      }
    },
    "gooko:cacheSearch": (event, query, options) => {
      if (!trusted(event) || typeof query !== "string") return { query: "", tookMs: 0, messages: [] };
      const opts: { conversationIds?: unknown; limit?: unknown } = options && typeof options === "object" ? options : {};
      try {
        flushHistoryCacheWrites();
        return getHistoryCache().searchLocal(query, {
          conversationIds: Array.isArray(opts.conversationIds) ? opts.conversationIds.filter((id) => typeof id === "string") : undefined,
          limit: typeof opts.limit === "number" ? opts.limit : undefined,
        });
      } catch {
        return { query, tookMs: 0, messages: [] };
      }
    },
  });
}

export interface HistoryMirrorContext {
  /** This app's PROTOCOL_VERSION: frames of a server on another one are not cached. */
  readonly protocolVersion: number;
  readonly hostInfo: HostInfo | undefined;
  readonly getHistoryCache: () => Pick<HistoryCache, "bindDevice" | "adoptEpoch" | "save" | "replaceEntries">;
  readonly historyWrites: Pick<HistoryWriteQueue, "enqueue" | "clear">;
  readonly conversationEpochs: Map<string, number>;
  readonly pendingHistoryEpochs: Map<string, number>;
}

/** Mirrors server history frames (`welcome`/`snapshot`/`entry`/`entry_updated`/`history`) into SQLite when protocol matches. */
export function mirrorHistoryMessage(
  message: ServerMessage,
  { protocolVersion, hostInfo, getHistoryCache, historyWrites, conversationEpochs, pendingHistoryEpochs }: HistoryMirrorContext,
): void {
  if (message.t === "welcome") {
    try {
      historyWrites.clear();
      if (message.self?.deviceId && message.host?.protocol === protocolVersion) {
        getHistoryCache().bindDevice(message.self.deviceId, `${message.host?.historyGeneration ?? ""}/p${protocolVersion}`);
      }
    } catch {}
    return;
  }
  const protoOk = hostInfo?.protocol === protocolVersion;
  if (message.t === "snapshot") {
    conversationEpochs.set(message.conversation, message.epoch);
    pendingHistoryEpochs.delete(message.conversation);
    if (!protoOk) return;
    const mediaRev = typeof message.mediaRev === "number" ? message.mediaRev : undefined;
    const isDelta = message.delta === true;
    if (isDelta) historyWrites.enqueue(() => getHistoryCache().adoptEpoch(message.conversation, message.epoch, mediaRev));
    if (Array.isArray(message.entries) && message.entries.length > 0) {
      historyWrites.enqueue(() => getHistoryCache().save(message.conversation, message.epoch, message.entries, message.total, mediaRev, { isDelta }));
    }
  } else if (message.t === "entry") {
    conversationEpochs.set(message.conversation, message.epoch);
    if (protoOk) historyWrites.enqueue(() => getHistoryCache().save(message.conversation, message.epoch, [message.entry]));
  } else if (message.t === "entry_updated") {
    if (protoOk && message.entry && typeof message.epoch === "number") {
      const mediaRev = typeof message.mediaRev === "number" ? message.mediaRev : undefined;
      historyWrites.enqueue(() => getHistoryCache().replaceEntries(message.conversation, message.epoch, [message.entry], mediaRev));
    }
  } else if (message.t === "history") {
    const epoch = conversationEpochs.get(message.conversation);
    const requestedEpoch = pendingHistoryEpochs.get(message.conversation);
    pendingHistoryEpochs.delete(message.conversation);
    if (protoOk && typeof epoch === "number" && requestedEpoch === epoch && Array.isArray(message.entries) && message.entries.length > 0) {
      historyWrites.enqueue(() => getHistoryCache().save(message.conversation, epoch, message.entries));
    }
  }
}
