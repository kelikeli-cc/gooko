// A stand-in for Anthropic's Messages API (`POST /v1/messages`, streamed), for a real `pi --mode rpc` whose `anthropic`
// provider is pointed at it (`models.json`, test/e2e/prompt-lab.ts). It keeps every request as it arrived, answers from
// the markers in the newest user text (the same ones as test/fixtures/scripted-provider-ext.ts), and meters the prompt
// cache the way the API does: a prefix is written at each `cache_control` marker and read back when a later request
// has the same blocks up to a marker (or up to 20 blocks before one).
//
// What is known here about the shape of a request is the Messages API's, and the few things Pi does with it: the
// readers below (`systemText`, `toolNames`, `conversationText`, `addedTools`) are the one place to change when either
// changes. The cache meter hashes blocks as they come and knows nothing of what they hold.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

type Json = Record<string, unknown>;

/** One block of a request in the order the cache hashes them: tools, then system, then messages. */
export interface WireBlock {
  /** `tools[3]`, `system[0]`, `messages[4].content[1]`. */
  readonly at: string;
  readonly part: "tools" | "system" | "messages";
  /** The block without its cache marker (a marker moving does not change what is cached). */
  readonly json: string;
  readonly chars: number;
  /** `5m` or `1h` when the block carries a marker. */
  readonly ttl?: string;
  /** Hash of this block and every block before it. */
  readonly prefix: string;
}

export interface CacheMeter {
  /** Characters read from the cache, written to it, and sent after the last marker (about 4 a token). */
  readonly read: number;
  readonly write: number;
  readonly fresh: number;
}

/** The header a lab makes Pi send with the conversation's id (`models.json`, test/e2e/prompt-lab.ts). */
export const CONVERSATION_HEADER = "x-lab-conversation";

export interface WireRequest {
  readonly n: number;
  /** The conversation whose Pi process sent it, when the lab had it say so. */
  readonly conversation?: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Json;
  readonly blocks: readonly WireBlock[];
  readonly cache: CacheMeter;
}

const LOOKBACK = 20;

const stripMarker = (value: unknown): unknown => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const { cache_control: _marker, ...rest } = value as Json;
  return rest;
};

const ttlOf = (value: unknown): string | undefined => {
  const marker = value && typeof value === "object" ? (value as { cache_control?: { ttl?: string } }).cache_control : undefined;
  return marker ? (marker.ttl ?? "5m") : undefined;
};

/** A request's blocks in cache order, each with the hash of the prefix that ends at it. */
export function wireBlocks(body: Json): WireBlock[] {
  const out: WireBlock[] = [];
  const hash = createHash("sha256");
  // What the cache is keyed on besides the blocks.
  hash.update(JSON.stringify([body.model, body.tool_choice ?? null, body.thinking ?? null]));
  const add = (at: string, part: WireBlock["part"], value: unknown, marked: unknown = value) => {
    const json = JSON.stringify(value);
    hash.update(`\n${at.replace(/\d+/g, "")}:${json}`);
    const ttl = ttlOf(marked);
    out.push({ at, part, json, chars: json.length, ...(ttl ? { ttl } : {}), prefix: hash.copy().digest("hex").slice(0, 16) });
  };
  for (const [i, tool] of (Array.isArray(body.tools) ? body.tools : []).entries()) add(`tools[${i}]`, "tools", stripMarker(tool), tool);
  const system = typeof body.system === "string" ? [{ type: "text", text: body.system }] : Array.isArray(body.system) ? body.system : [];
  for (const [i, block] of system.entries()) add(`system[${i}]`, "system", stripMarker(block), block);
  for (const [i, message] of (Array.isArray(body.messages) ? (body.messages as Json[]) : []).entries()) {
    const content = typeof message.content === "string" ? [{ type: "text", text: message.content }] : Array.isArray(message.content) ? message.content : [];
    const { content: _content, ...head } = message;
    if (content.length === 0) add(`messages[${i}]`, "messages", head);
    for (const [j, block] of content.entries()) {
      add(`messages[${i}].content[${j}]`, "messages", { ...(j === 0 ? head : { role: message.role }), block: stripMarker(block) }, block);
    }
  }
  return out;
}

