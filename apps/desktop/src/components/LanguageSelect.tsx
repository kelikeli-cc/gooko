// The interface language: System (the first macOS language with a translation) or one of LANGUAGES.
import { useState } from "react";
import { Select } from "@/components/ui/Select";
import type { XStyle } from "@/components/ui/sx";
import { IconGlobe2 } from "@/icons/central";
import { LANGUAGES, type LanguageSetting, languageSetting, setLanguage, useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";

// `labeled`: a settings row already names it, so the field goes without the globe.
export function LanguageSelect({ xstyle, size, labeled, onChange }: { xstyle?: XStyle; size?: "sm" | "md"; labeled?: boolean; onChange?: () => void }) {
  const t = useT();
  const [lang, setLang] = useState<LanguageSetting>(languageSetting);
  return (
    <Select
      xstyle={xstyle}
      size={size}
      aria-label={t("settings.language")}
      value={lang}
      icon={labeled ? undefined : <Icon icon={IconGlobe2} size={15} />}
      options={[{ value: "system", label: t("settings.languageSystem") }, ...Object.entries(LANGUAGES).map(([value, { name }]) => ({ value, label: name }))]}
      onChange={(value) => {
        const next = value as LanguageSetting;
        setLang(next);
        setLanguage(next);
        onChange?.();
      }}
    />
  );
}
