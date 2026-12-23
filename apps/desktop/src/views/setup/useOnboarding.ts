// The person's getting-started guide as the server keeps it (src/setup/onboarding.ts), asked again when something it
// counts may have changed here: connecting, a first project, a first session, the end of a turn in their main
// conversation (Gooko may have saved their profile). A server from before it answers with an error: no guide.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OnboardingState } from "../../../../../src/setup/types.ts";
import { isMainId } from "../../../../../src/shared/conversation-ids.ts";
import { type GookoClient, useClient } from "../../client.ts";

export const ONBOARDING_KEY = ["onboarding"] as const;

export function useOnboarding(client: GookoClient): OnboardingState | undefined {
  const connected = useClient(client, () => client.status === "connected");
  // What the guide counts, as far as this window sees it: each change asks the server again (it keeps what it saw).
  const seen = useClient(client, () => {
    const session = client.conversations.some((c) => c.kind === "session");
    const mainRunning = client.conversations.some((c) => isMainId(c.id) && c.running);
    return `${client.projects.length > 0}|${session}|${client.tasks.length > 0}|${mainRunning}`;
  });
  const { data } = useQuery({
    queryKey: [...ONBOARDING_KEY, seen],
    queryFn: () => client.request<OnboardingState>("onboarding_status"),
    enabled: connected,
    retry: false,
    // Stale at once: coming back to a key seen before (a turn that ended) asks again rather than showing the old answer.
    staleTime: 0,
    refetchOnWindowFocus: false,
    placeholderData: (previous) => previous,
  });
  return data;
}

/** Closes the guide on every device of the person's. */
export function useDismissOnboarding(client: GookoClient) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => client.request<OnboardingState>("dismiss_onboarding"),
    // A read already on its way would answer from before the close.
    onMutate: () => queryClient.cancelQueries({ queryKey: ONBOARDING_KEY }),
    onSuccess: (next) => queryClient.setQueriesData({ queryKey: ONBOARDING_KEY }, next),
    onError: (reason) => client.showError(reason instanceof Error ? reason.message : String(reason)),
  });
}
