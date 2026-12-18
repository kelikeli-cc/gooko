// Bilingual user-facing text helpers (`en` and `zh-CN`).
// Server code keeps logs and agent prompts in English, and renders client-facing text via `pick`/`say`/`localizer`.

export type ClientLanguage = "en" | "zh-CN";

/** One text in both languages. */
export interface LocalText {
  readonly en: string;
  readonly zh: string;
}

/** A client's language from what it sent; English unless it asked for Chinese. */
export function clientLanguage(raw: unknown): ClientLanguage | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  return /^zh/i.test(raw.trim()) ? "zh-CN" : "en";
}

export const isLocalText = (value: unknown): value is LocalText =>
  Boolean(value) && typeof value === "object" && typeof (value as LocalText).en === "string" && typeof (value as LocalText).zh === "string";

/** The text in `language` (English when unknown). */
export const pick = (text: LocalText, language: ClientLanguage | undefined): string => (language === "zh-CN" ? text.zh : text.en);

/** Picks English or Simplified Chinese for a single inline pair. */
export const say = (language: ClientLanguage | undefined, en: string, zh: string): string => (language === "zh-CN" ? zh : en);

export interface Localizer {
  (en: string, zh: string): string;
  readonly language: ClientLanguage | undefined;
  readonly pick: (text: LocalText) => string;
}

/** Binds a `ClientLanguage` into a callable `(en, zh) => string` helper with `.language` and `.pick()`. */
export function localizer(language: ClientLanguage | undefined): Localizer {
  return Object.assign((en: string, zh: string) => say(language, en, zh), {
    language,
    pick: (text: LocalText) => pick(text, language),
  });
}
