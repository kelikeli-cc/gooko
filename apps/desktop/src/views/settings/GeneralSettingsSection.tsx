// Settings → General: local preferences on this computer — Appearance and Interaction. About you, reply language, and
// Memory live under Profile & memory; host-level controls (keep awake, HTTP proxy) live under Computer & devices.

import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import { Switch } from "@/components/ui/Switch";
import type { GookoClient } from "../../client.ts";
import { LanguageSelect } from "../../components/LanguageSelect.tsx";
import { useT } from "../../i18n.ts";
import { setLinkPreviews, useLinkPreviews } from "../../linkPreviews.ts";
import { applyPointer, POINTER_KEY, setThemeMode, useThemeMode } from "../../theme.ts";
import { SettingsPageHeader, SettingsSectionHeader } from "./SettingsHeader.tsx";
import { SetupChecklist, useRemainingSetupSteps } from "./SetupChecklist.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { ThemePicker } from "./ThemePicker.tsx";

export interface GeneralSettingsSectionProps {
  client: GookoClient;
}

export function GeneralSettingsSection({ client }: GeneralSettingsSectionProps) {
  const t = useT();
  const themeLabelId = useId();
  const theme = useThemeMode();
  const [pointer, setPointer] = useState(() => localStorage.getItem(POINTER_KEY) === "1");
  const linkPreviews = useLinkPreviews();
  const hasChecklist = useRemainingSetupSteps(client).left.length > 0;

  return (
    <>
      <SettingsPageHeader title={t("settings.general")} description={hasChecklist ? undefined : t("settings.generalSub")} />
      <SetupChecklist client={client} />

      <SettingsSectionHeader title={t("settings.appearanceSection")} description={hasChecklist ? t("settings.generalSub") : undefined} first={!hasChecklist} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.appearanceSection")}>
        <div {...stylex.props(settingsStyles.row, styles.themeRow)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b id={themeLabelId} {...stylex.props(settingsStyles.labelTitle)}>
              {t("settings.theme")}
            </b>
          </span>
          <ThemePicker value={theme} onChange={setThemeMode} labelledBy={themeLabelId} />
        </div>
        <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.language")}</b>
          </span>
          <LanguageSelect labeled xstyle={settingsStyles.selectLang} />
        </div>
      </section>

      <SettingsSectionHeader title={t("settings.interactionSection")} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.interactionSection")}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.linkPreviews")}</b>
            <small {...stylex.props(settingsStyles.labelDesc)}>{t("settings.linkPreviewsHint")}</small>
          </span>
          <span {...stylex.props(settingsStyles.control)}>
            <Switch aria-label={t("settings.linkPreviews")} checked={linkPreviews} onCheckedChange={setLinkPreviews} />
          </span>
        </div>
        <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.pointer")}</b>
          </span>
          <span {...stylex.props(settingsStyles.control)}>
            <Switch
              aria-label={t("settings.pointer")}
              checked={pointer}
              onCheckedChange={(next) => {
                setPointer(next);
                localStorage.setItem(POINTER_KEY, next ? "1" : "0");
                applyPointer(next);
              }}
            />
          </span>
        </div>
      </section>
    </>
  );
}

const styles = stylex.create({
  themeRow: {
    paddingTop: 16,
    paddingBottom: 16,
  },
});
