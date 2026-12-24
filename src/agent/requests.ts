// What a conversation's requests to its model carry besides the conversation.
import { type ClientIdentity, getCurrentSystemMessage, type Message, PI_ATTRIBUTION, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { type ModelRuntime, type SettingsManager, VERSION } from "@earendil-works/pi-coding-agent";

/** Providers know the coding agent by this; a new name would change what some of them allow or bill. */
const IDENTITY: ClientIdentity = {
  userAgent: "detailed",
  version: VERSION,
  client: "pi-coding-agent",
  attribution: PI_ATTRIBUTION,
};

const NO_TIMEOUT_MS = 2 ** 31 - 1;

/** Timeouts, retries and transport as the settings have them now. */
export function requestOptions(settings: SettingsManager, options: SimpleStreamOptions): SimpleStreamOptions {
  const retry = settings.getProviderRetrySettings();
  const thinkingBudgets = settings.getThinkingBudgets();
  const websocketConnectTimeoutMs = settings.getWebSocketConnectTimeoutMs();
  return {
    transport: settings.getTransport(),
    ...(thinkingBudgets ? { thinkingBudgets } : {}),
    ...(websocketConnectTimeoutMs === undefined ? {} : { websocketConnectTimeoutMs }),
    timeoutMs: retry.timeoutMs ?? (settings.getHttpIdleTimeoutMs() || NO_TIMEOUT_MS),
    ...(retry.maxRetries === undefined ? {} : { maxRetries: retry.maxRetries }),
    ...(retry.maxRetryDelayMs === undefined ? {} : { maxRetryDelayMs: retry.maxRetryDelayMs }),
    ...options,
    identity: IDENTITY,
  };
}

/** How long the provider asks to wait before the next try, from the headers of a failed response (lower-case names). */
export function readRetryAfter(headers: Readonly<Record<string, string>>, now = Date.now()): number | undefined {
  const ms = Number.parseFloat(headers["retry-after-ms"] ?? "");
  if (Number.isFinite(ms)) return Math.max(0, ms);
  const after = headers["retry-after"] ?? "";
  // Seconds, or a date.
  const wait = /^\s*[\d.]+\s*$/.test(after) ? Number(after) * 1000 : Date.parse(after) - now;
  return Number.isFinite(wait) ? Math.max(0, wait) : undefined;
}

const NO_IMAGES = { type: "text", text: "Image reading is disabled." } as const;

function withoutImages(message: Message): Message {
  if ((message.role !== "user" && message.role !== "toolResult") || typeof message.content === "string") return message;
  if (!message.content.some((part) => part.type === "image")) return message;
  const replaced = message.content.map((part) => (part.type === "image" ? NO_IMAGES : part));
  return { ...message, content: replaced.filter((part, index) => part !== NO_IMAGES || replaced[index - 1] !== NO_IMAGES) } as Message;
}

function withoutTools(message: Message, hidden: ReadonlySet<string>): Message {
  if (message.role !== "system" || (!message.toolsAdded && !message.toolsRemoved)) return message;
  const { toolsAdded = [], toolsRemoved = [], ...rest } = message;
  const added = toolsAdded.filter((tool) => !hidden.has(tool.name));
  const removed = toolsRemoved.filter((tool) => !hidden.has(tool.name));
  return { ...rest, ...(added.length > 0 ? { toolsAdded: added } : {}), ...(removed.length > 0 ? { toolsRemoved: removed } : {}) };
}

/** The conversation as it is sent: pictures only where the settings allow them, tools a script reaches left unsaid. */
export function sentMessages(messages: readonly Message[], settings: SettingsManager, hidden: ReadonlySet<string>): Message[] {
  const shown = hidden.size > 0 ? messages.map((message) => withoutTools(message, hidden)) : [...messages];
  return settings.getBlockImages() ? shown.map(withoutImages) : shown;
}

/** `messages` with a system prompt that an extension wrote whole for this run, in place of all they say of it. */
export function withSystemPrompt(messages: readonly Message[], content: string): Message[] {
  const { toolsAdded, timestamp = Date.now() } = getCurrentSystemMessage(messages) ?? {};
  return [{ role: "system", content, ...(toolsAdded ? { toolsAdded } : {}), timestamp }, ...messages.filter((message) => message.role !== "system")];
}

/** `runtime` with its own way of streaming an answer: Durable makes its requests through this. */
export function withStream(runtime: ModelRuntime, streamSimple: ModelRuntime["streamSimple"]): ModelRuntime {
  return new Proxy(runtime, {
    get(target, key) {
      if (key === "streamSimple") return streamSimple;
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
