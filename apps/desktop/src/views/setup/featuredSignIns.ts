// The account sign-ins first-run setup shows by name (the rest are one click further). Framework-free so `node --test`
// reads it directly.
import type { ModelProvider } from "../../../../../src/model-auth/types.ts";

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
