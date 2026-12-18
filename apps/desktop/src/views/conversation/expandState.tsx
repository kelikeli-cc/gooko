// React hooks and context bridging `expandStore.ts` to conversation rows via `useSyncExternalStore`.
import { createContext, type ReactNode, useCallback, useContext, useState, useSyncExternalStore } from "react";
import { type ExpandStore, getConversationExpandStore } from "./expandStore.ts";

export { clearExpandStore } from "./expandStore.ts";

const ExpandContext = createContext<ExpandStore | null>(null);

export function ConversationExpandProvider({ conversationId, children }: { conversationId: string; children: ReactNode }) {
  const store = getConversationExpandStore(conversationId);
  return <ExpandContext value={store}>{children}</ExpandContext>;
}

export function useConversationExpandStore(): ExpandStore | null {
  return useContext(ExpandContext);
}

const NOOP_SUBSCRIBE = () => () => {};

/** Boolean toggle persisted under `stateKey` in the nearest `ConversationExpandProvider`, falling back to local state. */
export function usePersistedOpen(stateKey: string | undefined, defaultOpen = false): [boolean, (next: boolean | ((prev: boolean) => boolean)) => void] {
  const store = useContext(ExpandContext);
  const [fallback, setFallback] = useState<{ key: string | undefined; value: boolean }>(() => ({ key: stateKey, value: defaultOpen }));
  const localValue = fallback.key === stateKey ? fallback.value : defaultOpen;

  const subscribe = useCallback((listener: () => void) => (store && stateKey ? store.subscribe(listener) : NOOP_SUBSCRIBE()), [store, stateKey]);
  const getSnapshot = useCallback(() => (store && stateKey ? store.get(stateKey) : undefined), [store, stateKey]);
  const persisted = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const open = store && stateKey ? (persisted ?? defaultOpen) : localValue;

  const setOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      if (store && stateKey) {
        const current = store.get(stateKey) ?? defaultOpen;
        const resolved = typeof next === "function" ? next(current) : next;
        store.set(stateKey, resolved);
        return;
      }
      setFallback((prev) => {
        const current = prev.key === stateKey ? prev.value : defaultOpen;
        const resolved = typeof next === "function" ? next(current) : next;
        return { key: stateKey, value: resolved };
      });
    },
    [store, stateKey, defaultOpen],
  );

  return [open, setOpen];
}
