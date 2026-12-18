// Model resolution, thinking-level clamping, and Usage accumulation for in-process subagent runs.
// Imports only from `@earendil-works/pi-coding-agent` (never `@earendil-works/pi-ai`, which server-bundle drops).

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readModelError } from "../../src/shared/model-error.ts";
import { supportedThinkingLevels, THINKING_LEVELS, type ThinkingLevel } from "../../src/shared/thinking.ts";

export const SUBAGENT_THINKING_LEVELS = THINKING_LEVELS;
export type SubagentThinkingLevel = ThinkingLevel;
export type ActiveThinkingLevel = Exclude<SubagentThinkingLevel, "off">;

export type RegistryLike = Pick<ExtensionContext["modelRegistry"], "find" | "getAvailable" | "hasConfiguredAuth" | "streamSimple">;
export type SubagentModel = NonNullable<ExtensionContext["model"]>;
export type StreamReply = Awaited<ReturnType<ReturnType<RegistryLike["streamSimple"]>["result"]>>;
export type SubagentUsage = StreamReply["usage"];

/** Clamps a requested thinking level to the closest supported level on `model` (stepping down, never up). */
export function clampThinkingLevel(
  model: { readonly reasoning?: boolean; readonly thinkingLevelMap?: Readonly<Record<string, string | null>> },
  requested: SubagentThinkingLevel = "low",
): SubagentThinkingLevel {
  const supported = supportedThinkingLevels(model);
  if (supported.includes(requested)) return requested;
  const idx = SUBAGENT_THINKING_LEVELS.indexOf(requested);
  for (let i = idx - 1; i >= 0; i -= 1) {
    const candidate = SUBAGENT_THINKING_LEVELS[i]!;
    if (supported.includes(candidate)) return candidate;
  }
  return supported[0] ?? "off";
}

/** Value for `streamSimple(..., { reasoning })`: omit (`undefined`) when thinking is `"off"`. */
export function reasoningOptionFor(level: SubagentThinkingLevel): ActiveThinkingLevel | undefined {
  return level === "off" ? undefined : level;
}

export function formatModelRef(model: Pick<SubagentModel, "provider" | "id">): string {
  return `${model.provider}/${model.id}`;
}

/** The models with a sign-in or key on this host, for an error that sends the model to pick again. */
function availableList(registry: Pick<RegistryLike, "getAvailable">): string {
  const refs = registry.getAvailable().map(formatModelRef).sort();
  if (refs.length === 0) return "(no authenticated models available)";
  return refs.length <= 25 ? refs.join(", ") : `${refs.slice(0, 25).join(", ")} (+${refs.length - 25} more)`;
}

export function resolveSubagentModel(
  registry: Pick<RegistryLike, "find" | "getAvailable" | "hasConfiguredAuth">,
  currentModel: SubagentModel | undefined,
  requested?: string,
): { readonly ok: true; readonly model: SubagentModel } | { readonly ok: false; readonly error: string } {
  const available = registry.getAvailable();
  const formatAvailable = () => availableList(registry);

  const trimmed = requested?.trim();
  if (!trimmed) {
    if (!currentModel) {
      return { ok: false, error: `No active model on this conversation. Available models: ${formatAvailable()}` };
    }
    return { ok: true, model: currentModel };
  }

  const slash = trimmed.indexOf("/");
  if (slash > 0 && slash < trimmed.length - 1) {
    const provider = trimmed.slice(0, slash);
    const modelId = trimmed.slice(slash + 1);
    const found = registry.find(provider, modelId);
    if (!found) {
      return { ok: false, error: `Model "${trimmed}" not found. Available models: ${formatAvailable()}` };
    }
    if (!registry.hasConfiguredAuth(found)) {
      return { ok: false, error: `Model "${trimmed}" is not authenticated on this host. Available models: ${formatAvailable()}` };
    }
    return { ok: true, model: found };
  }

  // Unqualified model id: match exact id (case-insensitive) among authenticated models.
  const lower = trimmed.toLowerCase();
  const matches = available.filter((m) => m.id.toLowerCase() === lower);
  if (matches.length === 1) {
    return { ok: true, model: matches[0]! };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      error: `Model "${trimmed}" is ambiguous across providers (${matches.map(formatModelRef).join(", ")}). Pass full provider/id.`,
    };
  }
  return { ok: false, error: `Model "${trimmed}" not found among authenticated models. Available models: ${formatAvailable()}` };
}

/**
 * What the conversation's model is told when the subagent's model refused its request: which model, why, and what to
 * do next. A sign-in that stopped working (listed as available all the same) is the person's to fix; another
 * provider's model is never picked without asking them (other costs, and the work goes to another company).
 */
export function explainModelFailure(modelRef: string, error: string, registry: Pick<RegistryLike, "getAvailable">): string {
  const { kind, message } = readModelError(error);
  const said = `The subagent's model ${modelRef} could not be used: ${message}`;
  const ask = "Do not switch to another provider's model without asking your person.";
  switch (kind) {
    case "auth":
      return `${said}\nIts sign-in or key no longer works: your person has to sign in again (Settings → Models & providers). ${ask}`;
    case "rate_limit":
      return `${said}\nIt is rate-limited: try again in a while. ${ask}`;
    case "quota":
      return `${said}\nIts account is out of quota or credit: your person has to top it up. ${ask}`;
    case "overloaded":
    case "server":
    case "timeout":
    case "network":
      return `${said}\nThis may pass: try once more shortly. ${ask}`;
    case "rejected":
      return `${said}\nThe provider refused the request (the model may not be offered to this account). Models with a sign-in or key here: ${availableList(registry)}`;
    default:
      return said;
  }
}

export function emptyUsage(): SubagentUsage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

export function addUsage(acc: SubagentUsage, next: SubagentUsage | undefined): SubagentUsage {
  if (!next) return acc;
  const input = next.input ?? 0;
  const output = next.output ?? 0;
  const cacheRead = next.cacheRead ?? 0;
  const cacheWrite = next.cacheWrite ?? 0;
  const nextTotal = next.totalTokens || input + output + cacheRead + cacheWrite;
  return {
    input: acc.input + input,
    output: acc.output + output,
    cacheRead: acc.cacheRead + cacheRead,
    cacheWrite: acc.cacheWrite + cacheWrite,
    totalTokens: acc.totalTokens + nextTotal,
    cost: {
      input: acc.cost.input + (next.cost?.input ?? 0),
      output: acc.cost.output + (next.cost?.output ?? 0),
      cacheRead: acc.cost.cacheRead + (next.cost?.cacheRead ?? 0),
      cacheWrite: acc.cost.cacheWrite + (next.cost?.cacheWrite ?? 0),
      total: acc.cost.total + (next.cost?.total ?? 0),
    },
  };
}
