// The model a new install starts with after a sign-in: first-run setup fills it in, and the server uses it when the
// sign-in came later (src/gooko/first-model.ts).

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
