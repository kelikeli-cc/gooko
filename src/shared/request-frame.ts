// A request as the desktop app sends it, held to its contract: the window's client and the main process both build
// theirs here (scripts/biome/request-frame.grit).
import type { ClientMessage } from "../protocol.ts";
import type { RequestMethod } from "./methods.ts";
import type { Exactly, RpcParams } from "./rpc-contracts.ts";

type RequestFrame = Extract<ClientMessage, { readonly t: "request" }>;

export const requestFrame = <M extends RequestMethod, P extends RpcParams<M>>(
  key: string,
  method: M,
  params: Exactly<M, P>,
  language?: string,
): RequestFrame => ({
  t: "request",
  key,
  method,
  params: { ...params },
  ...(language ? { language } : {}),
});
