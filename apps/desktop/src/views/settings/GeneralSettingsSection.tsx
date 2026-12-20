// General settings section: language, theme, link previews, hand cursor, the personal context textarea and reply
// language, memory, and the host (keep awake, HTTP proxy).

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Switch } from "@/components/ui/Switch";
import { TextArea } from "@/components/ui/TextArea";
import { IconImac, IconMoon, IconSun } from "@/icons/central";
import type { GookoClient } from "../../client.ts";
import { LanguageSelect } from "../../components/LanguageSelect.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { setLinkPreviews, useLinkPreviews } from "../../linkPreviews.ts";
import { applyPointer, POINTER_KEY, setThemeMode, type ThemeMode, useThemeMode } from "../../theme.ts";
import { HostSettingsSection } from "./HostSettingsSection.tsx";
import { MemorySettingsSection } from "./MemorySettingsSection.tsx";
import { ReplyLanguageRow } from "./ReplyLanguageRow.tsx";
import { SettingsPageHeader, SettingsSectionHeader } from "./SettingsHeader.tsx";
import { TextAreaSkeleton } from "./SettingsSkeletons.tsx";
import { SetupChecklist } from "./SetupChecklist.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { serverSaves } from "./settingsRules.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export interface GeneralSettingsSectionProps {
  client: GookoClient;
  controller: SettingsSnapshotController;
  loadError: ReactNode;
}

export function GeneralSettingsSection({ client, controller, loadError }: GeneralSettingsSectionProps) {
  const t = useT();
  const { snapshot, snapshotRef, loading, enqueuePatch, patchServer } = controller;
  const theme = useThemeMode();
  const [pointer, setPointer] = useState(() => localStorage.getItem(POINTER_KEY) === "1");
  const linkPreviews = useLinkPreviews();

  const [userContext, setUserContext] = useState(() => snapshot?.userContext ?? "");
  const [contextWide, setContextWide] = useState(false);
  const [savingContext, setSavingContext] = useState(false);

  const prevContextRef = useRef<string | undefined>(snapshot ? (snapshot.userContext ?? "") : undefined);
  const submittedContextRef = useRef<string | undefined>(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!snapshot) return;
    const nextVal = snapshot.userContext ?? "";
    const prevVal = prevContextRef.current;
    const sub = submittedContextRef.current;
    setUserContext((cur) => (prevVal === undefined || cur === prevVal || (sub !== undefined && cur === sub) ? nextVal : cur));
    if (sub !== undefined && sub === nextVal) submittedContextRef.current = undefined;
    prevContextRef.current = nextVal;
  }, [snapshot]);

  const contextDirty = snapshot !== undefined && userContext !== (snapshot.userContext ?? "");

  const saveUserContext = async () => {
    if (!contextDirty || savingContext) return;
    const draft = userContext;
    setSavingContext(true);
    submittedContextRef.current = draft;
    try {
      const ok = await enqueuePatch(async () => {
        const cur = snapshotRef.current;
        if (!cur || draft === (cur.userContext ?? "")) return true;
        return patchServer({ userContext: draft });
      });
      if (!ok && submittedContextRef.current === draft) submittedContextRef.current = undefined;
    } finally {
      if (mountedRef.current) setSavingContext(false);
    }
  };

  return (
    <>
      <SettingsPageHeader title={t("settings.general")} />
      <SetupChecklist client={client} />

      <SettingsSectionHeader title={t("settings.appearanceSection")} description={t("settings.appearanceSectionSub")} first />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.appearanceSection")}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.language")}</b>
          </span>
          <LanguageSelect labeled xstyle={settingsStyles.selectLang} />
        </div>
        <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.theme")}</b>
          </span>
          <SegmentedControl<ThemeMode>
            variant="tray"
            size="sm"
            aria-label={t("settings.theme")}
            value={theme}
            onChange={setThemeMode}
            options={[
              { value: "system", label: t("settings.themeSystem"), icon: <Icon icon={IconImac} size={14} /> },
              { value: "light", label: t("settings.themeLight"), icon: <Icon icon={IconSun} size={14} /> },
              { value: "dark", label: t("settings.themeDark"), icon: <Icon icon={IconMoon} size={14} /> },
            ]}
          />
        </div>
        <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.linkPreviews")}</b>
            <small {...stylex.props(settingsStyles.labelDesc)}>{t("settings.linkPreviewsHint")}</small>
          </span>
          <Switch aria-label={t("settings.linkPreviews")} checked={linkPreviews} onCheckedChange={setLinkPreviews} />
        </div>
        <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.pointer")}</b>
          </span>
          <Switch
            aria-label={t("settings.pointer")}
            checked={pointer}
            onCheckedChange={(next) => {
              setPointer(next);
              localStorage.setItem(POINTER_KEY, next ? "1" : "0");
              applyPointer(next);
            }}
          />
        </div>
      </section>

      <SettingsSectionHeader title={t("settings.contextSection")} description={t("settings.contextSectionSub")} />
      {loading ? (
        <TextAreaSkeleton label={t("chat.loading")} />
      ) : snapshot ? (
        <div {...stylex.props(settingsStyles.standaloneField)}>
          <TextArea
            aria-label={t("settings.contextSection")}
            minRows={5}
            maxRows={14}
            expandable
            expandedRows={16}
            expanded={contextWide}
            onExpandedChange={setContextWide}
            maxLength={20000}
            counter
            hint={contextDirty ? t("settings.contextUnsaved") : t("settings.contextAutoHint")}
            value={userContext}
            placeholder={t("settings.contextPlaceholder")}
            onChange={(e) => setUserContext(e.target.value)}
            onBlur={() => void saveUserContext()}
            onSubmitShortcut={() => void saveUserContext()}
          />
          {contextDirty && (
            <div {...stylex.props(settingsStyles.fieldFoot)}>
              <Button size="sm" loading={savingContext} onClick={() => void saveUserContext()}>
                {t("settings.save")}
              </Button>
            </div>
          )}
        </div>
      ) : (
        loadError
      )}
      {serverSaves(snapshot, "replyLanguage") && <ReplyLanguageRow controller={controller} />}

      <MemorySettingsSection client={client} controller={controller} />
      <HostSettingsSection client={client} controller={controller} />
    </>
  );
}