/** The text of the newest user message and whether tool results came after the last assistant message. */
function newestUser(body: Json): { text: string; afterToolResult: boolean; toolResults: string } {
  const messages = Array.isArray(body.messages) ? (body.messages as Json[]) : [];
  const textOf = (content: unknown): string =>
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.flatMap((part: Json) => (part?.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n")
        : "";
  // Pi ends the list with a system message of its own (the effort marker): the newest message is the one before it.
  const last = messages.findLast((message) => message.role !== "system");
  const results = last?.role === "user" && Array.isArray(last.content) ? (last.content as Json[]).filter((part) => part?.type === "tool_result") : [];
  const toolResults = results.map((r) => textOf(r.content)).join(" | ");
  // The turn's own words: every user text after the last assistant message that ended a turn (one without tool calls).
  const said: string[] = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    const parts = Array.isArray(message.content) ? (message.content as Json[]) : [];
    if (message.role === "assistant" && !parts.some((part) => part?.type === "tool_use")) break;
    if (message.role === "user") said.unshift(textOf(message.content));
  }
  return { text: said.filter(Boolean).join("\n"), afterToolResult: results.length > 0, toolResults };
}

export interface ScriptedCall {
  readonly name: string;
  readonly input: Json;
}

/** `[TOOLJSON:<name>:<json object>]` markers in order (the object may nest). */
function scriptedCalls(said: string): ScriptedCall[] {
  // Not in what Gooko quotes back (a person's words under a brief it hands on).
  const prompt = said
    .split("\n")
    .filter((line) => !line.startsWith(">"))
    .join("\n");
  const out: ScriptedCall[] = [];
  for (const m of prompt.matchAll(/\[TOOLJSON:([a-zA-Z0-9_-]+):\{/g)) {
    const start = m.index + m[0].length - 1;
    let depth = 0;
    let inString = false;
    for (let i = start; i < prompt.length; i += 1) {
      const c = prompt[i];
      if (inString) {
        if (c === "\\") i += 1;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === "{" || c === "[") depth += 1;
      else if ((c === "}" || c === "]") && --depth === 0) {
        out.push({ name: m[1]!, input: JSON.parse(prompt.slice(start, i + 1)) as Json });
        break;
      }
    }
  }
  return out;
}

/** An answer written out by the test, where the markers cannot say it: an error, thinking, a stream in pieces or cut off. */
export interface WireReply {
  /** Answers with this HTTP status and error instead of a message. */
  readonly status?: number;
  readonly error?: { readonly type: string; readonly message: string };
  readonly headers?: Readonly<Record<string, string>>;
  readonly thinking?: string;
  /** The text, in one piece or in several with `gapMs` between them. */
  readonly text?: string | readonly string[];
  readonly gapMs?: number;
  readonly calls?: readonly ScriptedCall[];
  readonly stop?: string;
  /** Waited for after the first piece of text: the answer stays unfinished until then. */
  readonly hold?: Promise<void>;
  /** The connection ends after the text, before the message does. */
  readonly cut?: boolean;
}

export class MockAnthropic {
  readonly requests: WireRequest[] = [];
  #server: Server | undefined;
  #url = "";
  /** Prefix hashes the cache holds, per model. */
  readonly #cached = new Map<string, Set<string>>();
  #calls = 0;
  /** Answers a request with this text when it returns one, instead of the scripted reply (a summary request's checkpoint). */
  reply: ((request: WireRequest) => string | WireReply | undefined) | undefined;
  /** Added to the context size the next answer reports, once: what makes Pi take a conversation for a long one. */
  inflateNext = 0;
  readonly #waiters = new Set<() => void>();

  get url(): string {
    return this.#url;
  }

  async start(): Promise<this> {
    this.#server = createServer((req, res) => void this.#handle(req, res));
    await new Promise<void>((resolve) => this.#server!.listen(0, "127.0.0.1", resolve));
    this.#url = `http://127.0.0.1:${(this.#server.address() as { port: number }).port}`;
    return this;
  }

  async close(): Promise<void> {
    this.#server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.#server ? this.#server.close(() => resolve()) : resolve()));
  }

  /** Forgets what the cache holds, as after its lifetime ran out. */
  expireCache(): void {
    this.#cached.clear();
  }

  /** Resolves once `ready()` holds, checked on every request. */
  until(ready: () => boolean, what: string, ms = 30_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiters.delete(check);
        reject(new Error(`timed out waiting for ${what}`));
      }, ms);
      const check = () => {
        if (!ready()) return;
        clearTimeout(timer);
        this.#waiters.delete(check);
        resolve();
      };
      this.#waiters.add(check);
      check();
    });
  }

  #meter(body: Json, blocks: readonly WireBlock[]): CacheMeter {
    const model = String(body.model);
    const cached = this.#cached.get(model) ?? new Set<string>();
    this.#cached.set(model, cached);
    const marked = blocks.flatMap((block, i) => (block.ttl ? [i] : []));
    let readTo = -1;
    for (const at of [...marked].reverse()) {
      for (let i = at; i >= Math.max(0, at - LOOKBACK) && readTo < 0; i -= 1) if (cached.has(blocks[i]!.prefix)) readTo = i;
      if (readTo >= 0) break;
    }
    const lastMarked = marked.at(-1) ?? -1;
    const chars = (from: number, to: number) => blocks.slice(from, to + 1).reduce((sum, block) => sum + block.chars, 0);
    for (const at of marked) cached.add(blocks[at]!.prefix);
    return {
      read: readTo >= 0 ? chars(0, readTo) : 0,
      write: lastMarked > readTo ? chars(readTo + 1, lastMarked) : 0,
      fresh: chars(Math.max(lastMarked, readTo) + 1, blocks.length - 1),
    };
  }

  async #planned(request: WireRequest, plan: WireReply, res: ServerResponse): Promise<void> {
    if (plan.status !== undefined && plan.status !== 200) {
      res.writeHead(plan.status, { "content-type": "application/json", ...plan.headers });
      res.end(JSON.stringify({ type: "error", error: plan.error ?? { type: "api_error", message: `mock: status ${plan.status}` } }));
      return;
    }
    const send = (event: string, data: Json) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
    const tokens = (chars: number) => Math.ceil(chars / 4);
    const { cache, body, n } = request;
    const usage = {
      input_tokens: tokens(cache.fresh),
      output_tokens: 1,
      cache_creation_input_tokens: tokens(cache.write),
      cache_read_input_tokens: tokens(cache.read) + this.inflateNext,
    };
    this.inflateNext = 0;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", ...plan.headers });
    const message = { id: `msg_mock_${n}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage };
    send("message_start", { message });
    let index = 0;
    if (plan.thinking !== undefined) {
      send("content_block_start", { index, content_block: { type: "thinking", thinking: "", signature: "" } });
      send("content_block_delta", { index, delta: { type: "thinking_delta", thinking: plan.thinking } });
      send("content_block_delta", { index, delta: { type: "signature_delta", signature: `sig-${n}` } });
      send("content_block_stop", { index });
      index += 1;
    }
    const pieces = plan.text === undefined ? [] : typeof plan.text === "string" ? [plan.text] : plan.text;
    if (pieces.length > 0) {
      send("content_block_start", { index, content_block: { type: "text", text: "" } });
      for (const [i, text] of pieces.entries()) {
        if (i > 0 && plan.gapMs) await new Promise((resolve) => setTimeout(resolve, plan.gapMs));
        send("content_block_delta", { index, delta: { type: "text_delta", text } });
        if (i === 0 && plan.hold !== undefined) await plan.hold;
      }
      if (plan.cut) {
        res.destroy();
        return;
      }
      send("content_block_stop", { index });
      index += 1;
    } else if (plan.hold !== undefined) await plan.hold;
    for (const call of plan.calls ?? []) {
      this.#calls += 1;
      send("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_mock_${this.#calls}`, name: call.name, input: {} } });
      send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) } });
      send("content_block_stop", { index });
      index += 1;
    }
    const stop = plan.stop ?? (plan.calls?.length ? "tool_use" : "end_turn");
    send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 8 } });
    send("message_stop", {});
    res.end();
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const path = req.url ?? "";
    if (req.method !== "POST" || !path.startsWith("/v1/messages") || path.includes("count_tokens")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: `mock: ${req.method} ${path}` } }));
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Json;
    const blocks = wireBlocks(body);
    const cache = this.#meter(body, blocks);
    const headers = Object.fromEntries(
      Object.entries(req.headers).flatMap(([name, value]) => (/^(anthropic-|x-lab-|user-agent$|x-app$)/.test(name) ? [[name, String(value)]] : [])),
    );
    const conversation = headers[CONVERSATION_HEADER];
    const request: WireRequest = { n: this.requests.length + 1, ...(conversation ? { conversation } : {}), path, headers, body, blocks, cache };
    this.requests.push(request);
    for (const check of [...this.#waiters]) check();

    const { text, afterToolResult, toolResults } = newestUser(body);
    const planned = this.reply?.(request);
    if (typeof planned === "object") return this.#planned(request, planned, res);
    const fixed = planned;
    const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
    const calls = afterToolResult || fixed !== undefined || !hasTools ? [] : scriptedCalls(text);
    const inflate = this.inflateNext;
    this.inflateNext = 0;
    const delay = afterToolResult ? 0 : Number(/\[DELAY:(\d+)\]/.exec(text)?.[1] ?? 0);
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    const send = (event: string, data: Json) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
    const tokens = (chars: number) => Math.ceil(chars / 4);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    send("message_start", {
      message: {
        id: `msg_mock_${this.requests.length}`,
        type: "message",
        role: "assistant",
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: tokens(cache.fresh),
          output_tokens: 1,
          cache_creation_input_tokens: tokens(cache.write),
          cache_read_input_tokens: tokens(cache.read) + inflate,
        },
      },
    });
    let index = 0;
    const say = (words: string) => {
      send("content_block_start", { index, content_block: { type: "text", text: "" } });
      send("content_block_delta", { index, delta: { type: "text_delta", text: words } });
      send("content_block_stop", { index });
      index += 1;
    };
    if (calls.length > 0) {
      const said = /\[SAY:([^\]]+)\]/.exec(text)?.[1];
      if (said) say(said);
      for (const call of calls) {
        this.#calls += 1;
        send("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_mock_${this.#calls}`, name: call.name, input: {} } });
        send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) } });
        send("content_block_stop", { index });
        index += 1;
      }
    } else {
      say(fixed ?? (afterToolResult ? `tool-done: ${toolResults.slice(0, 200)}` : `echo: ${text.split("\n", 1)[0]!.slice(0, 80)}`));
    }
    send("message_delta", { delta: { stop_reason: calls.length > 0 ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 8 } });
    send("message_stop", {});
    res.end();
  }
}

