// Pure conversation-scoped expand/disclosure store (bounded LRU + subscriber notifications).
// Kept DOM-free in `.ts` so Node unit tests exercise eviction, recency, and unpair cleanup directly.

const MAX_CONVERSATIONS = 32;

export interface ExpandStore {
  get(key: string): boolean | undefined;
  set(key: string, value: boolean): void;
  delete(key: string): void;
  subscribe(listener: () => void): () => void;
}

class ConversationExpandMap implements ExpandStore {
  readonly #values = new Map<string, boolean>();
  readonly #listeners = new Set<() => void>();

  get(key: string): boolean | undefined {
    return this.#values.get(key);
  }

  set(key: string, value: boolean): void {
    if (this.#values.get(key) === value) return;
    this.#values.set(key, value);
    for (const listener of this.#listeners) listener();
  }

  delete(key: string): void {
    if (!this.#values.delete(key)) return;
    for (const listener of this.#listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
}

const storeByConversation = new Map<string, ExpandStore>();

export function getConversationExpandStore(conversationId: string): ExpandStore {
  let store = storeByConversation.get(conversationId);
  if (store) {
    // Refresh LRU recency.
    storeByConversation.delete(conversationId);
    storeByConversation.set(conversationId, store);
    return store;
  }
  store = new ConversationExpandMap();
  storeByConversation.set(conversationId, store);
  if (storeByConversation.size > MAX_CONVERSATIONS) {
    const oldest = storeByConversation.keys().next().value;
    if (oldest !== undefined) storeByConversation.delete(oldest);
  }
  return store;
}

/** Clears all persisted expand states (called on unpair and in unit tests). */
export function clearExpandStore(): void {
  storeByConversation.clear();
}
