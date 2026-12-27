// How a request reaches its answer. Each area of src/shared/methods.ts has one function that returns an answer per
// method; the compiler holds it to the contract (src/shared/rpc-contracts.ts): every method answered, with the result
// the apps are told to expect, from the params it says there are.
import type { ClientContext } from "../protocol.ts";
import type { MethodArea, MethodsIn, RequestMethod } from "../shared/methods.ts";
import type { ParamName, RpcResult } from "../shared/rpc-contracts.ts";
import { makeParamHelpers } from "./helpers.ts";
import type { GookoRequestContext } from "./requests.ts";

/** One request as it arrived: its fields, its idempotency key, and who sent it from which device. */
export interface RequestCall {
  readonly params: Readonly<Record<string, unknown>>;
  readonly key: string;
  readonly client: ClientContext;
}

/** What a client sent, by the names the contract has: the types there say nothing about what arrives. */
export type RawParams<M extends RequestMethod> = { readonly [N in ParamName<M>]?: unknown };

/** The params as they came, and the readers that check each one (`makeParamHelpers`). */
export type Fields<M extends RequestMethod> = ReturnType<typeof makeParamHelpers<ParamName<M>>> & { readonly params: RawParams<M> };

/** The settings lack what the connection adds (src/access.ts, src/server.ts). */
type Answered<M extends RequestMethod> = M extends "get_settings" | "save_settings" ? Omit<RpcResult<M>, "userContext" | "listenAddress"> : RpcResult<M>;

export type Answers<A extends MethodArea> = {
  readonly [M in MethodsIn<A>]: (fields: Fields<M>) => Answered<M> | Promise<Answered<M>>;
};

export type AreaAnswers<A extends MethodArea> = (ctx: GookoRequestContext, call: RequestCall) => Answers<A>;

/** Runs one request of an area. */
export function answer<A extends MethodArea, M extends MethodsIn<A>>(
  area: AreaAnswers<A>,
  ctx: GookoRequestContext,
  method: M,
  call: RequestCall,
): Answered<M> | Promise<Answered<M>> {
  const fields = { ...makeParamHelpers<ParamName<M>>(call.params), params: call.params };
  return area(ctx, call)[method](fields as Fields<M>);
}
