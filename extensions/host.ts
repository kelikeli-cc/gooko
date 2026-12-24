// How Gooko's own extensions reach its server. The process of a conversation's agent (src/agent/worker.ts) connects this
// to its channel; the commands an agent runs cannot reach it.

export interface HostChannel {
  ask(method: string, payload: unknown, signal: AbortSignal | undefined): Promise<unknown>;
  /** A line for the server's log: something of its own that failed and that nobody asked for. */
  log(line: string): void;
}

let channel: HostChannel | undefined;

export function connectHost(to: HostChannel): void {
  channel = to;
}

/**
 * Asks the Gooko server. `undefined` when there is none (an extension loaded on its own). `signal`: the call's own, for
 * one that may wait long (Stop would otherwise wait for the server's answer).
 */
export type HostCall = <T>(method: string, payload: unknown, signal?: AbortSignal) => Promise<T | undefined>;

export const host: HostCall = async <T>(method: string, payload: unknown, signal?: AbortSignal) =>
  (await channel?.ask(method, payload ?? null, signal)) as T | undefined;

export const logToHost = (line: string): void => channel?.log(line);

/** An answer of the server as a tool's result (`json` in gooko-bridge.ts). */
export type JsonWrap = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };
