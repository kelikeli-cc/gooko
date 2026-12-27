// An assistant's profile and memory for its panel (`assistants.profile.get`, `assistants.memory.list`): asked for when the panel
// opens and again after each of its turns, in which it may have changed either itself.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { toast } from "@/components/ui/Toaster";
import type { AssistantProfile, AvatarSpec } from "../../../../../src/protocol.ts";
import type { GookoClient } from "../../client.ts";
import { errorText } from "../settings/queries.ts";

const keys = {
  all: (id: string) => ["assistant", id] as const,
  profile: (id: string) => ["assistant", id, "profile"] as const,
  memory: (id: string) => ["assistant", id, "memory"] as const,
  file: (id: string, path: string) => ["assistant", id, "memory", path] as const,
};

/** What `assistants.profile.save` takes: null goes back to the default look. */
export type ProfileChange = Partial<Pick<AssistantProfile, "name" | "description" | "soul">> & {
  /** The personality the new one was written from: refused when it is another one by now. */
  readonly soulBefore?: string;
  readonly avatar?: AvatarSpec | null;
  readonly color?: string | null;
};

export function useAssistantProfile(client: GookoClient, conversation: string, running: boolean) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: keys.profile(conversation),
    queryFn: () => client.request("assistants.profile.get", { conversationId: conversation }),
    refetchOnMount: "always",
  });
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) void queryClient.invalidateQueries({ queryKey: keys.all(conversation) });
    wasRunning.current = running;
  }, [running, conversation, queryClient]);

  /** False when it was refused (said in a toast). */
  const save = useCallback(
    async (change: ProfileChange): Promise<boolean> => {
      try {
        const saved = await client.request("assistants.profile.save", { conversationId: conversation, ...change });
        void queryClient.cancelQueries({ queryKey: keys.profile(conversation) });
        queryClient.setQueryData(keys.profile(conversation), saved);
        return true;
      } catch (reason) {
        toast.error(errorText(reason));
        return false;
      }
    },
    [client, conversation, queryClient],
  );
  return { profile: query.data, error: query.isError && !query.data ? errorText(query.error) : "", retry: query.refetch, save };
}

export const useAssistantMemory = (client: GookoClient, conversation: string) =>
  useQuery({
    queryKey: keys.memory(conversation),
    queryFn: () => client.request("assistants.memory.list", { conversationId: conversation }),
    refetchOnMount: "always",
  });

export const useMemoryFile = (client: GookoClient, conversation: string, file: string, enabled: boolean) =>
  useQuery({
    queryKey: keys.file(conversation, file),
    queryFn: () => client.request("assistants.memory.get", { conversationId: conversation, file }),
    enabled,
  });
