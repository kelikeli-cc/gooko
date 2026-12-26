// The model a new install starts with after a sign-in: the server takes it by itself (src/gooko/first-model.ts), and
// first-run setup fills it in where it asks. And the models a provider just signed in to is offered with
// (`recommendedModels`, src/model-auth/offer.ts).

/** Each provider's everyday line, by family so a new version needs no change here; the first family it offers counts. */
const EVERYDAY: readonly RegExp[] = [
  /^gpt-(\d+)(?:\.(\d+))?-sol$/,
  /^claude-sonnet-(\d+)(?:[.-](\d{1,2}))?$/,
  /^gemini-(\d+)(?:\.(\d+))?-flash$/,
  /^deepseek(?:-v(\d+)(?:\.(\d+))?)?-flash$/,
];

/** The newest of the first provider's everyday line; undefined for a provider whose line is not known here. */
export function everydayModel<M extends { readonly provider: string; readonly id: string }>(models: readonly M[]): M | undefined {
  const own = models.filter((m) => m.provider === models[0]?.provider);
  for (const family of EVERYDAY) {
    const versions = own.flatMap((model) => {
      // A gateway names the maker first: `anthropic/claude-sonnet-5.5`.
      const found = family.exec(model.id.replace(/^.*\//, ""));
      return found ? [{ model, major: Number(found[1] ?? 0), minor: Number(found[2] ?? 0) }] : [];
    });
    if (versions.length > 0) return versions.sort((a, b) => b.major - a.major || b.minor - a.minor)[0]!.model;
  }
  return undefined;
}

/** To fill in for a person to confirm: lists are alphabetical, so their first model is an old or a small one. */
export const recommendedModel = <M extends { readonly provider: string; readonly id: string }>(models: readonly M[]): M | undefined =>
  everydayModel(models) ?? recommendedModels(models)[0] ?? models[0];

/** More than this is no choice any more: a gateway's hundreds come down to these families. */
const MOST = 12;
const LEADING = new Set([
  "claude-opus-#",
  "claude-sonnet-#",
  "gpt-#-astra",
  "gpt-#-sol",
  "gemini-#-flash",
  "deepseek-v#-flash",
  "deepseek-v#-pro",
  "glm-#",
  "kimi-k#",
  "kimi-k#-pro",
]);

/** A model id taken apart: `anthropic/claude-opus-5-6` is version 5.6 of `claude-opus-#`, made by `claude`. */
function parts(id: string) {
  const name = id
    .toLowerCase()
    .replace(/^.*\//, "")
    .replace(/^(?:[a-z]+\.)+(?=[a-z])/, "") // Bedrock: us.anthropic.claude-…
    .replace(/-v\d+(?::\d+)?$/, "");
  const version: number[] = [];
  const family = name
    .split("-")
    .map((word) => {
      const found = /^([a-z]*)(\d{1,2})(?:[.p](\d{1,2}))?o?$/.exec(word);
      if (!found) return word;
      version.push(Number(found[2]), ...(found[3] ? [Number(found[3])] : []));
      return `${found[1]}#`;
    })
    .join("-")
    .replace(/#(?:-#)+/, "#");
  return { name, family, version, maker: /^[a-z]*/.exec(name)![0] };
}

const newer = (a: readonly number[], b: readonly number[]) => (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 0) - (b[1] ?? 0);

/**
 * The models to offer of a provider just signed in to: the newest of each family, told by the ids alone (Pi's catalogs
 * have no release dates). Left out are variants of another model (`…-mini`, `…-fast`, a dated copy), previews, and
 * families more than one generation behind their maker's newest.
 */
export function recommendedModels<M extends { readonly provider: string; readonly id: string }>(models: readonly M[]): M[] {
  const all = models.map((model) => ({ model, ...parts(model.id) }));
  const names = new Set(all.map((m) => m.name));
  const variant = (name: string) =>
    /:|-(?:latest|preview)\b|-\d{4,}$/.test(name) ||
    name.split("-").some((word, i, words) => i > 0 && !/^\d{1,2}(?:\.\d+)?$/.test(word) && names.has(words.slice(0, i).join("-")));
  // A variant's other versions are variants too, also where the model it varies is no longer offered.
  const variants = new Set(all.filter((m) => variant(m.name)).map((m) => m.family));
  const own = all.filter((m) => !variants.has(m.family));
  const generation = new Map<string, number>();
  for (const { maker, version } of own) generation.set(maker, Math.max(generation.get(maker) ?? 0, version[0] ?? 0));
  const newest = new Map<string, (typeof own)[number]>();
  for (const m of own) {
    if (m.version.length > 0 && m.version[0]! < generation.get(m.maker)! - 1) continue;
    const known = newest.get(m.family);
    if (!known || newer(m.version, known.version) > 0) newest.set(m.family, m);
  }
  const picked = [...newest.values()];
  const few = picked.length <= MOST ? picked : picked.filter((m) => LEADING.has(m.family));
  return few.map((m) => m.model);
}
