import { skipToken, useQuery } from "@tanstack/react-query";
import type { MachineInfo } from "../../../../../src/protocol.ts";
import type { ConnectionStatus, GookoClient } from "../../client.ts";
import { settingsKeys } from "./queries.ts";

/** The other computers this person's assistants may use; undefined from a server before them, which has nothing to let in. */
export function useMachines(client: GookoClient, status: ConnectionStatus): readonly MachineInfo[] | undefined {
  return useQuery({
    queryKey: settingsKeys.machines,
    queryFn: status === "connected" ? () => client.request<{ machines: MachineInfo[] }>("list_machines").then(({ machines }) => machines) : skipToken,
  }).data;
}
