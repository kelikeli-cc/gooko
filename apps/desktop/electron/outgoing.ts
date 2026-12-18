// What the window sends to the server (`gooko:send`), and the books the main process keeps on it as it passes: which
// conversations are open (for presence, the Dock badge and resubscribing), which history page and draft save are awaited.
import type { ClientMessage } from "../../../src/protocol.ts";
import type { InitialSubscribeTracker } from "./history-mirror.ts";
import type { IpcInvokeHandlers, Trusted } from "./ipc-main.ts";

export interface OutgoingDeps {
  trusted: Trusted;
  getConnection: () => { send(message: ClientMessage): boolean } | undefined;
  initialSubscribe: Pick<InitialSubscribeTracker, "noteSubscribe" | "noteUnsubscribe" | "consumeIfRedundant" | "unsubscribed">;
  /** Open conversations, the last one opened last. */
  subscribedConversations: Set<string>;
  conversationEpochs: ReadonlyMap<string, number>;
  pendingHistoryEpochs: Map<string, number>;
  /** Request key to conversation, for the draft saves whose answers are still to come (the newest 200). */
  pendingDraftSaves: Map<string, string>;
  onSubscriptionsChanged: () => void;
}

/** The `gooko:send` handler: false when the app is not connected, so the message was not sent. */
export function createOutgoingHandler(deps: OutgoingDeps): IpcInvokeHandlers["gooko:send"] {
  return (event, raw) => {
    if (!deps.trusted(event)) return false;
    // What the window sends is forwarded as it is; only the fields this process keeps books on are read.
    const outgoing = raw as ClientMessage;
    const message = (typeof raw === "object" && raw !== null ? raw : {}) as {
      t?: unknown;
      conversation?: unknown;
      prefetch?: unknown;
      since?: unknown;
      method?: unknown;
      key?: unknown;
      params?: { conversation?: unknown } | null;
    };
    const conv = typeof message.conversation === "string" ? message.conversation : undefined;
    // Loaded ahead of opening (client.ts `prefetch`): not open, for the Dock badge and reconnect; let go at its snapshot.
    if (message.t === "subscribe" && message.prefetch === true)
      return Boolean(deps.getConnection()?.send({ ...message, prefetch: undefined } as ClientMessage));
    if (message.t === "subscribe" && conv) {
      deps.initialSubscribe.noteSubscribe(conv);
      if (deps.initialSubscribe.consumeIfRedundant(conv, Boolean(message.since))) {
        deps.subscribedConversations.delete(conv);
        deps.subscribedConversations.add(conv);
        deps.onSubscriptionsChanged();
        return true;
      }
    } else if (message.t === "unsubscribe" && conv) {
      deps.initialSubscribe.noteUnsubscribe(conv);
    }
    const sent = Boolean(deps.getConnection()?.send(outgoing));
    if (!sent) return false;
    if (message.t === "subscribe" && conv) {
      deps.subscribedConversations.delete(conv);
      deps.subscribedConversations.add(conv);
      deps.onSubscriptionsChanged();
    } else if (message.t === "unsubscribe" && conv) {
      deps.initialSubscribe.unsubscribed(conv);
      deps.subscribedConversations.delete(conv);
      deps.onSubscriptionsChanged();
    } else if (message.t === "history" && conv) {
      const epoch = deps.conversationEpochs.get(conv);
      if (typeof epoch === "number") deps.pendingHistoryEpochs.set(conv, epoch);
    } else if (
      message.t === "request" &&
      message.method === "save_draft" &&
      typeof message.key === "string" &&
      typeof message.params?.conversation === "string"
    ) {
      if (deps.pendingDraftSaves.size >= 200) {
        const oldest = deps.pendingDraftSaves.keys().next().value;
        if (oldest !== undefined) deps.pendingDraftSaves.delete(oldest);
      }
      deps.pendingDraftSaves.set(message.key, message.params.conversation);
    }
    return true;
  };
}
