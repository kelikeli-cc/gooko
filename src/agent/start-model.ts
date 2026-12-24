// The model and thinking level a conversation starts with.
import type { Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { type AgentSessionServices, resolveCliModel } from "@earendil-works/pi-coding-agent";
import type { AgentOptions } from "./channel.ts";
import type { Session } from "./session.ts";

const USUAL_THINKING_LEVEL: ModelThinkingLevel = "medium";
const DISCOVERY_MS = 5000;

type Named = { readonly provider: string; readonly modelId: string };

/** The model a conversation was last on: the one it was set to, or that of its last answer. */
function lastModel(session: Session): Named | undefined {
  const entry = session.transcript
    .getBranch()
    .findLast((entry) => entry.type === "model_change" || (entry.type === "message" && entry.message.role === "assistant"));
  if (entry?.type === "model_change") return entry;
  if (entry?.type !== "message" || entry.message.role !== "assistant") return undefined;
  return { provider: entry.message.provider, modelId: entry.message.model };
}

/** A model by its name, once the person is signed in; some providers only list theirs when asked. */
async function find({ modelRuntime }: AgentSessionServices, { provider, modelId }: Named): Promise<Model<string> | undefined> {
  if (!modelRuntime.hasConfiguredAuth(provider)) return undefined;
  const known = modelRuntime.getModel(provider, modelId);
  if (known) return known;
  await modelRuntime.refresh({ providers: [provider], signal: AbortSignal.timeout(DISCOVERY_MS) }).catch(() => undefined);
  return modelRuntime.getAvailableSnapshot().find((model) => model.provider === provider && model.id === modelId);
}

export async function chooseStartModel(session: Session, services: AgentSessionServices, options: Pick<AgentOptions, "model" | "thinking">): Promise<void> {
  const { settingsManager, modelRuntime } = services;
  const { messages, thinkingLevel: levelBefore } = session.transcript.buildSessionContext();
  const goesOn = messages.length > 0;
  let model: Model<string> | undefined;
  let level = options.thinking;
  if (options.model) {
    const [cliProvider = "", ...name] = options.model.split("/");
    const named = resolveCliModel({
      cliProvider,
      cliModel: name.join("/"),
      modelRuntime,
      ...(options.thinking ? { cliThinking: options.thinking } : {}),
    });
    if (named.error) throw new Error(named.error);
    if (named.warning) console.error(`Warning: ${named.warning}`);
    model = named.model;
    level ??= named.thinkingLevel;
  }
  const before = goesOn ? lastModel(session) : undefined;
  if (!model && before) {
    model = await find(services, before);
    if (!model) console.error(`Warning: Could not restore model ${before.provider}/${before.modelId}.`);
  }
  const [provider, modelId] = [settingsManager.getDefaultProvider(), settingsManager.getDefaultModel()];
  if (!model && provider && modelId) model = await find(services, { provider, modelId });
  model ??= modelRuntime.getAvailableSnapshot()[0];
  if (!model) throw new Error("No models available. Sign in to a model provider first.");
  const hasLevel = session.transcript.getBranch().some((entry) => entry.type === "thinking_level_change");
  if (goesOn && hasLevel) level ??= levelBefore as ModelThinkingLevel;
  if (!goesOn) level ??= settingsManager.getModelThinkingLevel(model.provider, model.id);
  level ??= settingsManager.getDefaultThinkingLevel() ?? USUAL_THINKING_LEVEL;
  await session.choose(model, level, { model: !goesOn, thinkingLevel: !goesOn || !hasLevel });
}
