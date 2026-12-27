// A read needs a person (docs/plans/2026-12-20-push-notices.md, D9). `conversations.markRead` from a device that is `away` (locked,
// asleep, idle, only computer control at the host, or with no presence yet) marks nothing: a Mac left unlocked with
// Gooko in front would otherwise read every reply and take its notification off the phone. The read is kept, by
// device, and applied when presence finds that device `focused` within `KEPT_READ_WINDOW_MS`, because an iPhone coming
// to the front can send `conversations.markRead` before its own state frame: refusing it would leave the conversation unread on the
// host while the phone shows it read. That race is all the keeping is for, so an older kept read is dropped: applied an
// hour later, it would mark read, and take off the phone, a reply that came meanwhile and nobody has seen. Kept reads
// live in memory only; a device that is gone loses them. A desktop sends its read again when its person is back.
import type { ConversationHost } from "../conversations.ts";
import type { ClientPresenceSnapshot, PushClientPresence } from "./routing.ts";
import type { PushService } from "./service.ts";

/** How long a read from a device nobody is at waits for that device to say someone is (its own state frame). */
export const KEPT_READ_WINDOW_MS = 15_000;

export interface ReadGateDeps {
  /** The person's devices as push routing sees them (the host's own app already `away` when only automation is at it). */
  readonly devicesForUser: (userId: string) => readonly ClientPresenceSnapshot[];
  /** Marks the conversation read for the person and withdraws its notifications, with this device as the reader. */
  readonly apply: (userId: string, conversationId: string, readerDeviceId: string) => void;
  readonly now?: () => number;
}

interface Kept {
  readonly userId: string;
  /** Conversation id to when its read was kept. */
  readonly conversations: Map<string, number>;
}

export class ReadGate {
  readonly #deps: ReadGateDeps;
  readonly #kept = new Map<string, Kept>();
  readonly #now: () => number;

  constructor(deps: ReadGateDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  /** A device asked to mark a conversation read: applied now when someone is at that device, kept otherwise. */
  markRead(userId: string, deviceId: string, conversationId: string): "read" | "kept" {
    const device = this.#deps.devicesForUser(userId).find((d) => d.deviceId === deviceId);
    if (!device || device.state === "away") {
      const kept = this.#kept.get(deviceId);
      const at = this.#now();
      if (kept && kept.userId === userId) kept.conversations.set(conversationId, at);
      else this.#kept.set(deviceId, { userId, conversations: new Map([[conversationId, at]]) });
      return "kept";
    }
    this.#read(userId, conversationId, deviceId);
    return "read";
  }

  /**
   * Presence changed for this person (or, with no person, for anyone: the host's own activity changed). A device now
   * `focused` has its kept reads from the last `KEPT_READ_WINDOW_MS` applied; older ones, and those of a device no
   * longer connected, are dropped.
   */
  presenceChanged(userId?: string): void {
    const users = userId === undefined ? new Set([...this.#kept.values()].map((k) => k.userId)) : new Set([userId]);
    for (const user of users) {
      const devices = this.#deps.devicesForUser(user);
      const since = this.#now() - KEPT_READ_WINDOW_MS;
      for (const [deviceId, kept] of [...this.#kept]) {
        if (kept.userId !== user) continue;
        for (const [conversationId, at] of [...kept.conversations]) if (at < since) kept.conversations.delete(conversationId);
        const device = devices.find((d) => d.deviceId === deviceId);
        if (!device || kept.conversations.size === 0) {
          this.#kept.delete(deviceId);
          continue;
        }
        if (device.state !== "focused") continue;
        this.#kept.delete(deviceId);
        for (const conversationId of kept.conversations.keys()) this.#read(user, conversationId, deviceId);
      }
    }
  }

  /** The reads kept for a device, waiting for someone to be at it. */
  pendingFor(deviceId: string): readonly string[] {
    return [...(this.#kept.get(deviceId)?.conversations.keys() ?? [])];
  }

  #read(userId: string, conversationId: string, readerDeviceId: string): void {
    // Read now: a read another device kept for it has nothing left to do, and applying it later would mark read, and
    // withdraw from the phone, whatever arrived in between.
    for (const [deviceId, kept] of [...this.#kept]) {
      if (kept.userId !== userId || !kept.conversations.delete(conversationId)) continue;
      if (kept.conversations.size === 0) this.#kept.delete(deviceId);
    }
    this.#deps.apply(userId, conversationId, readerDeviceId);
  }
}

/**
 * The gate as the server wires it: reads go to the host and the push service, and the host's own activity (computer
 * control stopping or starting, src/host-activity.ts) is a presence change for both. Kept reads go first, so a read
 * cancels the phone push before routing could release it (src/server.ts does the same for a device's own changes).
 */
export function createReadGate(parts: {
  readonly hostActivity: { onChange(listener: () => void): unknown };
  readonly presence: () => Pick<PushClientPresence, "devicesForUser">;
  readonly host: () => Pick<ConversationHost, "markRead">;
  readonly push: () => Pick<PushService, "onConversationRead" | "onPresenceChanged">;
}): ReadGate {
  const gate = new ReadGate({
    devicesForUser: (userId) => parts.presence().devicesForUser(userId),
    apply: (userId, conversationId, readerDeviceId) => {
      parts.host().markRead(conversationId);
      parts.push().onConversationRead(userId, conversationId, readerDeviceId);
    },
  });
  parts.hostActivity.onChange(() => {
    gate.presenceChanged();
    parts.push().onPresenceChanged();
  });
  return gate;
}
