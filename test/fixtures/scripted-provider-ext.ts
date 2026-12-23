// Scripted Pi provider extension for zero-quota E2E tests (runs inside real `pi --mode rpc`).
// Registers `gooko-scripted/default` via `pi.registerProvider` with a custom `streamSimple` handler so the full
// Pi RPC lifecycle, extensions, session JSONL persistence, and Gooko projection run unmodified without network calls.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type StopReason = "stop" | "length" | "toolUse" | "error" | "aborted";

interface ScriptedUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
}

interface ScriptedText {
  type: "text";
  text: string;
}

interface ScriptedToolCall {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

interface ScriptedAssistantMessage {
  role: "assistant";
  content: (ScriptedText | ScriptedToolCall)[];
  api: string;
  provider: string;
  model: string;
  usage: ScriptedUsage;
  stopReason: StopReason;
  errorMessage?: string;
  timestamp: number;
  durationMs?: number;
}

type ScriptedEvent =
  | { type: "start"; partial: ScriptedAssistantMessage }
  | { type: "text_start"; contentIndex: number; partial: ScriptedAssistantMessage }
  | { type: "text_delta"; contentIndex: number; delta: string; partial: ScriptedAssistantMessage }
  | { type: "text_end"; contentIndex: number; content: string; partial: ScriptedAssistantMessage }
  | { type: "toolcall_start"; contentIndex: number; partial: ScriptedAssistantMessage }
  | { type: "toolcall_delta"; contentIndex: number; delta: string; partial: ScriptedAssistantMessage }
  | { type: "toolcall_end"; contentIndex: number; toolCall: ScriptedToolCall; partial: ScriptedAssistantMessage }
  | { type: "done"; reason: "stop" | "length" | "toolUse"; message: ScriptedAssistantMessage }
  | { type: "error"; reason: "aborted" | "error"; error: ScriptedAssistantMessage };

class ScriptedEventStream implements AsyncIterable<ScriptedEvent> {
  #queue: ScriptedEvent[] = [];
  #waiters: ((result: IteratorResult<ScriptedEvent>) => void)[] = [];
  #done = false;
  #resolveResult!: (message: ScriptedAssistantMessage) => void;
  readonly #finalResult: Promise<ScriptedAssistantMessage>;

  constructor() {
    this.#finalResult = new Promise((resolve) => {
      this.#resolveResult = resolve;
    });
  }

  push(event: ScriptedEvent): void {
    if (this.#done) return;
    if (event.type === "done") {
      this.#done = true;
      this.#resolveResult(event.message);
    } else if (event.type === "error") {
      this.#done = true;
      this.#resolveResult(event.error);
    }
    const waiter = this.#waiters.shift();
    if (waiter) waiter({ value: event, done: false });
    else this.#queue.push(event);
  }

  end(result?: ScriptedAssistantMessage): void {
    this.#done = true;
    if (result) this.#resolveResult(result);
    while (this.#waiters.length > 0) {
      this.#waiters.shift()!({ value: undefined as never, done: true });
    }
  }

  async *[Symbol.asyncIterator](): AsyncIterator<ScriptedEvent> {
    for (;;) {
      if (this.#queue.length > 0) {
        yield this.#queue.shift()!;
      } else if (this.#done) {
        return;
      } else {
        const next = await new Promise<IteratorResult<ScriptedEvent>>((resolve) => this.#waiters.push(resolve));
        if (next.done) return;
        yield next.value;
      }
    }
  }

  result(): Promise<ScriptedAssistantMessage> {
    return this.#finalResult;
  }
}

const ZERO_USAGE: ScriptedUsage = {
  input: 10,
  output: 5,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 15,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((part) => (part && typeof part === "object" && "text" in part && typeof part.text === "string" ? [part.text] : [])).join("\n");
}

/** The tool results since the last assistant message, joined (what a reply to a subagent task quotes back). */
function trailingToolResults(context: { messages?: readonly { role?: string; content?: unknown }[] }): string {
  const out: string[] = [];
  const messages = context.messages ?? [];
  for (let i = messages.length - 1; i >= 0 && messages[i]?.role === "toolResult"; i -= 1) out.unshift(textOf(messages[i]?.content));
  return out.join(" | ");
}

/** Each `[TOOLJSON:<name>:<json object>]` in order: the object may nest (it ends at its own closing brace). */
function toolJsonMarkers(prompt: string): [string, string][] {
  const out: [string, string][] = [];
  for (const m of prompt.matchAll(/\[TOOLJSON:([a-zA-Z0-9_-]+):\{/g)) {
    const start = m.index! + m[0].length - 1;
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
        out.push([m[1]!, prompt.slice(start, i + 1)]);
        break;
      }
    }
  }
  return out;
}

/**
 * The tool calls a prompt scripts for its first turn:
 * - `[TOOLJSON:<name>:<json object>]`, any number of them: one assistant message with all those calls (run together),
 *   after the text of a `[SAY:<text>]` when the prompt has one;
 * - `[TOOL:<name>:<arg>]`: one call (`bash` gets `command`, others `input`);
 * - a subagent's own task (it sees no markers of its parent): `READ_FILE:<path>` reads it, `TRY_BASH:<cmd>` asks for bash,
 *   `TRY_WRITE:<path>` asks to write that file.
 */
function scriptedCalls(prompt: string, startedAt: number): ScriptedToolCall[] {
  const json = toolJsonMarkers(prompt);
  if (json.length > 0) {
    return json.map(([name, args], i) => ({ type: "toolCall", id: `call-${startedAt}-${i}`, name, arguments: JSON.parse(args) as Record<string, unknown> }));
  }
  const single = /\[TOOL:([a-zA-Z0-9_-]+):([^\]]+)\]/.exec(prompt);
  if (single) {
    const args = single[1] === "bash" ? { command: single[2]! } : { input: single[2]! };
    return [{ type: "toolCall", id: `call-${startedAt}`, name: single[1]!, arguments: args }];
  }
  const read = /READ_FILE:(\S+)/.exec(prompt);
  if (read) return [{ type: "toolCall", id: `call-${startedAt}`, name: "read", arguments: { path: read[1]! } }];
  const bash = /TRY_BASH:(.+)/.exec(prompt);
  if (bash) return [{ type: "toolCall", id: `call-${startedAt}`, name: "bash", arguments: { command: bash[1]! } }];
  const write = /TRY_WRITE:(\S+)/.exec(prompt);
  if (write) return [{ type: "toolCall", id: `call-${startedAt}`, name: "write", arguments: { path: write[1]!, content: "written\n" } }];
  return [];
}

