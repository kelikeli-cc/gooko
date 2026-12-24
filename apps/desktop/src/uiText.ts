// Shared labels for generic controls in `components/ui` (close, clear, show password, notifications).
// Components call `useUi()` so they re-render on language switches even inside `memo()` or parents without `useT()`.
import { type Language, t, useLanguage } from "./i18n.ts";

const buildUi = () => ({
  showAll: t("tool.showAll"),
  showLess: t("tool.showLess"),
  copyPlain: t("composer.copy"),
  copied: t("tool.copied"),
  clear: t("common.clear"),
  close: t("common.close"),
  notifications: t("notify.section"),
  choose: t("picker.choose"),
  optional: t("common.optional"),
  increase: t("common.increase"),
  decrease: t("common.decrease"),
  copyCode: t("common.copyCode"),
  confirm: t("common.confirm"),
  cancel: t("common.cancel"),
  loading: t("chat.loading"),
  showPassword: t("common.showPassword"),
  hidePassword: t("common.hidePassword"),
  code: t("common.code"),
  breadcrumb: t("common.breadcrumb"),
  resize: t("common.resize"),
  previous: t("common.previous"),
  next: t("common.next"),
});

export type UiLabels = ReturnType<typeof buildUi>;

let cachedLang: Language | undefined;
let cachedUi: UiLabels | undefined;

const uiFor = (current: Language): UiLabels => {
  if (!cachedUi || cachedLang !== current) {
    cachedLang = current;
    cachedUi = buildUi();
  }
  return cachedUi;
};

/** Reactive shared UI labels for `components/ui/*` primitives. */
export function useUi(): UiLabels {
  return uiFor(useLanguage());
}
