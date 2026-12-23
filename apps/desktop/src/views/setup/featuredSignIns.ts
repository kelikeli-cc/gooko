// What first-run setup suggests: the account sign-ins it shows by name (the rest are one click further), and the model
// it fills in after one. Framework-free so `node --test` reads it directly.
import type { ModelProvider } from "../settings/modelAuthTypes.ts";

/** In the order shown. A row lists ids for the same plan, the one that takes more of its tiers first. */
const FEATURED: readonly (readonly string[])[] = [["anthropic"], ["openai", "openai-codex"], ["github-copilot"]];

/** Only what this host's Pi can sign in to with an account: the list comes from its version, not from here. */
export function featuredSignIns(providers: readonly ModelProvider[]): ModelProvider[] {
  const byId = new Map(providers.filter((p) => p.oauth).map((p) => [p.id, p]));
  return FEATURED.flatMap((ids) => {
    const id = ids.find((candidate) => byId.has(candidate));
    return id ? [byId.get(id)!] : [];
  });
}

/** Each provider's everyday line, by family so a new version needs no change here; the first family it offers counts. */
const EVERYDAY: readonly RegExp[] = [/^gpt-(\d+)(?:\.(\d+))?-sol$/, /^claude-sonnet-(\d+)(?:[.-](\d{1,2}))?$/];

/**
 * The model to fill in when the default one is not reachable: the newest of the first provider's everyday line. Lists
 * are alphabetical, so their first model is an old or a small one; it is only the fallback for a provider not known here.
 */
export function recommendedModel<M extends { readonly provider: string; readonly id: string }>(models: readonly M[]): M | undefined {
  const own = models.filter((m) => m.provider === models[0]?.provider);
  for (const family of EVERYDAY) {
    const versions = own.flatMap((model) => {
      const found = family.exec(model.id);
      return found ? [{ model, major: Number(found[1]), minor: Number(found[2] ?? 0) }] : [];
    });
    if (versions.length > 0) return versions.sort((a, b) => b.major - a.major || b.minor - a.minor)[0]!.model;
  }
  return models[0];
}