function lastUserPrompt(context: { messages?: readonly { role?: string; content?: unknown }[] }): { text: string; afterToolResult: boolean } {
  const messages = context.messages ?? [];
  const last = messages.at(-1);
  const afterToolResult = last?.role === "toolResult";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role !== "user") continue;
    if (typeof msg.content === "string") return { text: msg.content, afterToolResult };
    if (Array.isArray(msg.content)) {
      const text = msg.content
        .flatMap((part) => (part && typeof part === "object" && "text" in part && typeof part.text === "string" ? [part.text] : []))
        .join("\n");
      return { text, afterToolResult };
    }
  }
  return { text: "", afterToolResult };
}

function makeMessage(
  model: { api: string; provider: string; id: string },
  content: (ScriptedText | ScriptedToolCall)[],
  stopReason: StopReason,
  startedAt: number,
  errorMessage?: string,
): ScriptedAssistantMessage {
  return {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: ZERO_USAGE,
    stopReason,
    ...(errorMessage ? { errorMessage } : {}),
    timestamp: startedAt,
    durationMs: Math.max(0, Date.now() - startedAt),
  };
}

/**
 * A session's settle check (extensions/settle-check.ts) asks without tools, with the person's request in its message:
 * `[SETTLE:ok|concern|blocker]` there scripts its verdict. A session's own requests always declare tools (in their
 * system messages' `toolsAdded`, as Pi hands a provider its transcript).
 */
function settleVerdict(prompt: string, messages: readonly { role?: string; toolsAdded?: readonly unknown[] }[] | undefined): string | undefined {
  if ((messages ?? []).some((m) => m.role === "system" && (m.toolsAdded?.length ?? 0) > 0)) return undefined;
  const verdict = /\[SETTLE:(ok|concern|blocker)\]/.exec(prompt)?.[1];
  if (!verdict) return undefined;
  return verdict === "ok" ? "VERDICT: ok" : `VERDICT: ${verdict}\n- The reply says done, but no test ran after the last write.`;
}

function scriptedReplyFor(prompt: string): { readonly chunks: readonly string[]; readonly delayMs: number } {
  if (/\[HOLD_STREAM\]/i.test(prompt)) {
    return {
      chunks: ["one ", "two ", "three ", "four ", "five ", "six ", "seven ", "eight ", "nine ", "ten ", "eleven ", "twelve "],
      delayMs: 250,
    };
  }
  if (/\[SLOW_STREAM\]/i.test(prompt)) {
    return {
      chunks: ["mountain-1 ", "mountain-2 ", "mountain-3 ", "mountain-4 ", "mountain-5 ", "mountain-6 "],
      delayMs: 300,
    };
  }
  if (/ALPHA/.test(prompt)) return { chunks: ["AL", "PHA"], delayMs: 5 };
  if (/OMEGA/.test(prompt)) return { chunks: ["OM", "EGA"], delayMs: 5 };
  if (/你好/.test(prompt)) return { chunks: ["你", "好"], delayMs: 5 };
  if (/再见/.test(prompt)) return { chunks: ["再", "见"], delayMs: 5 };
  return { chunks: ["echo: ", prompt.slice(0, 80)], delayMs: 5 };
}

