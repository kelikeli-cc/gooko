// Silent syncs to a phone (docs/guardrails/push-and-presence.md I7): they clear the notifications of conversations read
// elsewhere and carry the app icon's count. Each phone's are gathered for a debounce, kept the minimum interval apart and
// to ten an hour (src/push/limits.ts), and name a conversation only while it has no notice (src/push/ledger.ts): one
// that has something new again is not cleared.
import type { Store } from "../store.ts";
import type { EnvelopeVault } from "../vault/envelope.ts";
import type { PushTransport } from "./apns.ts";
import { buildEncryptedSilentSyncEnvelope } from "./crypto.ts";
import type { PushLimits } from "./limits.ts";

const SILENT_SYNC_TTL_SECONDS = 300;
const MAX_RECENT_SILENT_CLEARS = 20;

interface PendingSilentSync {
  readonly conversations: Set<string>;
  /** The app icon's count changed with nothing read (`syncBadge`): the sync goes out even with nothing to clear. */
  badge?: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

export interface SilentSyncDeps {
  readonly store: Store;
  readonly serverVault: EnvelopeVault;
  readonly transport: PushTransport;
  readonly limits: PushLimits;
  readonly now: () => number;
  readonly debounceMs: number;
  /** Whether a sync may go at all: not a smoke-test server, and APNs set up. */
  readonly ready: () => boolean;
  /** The conversation still has something its person has not seen: its notification stays. */
  readonly hasNotice: (userId: string, conversationId: string) => boolean;
  readonly badge: (userId: string) => number;
  readonly keySecret: (deviceId: string) => string;
  readonly tokenSecret: (deviceId: string) => string;
  readonly unregister: (deviceId: string) => void;
}

export class SilentSyncs {
  readonly #deps: SilentSyncDeps;
  readonly #pending = new Map<string, PendingSilentSync>();
  readonly #recentClears = new Map<string, Set<string>>();

  constructor(deps: SilentSyncDeps) {
    this.#deps = deps;
  }

  /** `conversationId` undefined: nothing to clear, the sync carries the app icon's new count (`syncBadge`). */
  queue(deviceId: string, userId: string, conversationId: string | undefined, delayMs = this.#deps.debounceMs): void {
    let entry = this.#pending.get(deviceId);
    if (!entry) {
      entry = { conversations: new Set() };
      this.#pending.set(deviceId, entry);
    }
    if (conversationId === undefined) entry.badge = true;
    else entry.conversations.add(conversationId);
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(
      () => {
        const pending = this.#pending.get(deviceId);
        if (!pending) return;
        this.#pending.delete(deviceId);
        void this.#send(deviceId, userId, [...pending.conversations], pending.badge === true);
      },
      Math.max(0, delayMs),
    );
    entry.timer.unref?.();
  }

  /** A clear of this conversation that has not gone yet is dropped (its reader, or a fresh alert of it). */
  unqueue(deviceId: string, conversationId: string): void {
    const pending = this.#pending.get(deviceId);
    if (!pending) return;
    pending.conversations.delete(conversationId);
    if (pending.conversations.size === 0 && !pending.badge) {
      if (pending.timer) clearTimeout(pending.timer);
      this.#pending.delete(deviceId);
    }
  }

  /** A fresh alert of the conversation went to the phone: any clear of it, waiting or recent, no longer holds. */
  alerted(deviceId: string, conversationId: string): void {
    this.unqueue(deviceId, conversationId);
    this.#recentClears.get(deviceId)?.delete(conversationId);
  }

  forget(deviceId: string): void {
    this.#recentClears.delete(deviceId);
    const pending = this.#pending.get(deviceId);
    if (pending?.timer) clearTimeout(pending.timer);
    this.#pending.delete(deviceId);
  }

  close(): void {
    for (const entry of this.#pending.values()) if (entry.timer) clearTimeout(entry.timer);
    this.#pending.clear();
    this.#recentClears.clear();
  }

  /** `badge`: the app icon's count changed, so the sync goes out even when nothing is left to clear. */
  async #send(deviceId: string, userId: string, clearConversationIds: readonly string[], badge: boolean): Promise<void> {
    const deps = this.#deps;
    if ((clearConversationIds.length === 0 && !badge) || !deps.ready()) return;
    // Drop conversations that have something new again since the clear was queued.
    const cleared = (id: string) => !deps.hasNotice(userId, id);
    const stillRead = clearConversationIds.filter(cleared);
    if (stillRead.length === 0 && !badge) return;

    const row = deps.store.push.activeForUser(userId).find((r) => r.deviceId === deviceId);
    if (!row) return;
    const now = deps.now();
    if (row.backoffUntil !== null && now < row.backoffUntil) return;

    const gate = deps.limits.silentSyncGate(deviceId, now);
    if (!gate.allowed) {
      if (gate.retryInMs !== undefined) {
        for (const id of stillRead) this.queue(deviceId, userId, id, gate.retryInMs);
        if (badge) this.queue(deviceId, userId, undefined, gate.retryInMs);
      }
      return;
    }

    let keyB64: string | undefined;
    let deviceToken: string | undefined;
    try {
      keyB64 = deps.serverVault.get(deps.keySecret(deviceId));
      deviceToken = deps.serverVault.get(deps.tokenSecret(deviceId));
    } catch {
      return;
    }
    if (!keyB64 || !deviceToken) return;

    // Keep a rolling set of still-read conversation IDs so APNs collapseId coalescing never drops an earlier clear.
    let recent = this.#recentClears.get(deviceId);
    if (!recent) {
      recent = new Set();
      this.#recentClears.set(deviceId, recent);
    }
    for (const id of [...recent]) {
      if (!cleared(id)) recent.delete(id);
    }
    for (const id of stillRead) {
      recent.delete(id);
      recent.add(id);
    }
    while (recent.size > MAX_RECENT_SILENT_CLEARS) {
      const oldest = recent.values().next().value;
      if (oldest === undefined) break;
      recent.delete(oldest);
    }

    const pushKey = Buffer.from(keyB64, "base64");
    let built: ReturnType<typeof buildEncryptedSilentSyncEnvelope>;
    try {
      built = buildEncryptedSilentSyncEnvelope({
        key: pushKey,
        deviceId,
        kv: row.keyVersion,
        clearConversationIds: [...recent],
        badge: deps.badge(userId),
        sentAt: now,
      });
    } catch {
      return;
    } finally {
      pushKey.fill(0);
    }

    deps.limits.recordSilentSyncSent(deviceId, now);
    const res = await deps.transport.send({
      environment: row.environment,
      deviceToken,
      topic: row.topic,
      collapseId: built.collapseId,
      payloadJson: built.json,
      expirationEpochSec: Math.floor(now / 1000) + SILENT_SYNC_TTL_SECONDS,
      pushType: "background",
      priority: "5",
    });
    if (!res.ok) {
      if (res.permanent === "unregistered") {
        deps.unregister(deviceId);
      } else if (res.permanent === "bad_token") {
        deps.store.push.disable(deviceId, res.reason, deps.now());
      }
    }
  }
}
