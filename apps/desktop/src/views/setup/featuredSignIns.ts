// What first-run setup suggests: the account sign-ins it shows by name (the rest are one click further), and the model
// it fills in after one. Framework-free so `node --test` reads it directly.
import type { ModelProvider } from "../settings/modelAuthTypes.ts";

export type FeaturedPlan = "claude" | "chatgpt" | "gemini";
export interface FeaturedSignIn {
  readonly plan: FeaturedPlan;
  readonly provider: ModelProvider;
  readonly method: "oauth" | "api_key";
}

/** In the order shown. `ids` name the same plan, the one that takes more of its tiers first. */
const FEATURED: readonly { readonly plan: FeaturedPlan; readonly ids: readonly string[]; readonly method: FeaturedSignIn["method"] }[] = [
  { plan: "claude", ids: ["anthropic"], method: "oauth" },
  { plan: "chatgpt", ids: ["openai", "openai-codex"], method: "oauth" },
  // Google lets an app sign in with an account only after approving that app, so Gemini takes an API key.
  { plan: "gemini", ids: ["google"], method: "api_key" },
];

/** Only what this host's Pi can sign in to that way: the list comes from its version, not from here. */
export function featuredSignIns(providers: readonly ModelProvider[]): FeaturedSignIn[] {
  return FEATURED.flatMap(({ plan, ids, method }) => {
    const provider = ids.map((id) => providers.find((p) => p.id === id)).find((p) => p && (method === "oauth" ? p.oauth : p.apiKey));
    return provider ? [{ plan, provider, method }] : [];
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
