// What a sign-in puts in the pickers. Once the owner keeps a list of models (`settings.models`), a provider added later
// had nothing on it: each model had to be found and turned on by hand.
import type { GookoHome } from "../home.ts";
import { loadSettings, offeredModel, saveSettings } from "../settings.ts";
import { recommendedModels } from "../shared/recommended-model.ts";

/**
 * Turns on the main models (by id) of a provider just signed in to, and says how many. A provider with any of its
 * models on keeps the owner's choice, also from before it was signed out of; and without a list everything is offered
 * already.
 */
export function offerModels(home: GookoHome, provider: string, ids: readonly string[]): number {
  const settings = loadSettings(home);
  if (ids.some((id) => offeredModel(settings, `${provider}/${id}`))) return 0;
  const added = recommendedModels(ids.map((id) => ({ provider, id }))).map((model) => `${provider}/${model.id}`);
  if (added.length > 0) saveSettings(home, { models: [...settings.models, ...added] });
  return added.length;
}
