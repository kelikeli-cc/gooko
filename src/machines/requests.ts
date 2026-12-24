// Settings → the computers a person's agents may work on. A device of theirs is let in on that device alone (its app's
// switch, link.ts); here they see which are, and the owner adds the ones reached with SSH.
import { makeParamHelpers, unknownRequest } from "../gooko/helpers.ts";
import type { GookoRequestContext, RequestCall } from "../gooko/requests.ts";
import type { MachineCheck, MachineInfo } from "../protocol.ts";
import type { MethodsIn } from "../shared/methods.ts";

export async function handleMachineRequest(
  { machines }: GookoRequestContext,
  method: MethodsIn<"machines">,
  { params, client }: RequestCall,
): Promise<{ readonly machines: MachineInfo[]; readonly added?: string } | MachineCheck> {
  const { need, str } = makeParamHelpers(params);
  const { userId } = client;
  switch (method) {
    case "list_machines":
      return { machines: machines.list(userId) };
    case "add_machine": {
      const added = machines.addSsh(userId, { name: str("name") ?? "", address: need("address") });
      return { machines: machines.list(userId), added };
    }
    case "remove_machine":
      await machines.removeSsh(userId, need("id"));
      return { machines: machines.list(userId) };
    case "check_machine":
      return await machines.checkSsh(userId, need("id"));
    case "trust_machine": {
      const id = need("id");
      const shown = Array.isArray(params.fingerprints) ? params.fingerprints.filter((one): one is string => typeof one === "string") : [];
      await machines.trustSsh(userId, id, shown);
      return await machines.checkSsh(userId, id);
    }
    default:
      return unknownRequest(method);
  }
}
