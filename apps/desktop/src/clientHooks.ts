// React's way into the GookoClient store: a component subscribes to the one slice it shows.
import { useCallback, useSyncExternalStore } from "react";
import type { GookoClient } from "./client.ts";
import type { ConversationView } from "./clientTypes.ts";

type Listener = () => void;

/** Subscribes a React component to one selected slice of GookoClient without re-rendering unrelated subtrees. */
export function useClient<T>(client: GookoClient, select: () => T): T {
  const subscribe = useCallback((listener: Listener) => client.onChange(listener), [client]);
  return useSyncExternalStore(subscribe, select);
}

/** Subscribes to a single conversation view so streaming deltas never wake up the global sidebar/shell store. */
export function useConversationView(client: GookoClient, id: string): ConversationView {
  const subscribe = useCallback((listener: Listener) => client.onViewChange(id, listener), [client, id]);
  return useSyncExternalStore(subscribe, () => client.view(id));
}
