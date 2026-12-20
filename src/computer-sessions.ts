// One cua-driver session per conversation (docs: cua.ai/docs/cua-driver/concepts/how-cua-driver-works#processes-and-sessions):
// its own cursor, colored and named after whose conversation it is, its own element cache and browser bindings. Every
// call to a tool that takes `session` carries the conversation's label; the agent never picks one.

/** The part of the MCP client this needs. */
export interface SessionClient<R extends { readonly isError?: boolean } = { readonly isError?: boolean }> {
  listTools(): Promise<readonly { readonly name: string; readonly inputSchema?: unknown }[]>;
  callTool(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<R>;
}

/** Tools Gooko runs for the conversation itself: not offered to agents. */
export const SESSION_TOOLS = new Set(["start_session", "end_session", "get_session", "list_sessions"]);

/**
 * Every tool cua-driver lists takes `session` but this one (0.73 to 0.78). A tool not in the list at all (a driver
 * that serves its packed surface, or one whose list Gooko could not read) still gets it: dropping it would run the
 * call in the driver's implicit session, where a person's browser and another conversation's cursor are not.
 */
const SESSIONLESS = new Set(["list_sessions"]);

/** The cursor badge shows up to 28 characters. */
const MAX_LABEL = 28;

export class CuaSessions {
  readonly #label: (conversationId: string) => string;
  /** Conversation → its started session label, on the current client. */
  readonly #labels = new Map<string, string>();
  #client: SessionClient | undefined;

  constructor(label: (conversationId: string) => string) {
    this.#label = label;
  }

  /** `args` with the conversation's session, started on first use (or again after the driver ended it). */
  async args(client: SessionClient, conversationId: string, tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const listed = (await client.listTools()).find((t) => t.name === tool)?.inputSchema as { properties?: Record<string, unknown> } | undefined;
    const { session: _ignored, ...rest } = args;
    const takesSession = listed?.properties ? "session" in listed.properties : !SESSIONLESS.has(tool);
    if (!takesSession) return rest;
    return { ...rest, session: await this.#start(client, conversationId) };
  }

  /** Calls `tool` in the conversation's session; a session the driver ended (idle) is started again once. */
  async call<R extends { readonly isError?: boolean }>(
    client: SessionClient<R>,
    conversationId: string,
    tool: string,
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<R> {
    const first = await client.callTool(tool, await this.args(client, conversationId, tool, args), timeoutMs);
    // A computer tool says so with `isError`, a browser tool with a refusal.
    const ended = JSON.stringify(first).includes("session_ended");
    if (!ended || (!first.isError && !JSON.stringify(first).includes('"refused"'))) return first;
    const label = this.#labels.get(conversationId);
    if (label) await client.callTool("start_session", { session: label }).catch(() => undefined);
    return await client.callTool(tool, await this.args(client, conversationId, tool, args), timeoutMs);
  }

  /** Ends the conversation's session: its cursor goes away (and a browser it started closes). */
  async end(conversationId: string): Promise<void> {
    const label = this.#labels.get(conversationId);
    this.#labels.delete(conversationId);
    if (label) await this.#client?.callTool("end_session", { session: label }).catch(() => undefined);
  }

  async #start(client: SessionClient, conversationId: string): Promise<string> {
    if (client !== this.#client) {
      // A new driver connection: sessions of the old one are gone with it.
      this.#client = client;
      this.#labels.clear();
    }
    const known = this.#labels.get(conversationId);
    if (known) return known;
    const base =
      this.#label(conversationId)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_LABEL - 3) || "Gooko";
    const taken = new Set(this.#labels.values());
    let label = base;
    for (let n = 2; taken.has(label); n += 1) label = `${base} ${n}`;
    // Taken before the await: two conversations starting at once never share a label.
    this.#labels.set(conversationId, label);
    await client.callTool("start_session", { session: label }).catch(() => undefined);
    return label;
  }
}
