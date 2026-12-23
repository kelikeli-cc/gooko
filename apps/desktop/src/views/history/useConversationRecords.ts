// The history panel's lists: pages the server answers `conversation_records` with, asked again when a turn ends or the
// connection comes back. Offline, only a search for words has an answer: the messages kept on this computer.
import { type InfiniteData, useInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ConversationRecord, ConversationRecordsResponse, RecordKind } from "../../../../../src/protocol.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { daySpan, type HistorySearch } from "./historySearch.ts";

export type RecordOf<K extends RecordKind> = Extract<ConversationRecord, { kind: K }>;
/** `asked`: the words this page answers. */
type Page = ConversationRecordsResponse & { readonly asked: string; readonly offline?: boolean };

const OFFLINE_LIMIT = 200;

async function searchKeptMessages(client: GookoClient, conversationId: string, search: HistorySearch): Promise<Page> {
  const found = await client.search({ query: search.query, scope: "conversation", conversationId, kinds: ["message"], limit: OFFLINE_LIMIT });
  const span = search.day ? daySpan(search.day) : undefined;
  return {
    asked: search.query,
    offline: true,
    records: found.messages
      .filter(({ timestampMs }) => !span || (timestampMs >= span.sinceMs && timestampMs < span.untilMs))
      .map(({ seq, entryId, timestampMs, role, snippet, highlights }) => ({ kind: "message", seq, entryId, timestampMs, role, snippet, highlights })),
  };
}

export interface ConversationRecords {
  readonly records: readonly ConversationRecord[];
  readonly indexing?: ConversationRecordsResponse["indexing"];
  /** The words `records` were found by, while the next search is on its way too. */
  readonly asked: string;
  /** Not connected: `records` is what this computer kept, or nothing. */
  readonly offline: boolean;
  /** Nothing to show yet: the first answer is on its way. */
  readonly pending: boolean;
  /** The list is still the last search's. */
  readonly stale: boolean;
  readonly error?: string;
  readonly more?: () => void;
}

export function useConversationRecords(client: GookoClient, conversationId: string, search: HistorySearch, running: boolean): ConversationRecords {
  const connected = useClient(client, () => client.status === "connected");
  const query = search.query.trim();
  const answerable = connected || (search.kind === "message" && query !== "");
  const result = useInfiniteQuery({
    queryKey: ["conversation-records", conversationId, search.kind, query, search.day, connected],
    queryFn: async ({ pageParam }): Promise<Page> => {
      if (!connected) return searchKeptMessages(client, conversationId, { ...search, query });
      const page = await client.request<ConversationRecordsResponse>("conversation_records", {
        conversation: conversationId,
        kind: search.kind,
        ...(query ? { query } : {}),
        ...(search.day ? daySpan(search.day) : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      });
      return { ...page, asked: query };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.cursor,
    enabled: answerable,
    // The last list stays while the next search is on its way; another kind's list never does.
    placeholderData: (previous: InfiniteData<Page, string | undefined> | undefined, asked) => (asked?.queryKey[2] === search.kind ? previous : undefined),
    refetchInterval: (asked) => (asked.state.data?.pages[0]?.indexing ? 2000 : false),
    gcTime: 5 * 60_000,
  });

  const { refetch, fetchNextPage, isFetching } = result;
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) void refetch();
    wasRunning.current = running;
  }, [running, refetch]);

  // A new function once a fetch is over: whoever shows the end of the list asks again.
  const more = useCallback(() => void (isFetching || fetchNextPage()), [isFetching, fetchNextPage]);
  const records = useMemo(() => (answerable ? (result.data?.pages.flatMap((page) => page.records) ?? []) : []), [answerable, result.data]);
  return {
    records,
    indexing: result.data?.pages[0]?.indexing,
    asked: result.data?.pages[0]?.asked ?? "",
    offline: !connected,
    pending: answerable && result.isPending,
    stale: result.isPlaceholderData,
    ...(result.isError ? { error: result.error.message } : {}),
    ...(answerable && result.hasNextPage && !result.isPlaceholderData ? { more } : {}),
  };
}
