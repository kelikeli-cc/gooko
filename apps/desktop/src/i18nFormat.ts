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

/**
 * The locale dates and numbers are written in: the interface language's words with the system's region, so English
 * on a British Mac writes "5 Jan" and "12/01", and English in Germany "12.345,6". The system's own tag when it is the
 * same language (keeping its script and settings); else the interface language with the system's region ("en" on a
 * "de-DE" system: "en-DE"); the interface language alone when the system names no region or is not a locale.
 */
export function regionalLocale(ui: string, system: string | undefined): string {
  try {
    const words = new Intl.Locale(ui);
    const host = new Intl.Locale(system ?? "");
    const script = words.maximize().script;
    if (host.language === words.language && host.maximize().script === script) return host.toString();
    if (!host.region) return ui;
    const plain = new Intl.Locale(words.language, { region: host.region });
    // "zh-CN" words on a "zh-TW" system stay Simplified: "zh-Hans-TW", not "zh-TW".
    return (plain.maximize().script === script ? plain : new Intl.Locale(words.language, { script, region: host.region })).toString();
  } catch {
    return ui;
  }
}