/** Where `next` first differs from `previous` (`tools[3]`, `messages[4].content[0]`), unless it only adds to it. */
export function firstChange(previous: WireRequest, next: WireRequest): string | undefined {
  const at = previous.blocks.findIndex((block, i) => next.blocks[i]?.prefix !== block.prefix);
  return at < 0 ? undefined : (next.blocks[at]?.at ?? `(ends before ${previous.blocks[at]!.at})`);
}

type Block = { readonly type?: string; readonly text?: string; readonly tool?: { readonly name?: string; readonly definition?: { readonly name?: string } } };

const blocksOf = (content: unknown): Block[] =>
  typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? (content as Block[]) : [];

/** The system prompt as one text, however many blocks it came in. */
export function systemText(request: WireRequest): string {
  return blocksOf(request.body.system)
    .map((block) => block.text ?? "")
    .join("\n");
}

/** The names of the tools the request declares (not the ones added along the way: `addedTools`). */
export function toolNames(request: WireRequest): string[] {
  return (Array.isArray(request.body.tools) ? (request.body.tools as { name: string }[]) : []).map((tool) => tool.name);
}

/** Everything after the system prompt, whoever said it: texts as they are, tool calls, results and other blocks as JSON. */
export function conversationText(request: WireRequest): string {
  return (Array.isArray(request.body.messages) ? (request.body.messages as { content?: unknown }[]) : [])
    .flatMap((message) => blocksOf(message.content))
    .map((block) => (block.type === "text" ? (block.text ?? "") : JSON.stringify(block)))
    .join("\n");
}

/** The tools that joined the conversation where it stood (`tool_addition` blocks) instead of the declared tools. */
export function addedTools(request: WireRequest): string[] {
  return (Array.isArray(request.body.messages) ? (request.body.messages as { content?: unknown }[]) : [])
    .flatMap((message) => blocksOf(message.content))
    .flatMap((block) => (block.type === "tool_addition" ? [block.tool?.definition?.name ?? block.tool?.name ?? ""] : []));
}
