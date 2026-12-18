// Pure message lookup, placeholder interpolation and language matching shared by the renderer (`i18n.ts`) and tests.
const PLURAL_PARAMS = ["count", "hours", "minutes", "total"] as const;

/** Resolves a message key (switching to `${key}One` when a count parameter is 1) and fills `{name}` placeholders. */
export function formatMessage(
  table: Readonly<Record<string, string>>,
  fallback: Readonly<Record<string, string>>,
  key: string,
  params?: Record<string, string | number>,
): string {
  const singular = params !== undefined && PLURAL_PARAMS.some((name) => params[name] === 1);
  // A table's own singular when it has one, else its own text: a translation without `*One` keeps its language.
  const own = (from: Readonly<Record<string, string>>) => (singular ? (from[`${key}One`] ?? from[key]) : from[key]);
  const text = own(table) ?? own(fallback) ?? key;
  return params
    ? text.replace(/\{(\w+)\}/g, (match, name: string) => (!Object.hasOwn(params, name) || params[name] === undefined ? match : String(params[name])))
    : text;
}

/**
 * The system's first language there is a translation for, in the system's order: the exact tag, then the same
 * language ("zh-TW" → "zh-CN", "en-GB" → "en"). English when none is.
 */
export function matchLanguage<T extends string>(preferred: readonly string[], available: readonly T[]): T | "en" {
  for (const wanted of preferred) {
    const exact = available.find((tag) => tag.toLowerCase() === wanted.toLowerCase());
    if (exact) return exact;
    const base = wanted.toLowerCase().split("-")[0];
    const same = available.find((tag) => tag.toLowerCase().split("-")[0] === base);
    if (same) return same;
  }
  return "en";
}
