// A session's session_info, kept per session and workspace by TanStack Query (a session opened again shows its last
// answer while it asks again), asked again when its setup or run settles, its PR or its task changes or the window
// comes back, and every 1.2 s while its setup is preparing (not while the window is hidden).
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ConversationInfo, GookoClient } from "../../client.ts";
import type { SessionInfoData } from "../session/sessionInfo.ts";

export interface UseSessionInfoResult {
  sessionInfo?: SessionInfoData;
  /** Changes with each answer: what depends on the session's state is read again. */
  sessionRefreshTick: number;
  /** The first answer, or one asked for by hand, is on its way. */
  sessionLoading: boolean;
  /** No answer at all, or the one asked for by hand failed. */
  sessionFailed: boolean;
  loadSessionInfo: (quiet?: boolean) => Promise<void>;
  refreshSession: () => void;
}

export function useSessionInfo(
  client: GookoClient,
  id: string,
  session: boolean,
  setup: ConversationInfo["setup"] | undefined,
  infoRunning: boolean | undefined,
  workspace?: string,
  prKey?: string,
  finishKey?: string,
): UseSessionInfoResult {
  const query = useQuery({
    queryKey: ["session-info", id, workspace ?? ""],
    queryFn: () => client.request<SessionInfoData>("session_info", { conversation: id, ...(workspace ? { workspace } : {}) }),
    enabled: session,
    // Small, but one per session opened: a session unseen for half an hour starts over.
    gcTime: 30 * 60_000,
    refetchInterval: session && setup === "preparing" ? 1200 : false,
  });
  const { refetch } = query;
  const target = `${id}\0${workspace ?? ""}`;
  // A refresh by hand: on its way (no `failedAt`), or failed while the answer was the one from `failedAt`.
  const [manual, setManual] = useState<{ readonly target: string; readonly failedAt?: number }>();

  const loadSessionInfo = useCallback(
    async (quiet = false) => {
      if (!session) return;
      // A quiet ask joins one on its way; one by hand starts over.
      if (quiet) {
        await refetch({ cancelRefetch: false });
        return;
      }
      setManual({ target });
      const result = await refetch();
      setManual((current) => (current?.target !== target ? current : result.isError ? { target, failedAt: result.dataUpdatedAt } : undefined));
    },
    [session, refetch, target],
  );

  const refreshSession = useCallback(() => {
    void loadSessionInfo(false);
  }, [loadSessionInfo]);

  // Asked again when setup changes, a run finishes (true -> false) or what the server works the next step out from does:
  // its pull request, or whether its task is finished (not while it runs: no step shows then, and its end asks). A new
  // target asks by itself.
  const prevRef = useRef<{ target?: string; setup?: ConversationInfo["setup"]; running?: boolean; prKey?: string; finishKey?: string }>({});
  useEffect(() => {
    // Not a session (yet): its first facts are a start, which Query asks for by itself.
    if (!session) {
      prevRef.current = {};
      return;
    }
    const prev = prevRef.current;
    prevRef.current = { target, setup, running: infoRunning, prKey, finishKey };
    if (prev.target !== target) return;
    const factsChanged = prev.prKey !== prKey || (!infoRunning && prev.finishKey !== finishKey);
    if (prev.setup !== setup || (prev.running === true && !infoRunning) || factsChanged) void loadSessionInfo(factsChanged && prev.setup === setup);
  }, [session, target, setup, infoRunning, prKey, finishKey, loadSessionInfo]);

  // The window coming back (git or GitHub changed outside): Query's own focus refetch follows visibility only.
  useEffect(() => {
    if (!session || setup !== "ready") return;
    const onFocus = () => void loadSessionInfo(true);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [session, setup, loadSessionInfo]);

  const mine = manual?.target === target ? manual : undefined;
  return {
    sessionInfo: session ? query.data : undefined,
    sessionRefreshTick: session ? query.dataUpdatedAt : 0,
    sessionLoading: session && (query.isLoading || (mine !== undefined && mine.failedAt === undefined)),
    sessionFailed: session && query.isError && (query.data === undefined || (mine?.failedAt !== undefined && mine.failedAt === query.dataUpdatedAt)),
    loadSessionInfo,
    refreshSession,
  };
}
