// One conversation of an agent (src/agent/session.ts) in this process: a real store and real extensions, and a model
// whose answers the test wrote. For what depends on the very moment something happens inside it; what a person sees of
// a conversation is test/e2e's and test/parity's.
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { type AssistantMessage, createAssistantMessageEventStream, type Message, type Model } from "@earendil-works/pi-ai";
import { createAgentSessionServices, type ExtensionAPI, type SettingsManager as Settings, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { AgentEvent, Disposition } from "../../src/agent/channel.ts";
import { durableTools } from "../../src/agent/durable-tools.ts";
import { type PromptOptionsIn, Session } from "../../src/agent/session.ts";
import { scratch } from "../temp.ts";

export interface Reply {
  readonly text?: string;
  readonly calls?: readonly { readonly id: string; readonly name: string; readonly arguments: Record<string, string> }[];
  readonly stop?: AssistantMessage["stopReason"];
  /** The provider fails with this. */
  readonly error?: string;
  /** Tokens the request is said to have had. */
  readonly tokens?: number;
  /** It never ends by itself. */
  readonly hangs?: true;
  /** It ends when this does. */
  readonly until?: Promise<unknown>;
}

const usage = (input: number): AssistantMessage["usage"] => ({
  input,
  output: 5,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: input + 5,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

/** A store as it is now, open or not. */
export function copyStore(from: string, to: string): void {
  for (const part of ["", "-wal"]) if (existsSync(from + part)) cpSync(from + part, to + part);
}

export async function agentLab(options: {
  readonly replies: readonly Reply[];
  readonly extension?: (pi: ExtensionAPI) => void;
  readonly settings?: Parameters<typeof SettingsManager.inMemory>[0];
  /** What the model costs, and how long its provider keeps a prompt cached, in seconds. */
  readonly model?: Pick<Model<string>, "cost" | "promptCache">;
  /** The conversation of an agent that is killed now: this one has what it had stored up to here. */
  readonly after?: { readonly file: string };
}) {
  const root = scratch("agent");
  const cwd = join(root, "work");
  mkdirSync(cwd);
  const replies = [...options.replies];
  const requests: Message[][] = [];
  /** The longest answer each of them asked for. */
  const limits: (number | undefined)[] = [];
  const events: AgentEvent[] = [];
  const broken: unknown[] = [];

  const settingsManager: Settings = SettingsManager.inMemory({ retry: { enabled: false }, ...options.settings });
  const services = await createAgentSessionServices({
    cwd,
    agentDir: join(root, "pi"),
    settingsManager,
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["mcp"],
      extensionFactories: [
        durableTools,
        (pi) => {
          pi.registerProvider("acme", {
            baseUrl: "http://127.0.0.1:9",
            apiKey: "unused",
            api: "acme-api",
            models: [
              {
                type: "chat",
                id: "m",
                name: "M",
                reasoning: false,
                input: ["text", "image"],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 100_000,
                maxTokens: 8_000,
                ...options.model,
              },
            ],
            streamSimple(model, context, request) {
              requests.push(structuredClone(context.messages) as Message[]);
              limits.push(request?.maxTokens);
              const reply = replies.shift() ?? { text: "ok" };
              const stream = createAssistantMessageEventStream();
              const message: AssistantMessage = {
                role: "assistant",
                content: [
                  ...(reply.text ? [{ type: "text" as const, text: reply.text }] : []),
                  ...(reply.calls ?? []).map((call) => ({ type: "toolCall" as const, ...call })),
                ],
                api: model.api,
                provider: model.provider,
                model: model.id,
                usage: usage(reply.tokens ?? 10),
                stopReason: reply.error ? "error" : (reply.stop ?? (reply.calls ? "toolUse" : "stop")),
                ...(reply.error ? { errorMessage: reply.error } : {}),
                timestamp: Date.now(),
              };
              const stopped = () => {
                const error = { ...message, content: [], stopReason: "aborted" as const, errorMessage: "Request was aborted" };
                stream.push({ type: "error", reason: "aborted", error });
              };
              if (request?.signal?.aborted) stopped();
              else if (reply.hangs) request?.signal?.addEventListener("abort", stopped, { once: true });
              else if (reply.error) stream.push({ type: "error", reason: "error", error: message });
              else
                void Promise.resolve(reply.until).then(() =>
                  stream.push({ type: "done", reason: message.stopReason as "stop" | "length" | "toolUse", message }),
                );
              return stream;
            },
          });
          options.extension?.(pi);
        },
      ],
    },
  });
  const problems = services.resourceLoader.getExtensions().errors;
  if (problems.length > 0) throw new Error(problems.map(({ error }) => error).join("\n"));

  const file = join(root, "conversation.sqlite");
  if (options.after) copyStore(options.after.file, file);
  const session = await Session.open({
    file,
    cwd,
    id: crypto.randomUUID(),
    services,
    tools: {},
    goesOn: options.after !== undefined,
    emit: (event) => events.push(event),
    onProblem: (error) => console.error(error),
    skillsByHand: (loaded) => loaded,
    onBroken: (error) => broken.push(error),
  });
  const isNew = options.after === undefined;
  await session.choice.start(services.modelRuntime.getModel("acme", "m")!, "off", { model: isNew, thinkingLevel: isNew });
  await session.start(({ error }) => console.error("extension:", error));

  return {
    file,
    cwd,
    session,
    services,
    events,
    requests,
    limits,
    broken,
    /** Sends as the server does; `became`: what the server is told of it. */
    send(text: string, how: Omit<PromptOptionsIn, "source" | "taken"> = { queue: { id: text, mode: "followUp" } }) {
      const became = Promise.withResolvers<Disposition>();
      const over = session.prompt(text, { ...how, source: "rpc", taken: became.resolve });
      over.catch(became.reject);
      return { became: became.promise, over };
    },
    /** The messages in the conversation, each as `role: text`. */
    said(): string[] {
      return session.transcript.getEntries().flatMap((entry) => {
        if (entry.type !== "message" || entry.message.role === "system" || !("content" in entry.message)) return [];
        const { role, content } = entry.message;
        const text = typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join("");
        return [`${role}: ${text || (entry.message.role === "assistant" ? (entry.message.errorMessage ?? "") : "")}`];
      });
    },
  };
}

/** Until `what` holds. */
export async function until(what: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!what()) {
    if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
    await new Promise((next) => setTimeout(next, 1));
  }
}
