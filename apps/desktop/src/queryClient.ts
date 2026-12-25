// The window's one TanStack Query client: answers the server gives on request (settings pages, mostly), kept so a page
// opened again starts from its last answer while it asks again. Live state the server pushes stays in GookoClient.
import { QueryClient } from "@tanstack/react-query";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Requests go over the app's own connection, not the browser's network; Electron's online/offline events say
      // nothing about it. A request made while disconnected fails at once (GookoClient rejects it).
      networkMode: "always",
      // Asked again whenever a page using it opens; shown from the last answer meanwhile.
      staleTime: 0,
      // Kept for the whole session (dropped on unpairing): they are small, and a page seen an hour ago should still
      // open at its full height.
      gcTime: Number.POSITIVE_INFINITY,
      // A failed request shows its error and a retry button at once; most failures are refusals, not flukes.
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
    mutations: {
      networkMode: "always",
      retry: false,
    },
  },
});

// A diff is larger, and one per session opened (SessionChangesTab.tsx): dropped when unseen for half an hour.
queryClient.setQueryDefaults(["session-diff"], { gcTime: 30 * 60_000 });
