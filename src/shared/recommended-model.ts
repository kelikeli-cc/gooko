// The model a new install starts with after a sign-in: the server takes it by itself (src/gooko/first-model.ts), and
// first-run setup fills it in where it asks.

/** Each provider's everyday line, by family so a new version needs no change here; the first family it offers counts. */
const EVERYDAY: readonly RegExp[] = [
  /^gpt-(\d+)(?:\.(\d+))?-sol$/,
  /^claude-sonnet-(\d+)(?:[.-](\d{1,2}))?$/,
  /^gemini-(\d+)(?:\.(\d+))?-flash$/,
  /^deepseek-flash$/,
];

/** The newest of the first provider's everyday line; undefined for a provider whose line is not known here. */
export function everydayModel<M extends { readonly provider: string; readonly id: string }>(models: readonly M[]): M | undefined {
  const own = models.filter((m) => m.provider === models[0]?.provider);
  for (const family of EVERYDAY) {
    const versions = own.flatMap((model) => {
      const found = family.exec(model.id);
      return found ? [{ model, major: Number(found[1] ?? 0), minor: Number(found[2] ?? 0) }] : [];
    });
    if (versions.length > 0) return versions.sort((a, b) => b.major - a.major || b.minor - a.minor)[0]!.model;
  }
  return undefined;
}

/** To fill in for a person to confirm: lists are alphabetical, so their first model is an old or a small one. */
export const recommendedModel = <M extends { readonly provider: string; readonly id: string }>(models: readonly M[]): M | undefined =>
  everydayModel(models) ?? models[0];