export default function scriptedProviderExtension(pi: ExtensionAPI): void {
  pi.registerProvider("gooko-scripted", {
    baseUrl: "http://127.0.0.1:1",
    api: "gooko-scripted" as never,
    apiKey: "scripted-test-key",
    models: [
      {
        id: "default",
        name: "Gooko Scripted Test Model",
        reasoning: false,
        input: ["text", "image"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 4096,
      },
    ],
    streamSimple: ((
      model: { api: string; provider: string; id: string },
      context: { messages?: readonly { role?: string; content?: unknown; toolsAdded?: readonly unknown[] }[] },
      options?: { signal?: AbortSignal },
    ) => {
      const stream = new ScriptedEventStream();
      const startedAt = Date.now();
      const { text: prompt, afterToolResult } = lastUserPrompt(context);

      void (async () => {
        const initial = makeMessage(model, [], "stop", startedAt);
        stream.push({ type: "start", partial: initial });

        const verdict = settleVerdict(prompt, context.messages);
        if (verdict) {
          const message = makeMessage(model, [{ type: "text", text: verdict }], "stop", startedAt);
          stream.push({ type: "text_start", contentIndex: 0, partial: makeMessage(model, [{ type: "text", text: "" }], "stop", startedAt) });
          stream.push({ type: "text_end", contentIndex: 0, content: verdict, partial: message });
          stream.push({ type: "done", reason: "stop", message });
          stream.end();
          return;
        }

        // Scripted tool calls run real tools once; after their results the reply says `tool-done`, or quotes them back
        // (`seen: …`) for a prompt that scripted a subagent's task.
        const calls = afterToolResult ? [] : scriptedCalls(prompt, startedAt);
        // `[DELAY:<ms>]`: think that long before writing (the prompt is stored meanwhile, as in a real turn).
        const delay = afterToolResult ? 0 : Number(/\[DELAY:(\d+)\]/.exec(prompt)?.[1] ?? 0);
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        if (calls.length > 0) {
          // `[SAY:<text>]`: the message writes this before its calls (a closing message ending on wrap_up).
          const said = /\[SAY:([^\]]+)\]/.exec(prompt)?.[1];
          const lead: ScriptedText[] = said ? [{ type: "text", text: said }] : [];
          if (said) {
            const partial = makeMessage(model, lead, "toolUse", startedAt);
            stream.push({ type: "text_start", contentIndex: 0, partial: makeMessage(model, [{ type: "text", text: "" }], "toolUse", startedAt) });
            stream.push({ type: "text_delta", contentIndex: 0, delta: said, partial });
            stream.push({ type: "text_end", contentIndex: 0, content: said, partial });
          }
          const withCalls = makeMessage(model, [...lead, ...calls], "toolUse", startedAt);
          calls.forEach((call, index) => {
            const partial = makeMessage(model, [...lead, ...calls.slice(0, index + 1)], "toolUse", startedAt);
            const contentIndex = lead.length + index;
            stream.push({ type: "toolcall_start", contentIndex, partial });
            stream.push({ type: "toolcall_delta", contentIndex, delta: JSON.stringify(call.arguments), partial });
            stream.push({ type: "toolcall_end", contentIndex, toolCall: call, partial });
          });
          stream.push({ type: "done", reason: "toolUse", message: withCalls });
          stream.end();
          return;
        }

        const afterTool = /READ_FILE:|TRY_BASH:|TRY_WRITE:/.test(prompt) ? `seen: ${trailingToolResults(context).slice(0, 600)}` : "tool-done";
        const { chunks, delayMs } = afterToolResult ? { chunks: [afterTool], delayMs: 5 } : scriptedReplyFor(prompt);
        let accumulated = "";
        stream.push({ type: "text_start", contentIndex: 0, partial: makeMessage(model, [{ type: "text", text: "" }], "stop", startedAt) });

        for (const chunk of chunks) {
          if (options?.signal?.aborted) {
            const aborted = makeMessage(model, [{ type: "text", text: accumulated }], "aborted", startedAt, "Request was aborted");
            stream.push({ type: "error", reason: "aborted", error: aborted });
            stream.end();
            return;
          }
          accumulated += chunk;
          stream.push({
            type: "text_delta",
            contentIndex: 0,
            delta: chunk,
            partial: makeMessage(model, [{ type: "text", text: accumulated }], "stop", startedAt),
          });
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, delayMs);
            const onAbort = () => {
              clearTimeout(timer);
              resolve();
            };
            options?.signal?.addEventListener("abort", onAbort, { once: true });
          });
          if (options?.signal?.aborted) {
            const aborted = makeMessage(model, [{ type: "text", text: accumulated }], "aborted", startedAt, "Request was aborted");
            stream.push({ type: "error", reason: "aborted", error: aborted });
            stream.end();
            return;
          }
        }

        const finished = makeMessage(model, [{ type: "text", text: accumulated }], "stop", startedAt);
        stream.push({ type: "text_end", contentIndex: 0, content: accumulated, partial: finished });
        stream.push({ type: "done", reason: "stop", message: finished });
        stream.end();
      })();

      return stream;
    }) as never,
  });
}
