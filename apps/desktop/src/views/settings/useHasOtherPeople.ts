// Whether this host has anyone besides the person using the app (settingsRules.hasOtherPeople), from the settings
// snapshot Settings asks for when it opens.
import { useQuery } from "@tanstack/react-query";
import { type GookoClient, useClient } from "../../client.ts";
import { snapshotQuery } from "./queries.ts";
import { hasOtherPeople } from "./settingsRules.ts";

export function useHasOtherPeople(client: GookoClient): boolean {
  const role = useClient(client, () => client.selfInfo?.user.role);
  const { data } = useQuery({ ...snapshotQuery(client), enabled: role === "owner" });
  return hasOtherPeople(role, data?.people);
}
