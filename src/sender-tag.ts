// Resolves an assistant conversation id (`main_<user>` or `assistant_<user>_<slug>`) to its display identity.

import { parseAssistantConversationId, readAssistant } from "./assistant.ts";
import type { GookoHome } from "./home.ts";
import { isMainId } from "./people.ts";
import type { QueuedSender } from "./protocol.ts";
import type { Store } from "./store.ts";

/** Resolves a conversation id (`main_<user>` or `assistant_<user>_<slug>`) to structured assistant sender metadata. */
export function resolveAssistantSender(home: GookoHome, store: Store, conversationId: string): QueuedSender {
  // Anyone's own Gooko (`main_<user>`) is "main" to the apps, opening that conversation.
  if (isMainId(conversationId)) {
    return { kind: "assistant", id: "main", conversationId, name: store.conversation(conversationId)?.title || "Gooko" };
  }
  const parsed = parseAssistantConversationId(conversationId);
  if (parsed) {
    const { slug } = parsed;
    const cfg = readAssistant(home, parsed.userId, slug);
    const row = store.conversation(conversationId);
    return {
      kind: "assistant",
      id: slug,
      conversationId,
      name: cfg?.name ?? row?.title ?? slug,
    };
  }
  const row = store.conversation(conversationId);
  return {
    kind: "assistant",
    id: conversationId,
    conversationId,
    name: row?.title || conversationId,
  };
}
