// The model list for pickers (asked from the server once per window and language, again after settings change it) and
// the mapping between Pi's thinking levels and the picker's thinking switch + effort.
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { nearestThinkingLevel, supportedThinkingLevels, USUAL_THINKING_LEVEL } from "../../../src/shared/thinking.ts";
import type { GookoClient } from "./client.ts";
import { providerIcon, providerLabel } from "./components/ProviderMark.tsx";
import { language, type Translate } from "./i18n.ts";
import { queryClient } from "./queryClient.ts";

export type ModelEffort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** A model as the pickers show it. */
export type PickerModel = {
  /** provider/id */
  id: string;
  name: string;
  /** The provider, heading its models in the list. */
  group?: string;
  icon?: ReactNode;
  /** The effort levels it supports (empty: no thinking controls; unset: low, medium, high). */
  efforts?: readonly ModelEffort[];
  /** Whether thinking can be turned off (false: the effort shows without the switch). */
  canDisableThinking?: boolean;
};

interface PiModel {
  id: string;
  name?: string;
  provider: string;
  reasoning?: boolean;
  contextWindow?: number;
  cost?: { input?: number; output?: number };
  thinkingLevels?: string[];
  thinkingLevelMap?: Record<string, string | null>;
}

const ALL_EFFORTS: readonly ModelEffort[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

export function resolveThinkingLevels(m: Pick<PiModel, "reasoning" | "thinkingLevels" | "thinkingLevelMap">): string[] {
  return m.thinkingLevels?.length ? m.thinkingLevels : supportedThinkingLevels(m);
}

export interface ModelChoices {
  models: PickerModel[];
  /** provider/id of Gooko's default model. */
  fallback?: string;
  /** provider/id of the model an assistant without one of its own uses. */
  assistantFallback?: string;
  /** The thinking level of an assistant without one of its own; unset: the usual one. */
  assistantThinking?: string;
  thinking?: string;
}

const MODELS_KEY = ["models"] as const;
const NO_MODELS: ModelChoices = { models: [] };

/** After the settings changed (default model, model list): asked again now where shown, else at the next use. */
export function resetModels(): void {
  void queryClient.invalidateQueries({ queryKey: MODELS_KEY });
}

/** After setup, which the workspace is not beside: the list from before it says there is no model, and must not show. */
export function forgetModels(): void {
  queryClient.removeQueries({ queryKey: MODELS_KEY });
}

/** The list's order, with each provider's models together: the picker heads a group where the provider changes, so a
 *  provider pinned again further down (the assistants' default after the rest) would get a second heading. */
export function byProvider<T extends { readonly provider: string }>(models: readonly T[]): T[] {
  const order = [...new Set(models.map((m) => m.provider))];
  return order.flatMap((provider) => models.filter((m) => m.provider === provider));
}

export function useModels(client: GookoClient, connected: boolean): ModelChoices {
  // Descriptions are in the interface language.
  const lang = language();
  const { data } = useQuery({
    queryKey: [...MODELS_KEY, lang],
    queryFn: async (): Promise<ModelChoices> => {
      const answer = await client.request<{ models: PiModel[]; default: string; assistantDefault?: string; assistantThinking?: string; thinking?: string }>(
        "list_models",
      );
      return {
        models: byProvider(answer.models).map((m) => {
          const levels = resolveThinkingLevels(m);
          const efforts = ALL_EFFORTS.filter((e) => levels.includes(e));
          return {
            id: `${m.provider}/${m.id}`,
            name: m.name ?? m.id,
            group: providerLabel(m.provider),
            icon: providerIcon(m.provider),
            efforts,
            canDisableThinking: levels.includes("off"),
          };
        }),
        fallback: answer.default,
        ...(answer.assistantDefault ? { assistantFallback: answer.assistantDefault } : {}),
        assistantThinking: answer.assistantThinking,
        thinking: answer.thinking,
      };
    },
    enabled: connected,
    // Kept until the settings change it (resetModels); the last list stays up while another language's is asked for.
    staleTime: Number.POSITIVE_INFINITY,
    placeholderData: (previous) => previous,
    // A failed list is asked for again a little later; one that failed for want of a connection, once it is back.
    retry: () => client.status === "connected",
    retryDelay: 10_000,
  });
  return data ?? NO_MODELS;
}

function nearestEffort(level: string | undefined, efforts: readonly ModelEffort[]): ModelEffort {
  if (efforts.length === 0) return "medium";
  if (level && (ALL_EFFORTS as readonly string[]).includes(level)) return nearestThinkingLevel(efforts, level) as ModelEffort;
  return efforts.includes("medium") ? "medium" : efforts[0];
}

/** Pi level → picker (thinking on/off, effort), respecting what the selected model actually supports. */
export function toPicker(level: string | undefined, model?: PickerModel): { thinking: boolean; effort: ModelEffort } {
  const efforts = model?.efforts ?? ["low", "medium", "high"];
  const canDisable = model?.canDisableThinking ?? true;
  if (efforts.length === 0) return { thinking: false, effort: "medium" };
  if (!level || level === "off") {
    return canDisable ? { thinking: false, effort: nearestEffort("medium", efforts) } : { thinking: true, effort: nearestEffort(undefined, efforts) };
  }
  return { thinking: true, effort: nearestEffort(level, efforts) };
}

/** Picker → Pi level, clamped to the selected model's supported levels. */
export function toLevel(thinking: boolean, effort: ModelEffort, model?: PickerModel): string {
  const efforts = model?.efforts ?? ["low", "medium", "high"];
  const canDisable = model?.canDisableThinking ?? true;
  if (efforts.length === 0) return "off";
  if (!thinking && canDisable) return "off";
  return nearestEffort(effort, efforts);
}

const LEVEL_KEY = {
  off: "settings.thinkingOff",
  minimal: "settings.thinkingMinimal",
  low: "settings.thinkingLow",
  medium: "settings.thinkingMedium",
  high: "settings.thinkingHigh",
  xhigh: "settings.thinkingXhigh",
  max: "settings.thinkingMax",
} as const;
const levelLabel = (level: string, t: Translate) => (level in LEVEL_KEY ? t(LEVEL_KEY[level as keyof typeof LEVEL_KEY]) : level);

/** The Pi levels a model takes; empty for one that does not think, or that is not on the list. */
function levelsOf(model: PickerModel | undefined): string[] {
  const efforts = model?.efforts ?? [];
  return model?.canDisableThinking && efforts.length > 0 ? ["off", ...efforts] : [...efforts];
}

/** The levels to choose from for `model`, after `follow` (""): none when there is nothing to choose. A level set before
 *  that the model does not take stays on the list until it is changed. */
export function thinkingOptions(model: PickerModel | undefined, current: string, follow: string, t: Translate): { value: string; label: string }[] {
  const levels = levelsOf(model);
  if (levels.length === 0 && !current) return [];
  return [
    { value: "", label: follow },
    ...[...levels, ...(current && !levels.includes(current) ? [current] : [])].map((level) => ({ value: level, label: levelLabel(level, t) })),
  ];
}

/** A context window as people write it: "200k", "1M", "1.05M". */
export const contextSize = (tokens: number): string => (tokens < 1_000_000 ? `${Math.round(tokens / 1000)}k` : `${Math.round(tokens / 10_000) / 100}M`);

/** `level` for another model: kept where it takes it (or is not on the list), else "" (follow the default). */
export function thinkingFor(model: PickerModel | undefined, level: string): string {
  return !model || levelsOf(model).includes(level) ? level : "";
}

/** What an assistant may run on, in the settings page and its dialog. An empty choice follows the assistants' default
 *  (Models → Assistants) and says what that is. */
export function assistantChoices(models: ModelChoices, t: Translate) {
  const byDefault = models.assistantFallback ?? models.fallback;
  const listed = (id: string | undefined) => models.models.find((m) => m.id === id);
  const modelOf = (own: string) => listed(own || byDefault);
  const defaultName = listed(byDefault)?.name ?? byDefault?.split("/").pop();
  return {
    modelOptions: (own: string): { value: string; label: string; icon?: ReactNode }[] => [
      { value: "", label: defaultName ? t("assistants.modelDefaultNamed", { model: defaultName }) : t("assistants.modelDefault") },
      ...models.models.map((m) => ({ value: m.id, label: m.name, icon: m.icon })),
      ...(own && !listed(own) ? [{ value: own, label: own }] : []),
    ],
    /** None for a model that does not think. The default is the level this model makes of it. */
    thinkingOptions: (own: string, thinking: string) => {
      const model = modelOf(own);
      const wanted = models.assistantThinking ?? USUAL_THINKING_LEVEL;
      const level = model ? nearestThinkingLevel(levelsOf(model), wanted) : wanted;
      return thinkingOptions(model, thinking, t("assistants.thinkingDefaultNamed", { level: levelLabel(level, t) }), t);
    },
    /** The change to another model: a level it does not take goes back to the default. */
    switchTo: (own: string, thinking: string) => ({ model: own, thinking: thinkingFor(modelOf(own), thinking) }),
  };
}
