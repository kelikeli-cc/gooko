// Settings → the computers a person's agents may work on. A device is let in on that device alone (its app's switch,
// link.ts); here its person sees which are.
import { unknownRequest } from "../gooko/helpers.ts";
import type { GookoRequestContext, RequestCall } from "../gooko/requests.ts";
import type { MachineInfo } from "../protocol.ts";
import type { MethodsIn } from "../shared/methods.ts";

export async function handleMachineRequest(
  { machines }: GookoRequestContext,
  method: MethodsIn<"machines">,
  { client }: RequestCall,
): Promise<{ readonly machines: MachineInfo[] }> {
  if (method !== "list_machines") return unknownRequest(method);
  return { machines: machines.list(client.userId) };
}
