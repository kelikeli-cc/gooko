// Interface text. English (locales/en.json) is the source; each other language is a JSON file of the same keys,
// listed in LANGUAGES (see locales/README.md). A key a translation lacks shows in English.
// Parameters are named: t("sessions.count", { count: 3 }).
import { useMemo, useSyncExternalStore } from "react";
import { formatMessage, matchLanguage } from "./i18nFormat.ts";
import en from "./locales/en.json" with { type: "json" };
import type { MessageParams } from "./locales/params.d.ts";
import zhCN from "./locales/zh-CN.json" with { type: "json" };

type RawKey = keyof typeof en;
export type MessageKey = Exclude<RawKey, `${string}One`>;
export type ParamMessageKey = keyof MessageParams;
export type PlainMessageKey = Exclude<MessageKey, ParamMessageKey>;
type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;
type ParamsFor<K extends MessageKey> = [K] extends [PlainMessageKey]
  ? []
  : [K] extends [ParamMessageKey]
    ? [params: UnionToIntersection<MessageParams[K]>]
    : [params: never];
export type Translate = <K extends MessageKey>(key: K, ...args: ParamsFor<K>) => string;
type Table = Readonly<Partial<Record<RawKey, string>>>;

/** Every interface language, by its BCP 47 tag, with its name in itself. A new translation adds a line here. */
export const LANGUAGES = {
  en: { name: "English", table: en },
  "zh-CN": { name: "简体中文", table: zhCN },
} as const satisfies Record<string, { readonly name: string; readonly table: Table }>;

export type Language = keyof typeof LANGUAGES;
export type LanguageSetting = Language | "system";

const KEY = "gooko.language";
const isLanguage = (value: string | null): value is Language => value !== null && Object.hasOwn(LANGUAGES, value);
const listeners = new Set<() => void>();

export const languageSetting = (): LanguageSetting => {
  const value = localStorage.getItem(KEY);
  return isLanguage(value) ? value : "system";
};

export const language = (): Language => {
  const setting = languageSetting();
  return setting !== "system" ? setting : matchLanguage(navigator.languages, Object.keys(LANGUAGES) as Language[]);
};

export function setLanguage(setting: LanguageSetting): void {
  localStorage.setItem(KEY, setting);
  document.documentElement.lang = language();
  window.gooko?.setLanguage?.(language());
  for (const listener of listeners) listener();
}

/** The text for a key in the current language (English when a translation lacks it), with {name} parameters filled. */
export const t: Translate = (key, ...args) => {
  return formatMessage(LANGUAGES[language()].table, en, key, args[0] as Record<string, string | number> | undefined);
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Re-renders when the language changes and returns the active language tag. */
export function useLanguage(): Language {
  return useSyncExternalStore(subscribe, language);
}

/** Re-renders when the language changes; returns a t that is a new function per language (safe in hook deps). */
export function useT(): Translate {
  const current = useLanguage();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new t per language, so memos that use it recompute
  return useMemo(() => ((key, ...args) => t(key, ...(args as never))) as Translate, [current]);
}

if (typeof window !== "undefined") {
  document.documentElement.lang = language();
  window.gooko?.setLanguage?.(language());
  window.addEventListener("languagechange", () => {
    if (languageSetting() !== "system") return;
    document.documentElement.lang = language();
    window.gooko?.setLanguage?.(language());
    for (const listener of listeners) listener();
  });
}
