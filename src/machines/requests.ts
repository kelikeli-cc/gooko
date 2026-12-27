// Settings → the computers a person's agents may work on. A device is let in on that device alone (its app's switch,
// link.ts); here its person sees which are.
import type { Answers, RequestCall } from "../gooko/answers.ts";
import type { GookoRequestContext } from "../gooko/requests.ts";

export function machineAnswers({ machines }: GookoRequestContext, { client }: RequestCall): Answers<"machines"> {
  return { "machines.list": () => ({ machines: machines.list(client.userId) }) };
}
