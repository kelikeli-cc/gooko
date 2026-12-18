// Settings -> Assistants: shows main Gooko (chief of staff) and built-in specialist assistants,
// with per-assistant model configuration (each can follow the global default or pick its own model).

import * as stylex from "@stylexjs/stylex";
import { useMemo, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Select";
import { toast } from "@/components/ui/Toaster";
import { IconPlusLarge, IconRobot2 } from "@/icons/central";
import type { AssistantInfo, GookoClient } from "../client.ts";
import { useGookoIdentity } from "../components/GookoIdentity.tsx";
import { AssistantAvatar, SpecialistAvatar } from "../components/StatusMark.tsx";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import type { ModelChoices } from "../models.ts";
import { homeIdOf } from "../navigation.ts";
import { GookoIdentityDialog } from "./settings/GookoIdentityDialog.tsx";
import { SettingsPageHeader, SettingsSectionHeader } from "./settings/SettingsHeader.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";
import type { SettingsSnapshotController } from "./settings/useSettingsSnapshot.ts";

export interface AssistantsSettingsViewProps {
  client: GookoClient;
  assistants: readonly AssistantInfo[];
  models: ModelChoices;
  controller: SettingsSnapshotController;
  onOpenConversation: (id: string) => void;
  onAddAssistant: () => void;
  onEditAssistant: (id: string) => void;
}

export function AssistantsSettingsView({
  client,
  assistants,
  models,
  controller,
  onOpenConversation,
  onAddAssistant,
  onEditAssistant,
}: AssistantsSettingsViewProps) {
  const t = useT();
  const own = useGookoIdentity();
  const [identityOpen, setIdentityOpen] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const settings = controller.snapshot?.settings;

  // What an assistant without a model of its own uses (Models → Assistants).
  const defaultModelId = settings?.assistantModel ?? settings?.model ?? models.fallback;
  const defaultModelName = useMemo(() => {
    const found = models.models.find((m) => m.id === defaultModelId);
    return found?.name ?? defaultModelId?.split("/").pop();
  }, [models.models, defaultModelId]);

  const baseModelOptions = useMemo(
    () => [
      {
        value: "",
        label: defaultModelName ? t("assistants.modelDefaultNamed", { model: defaultModelName }) : t("assistants.modelDefault"),
      },
      ...models.models.map((m) => ({ value: m.id, label: m.name, icon: m.icon })),
    ],
    [models.models, defaultModelName, t],
  );

  const optionsFor = (current?: string) =>
    current && !models.models.some((m) => m.id === current) ? [...baseModelOptions, { value: current, label: current }] : baseModelOptions;

  const mainModel = settings?.mainModel ?? "";
  const mainModelOptions = optionsFor(mainModel || undefined);

  const saveMainModel = (nextModel: string) => {
    setSavingId("main");
    void controller.enqueuePatch(() => controller.patchServer({ mainModel: nextModel })).finally(() => setSavingId((cur) => (cur === "main" ? null : cur)));
  };

  const saveSpecialistModel = async (assistant: AssistantInfo, nextModel: string) => {
    if (savingId === assistant.id) return;
    setSavingId(assistant.id);
    try {
      await client.request("save_assistant", {
        id: assistant.id,
        name: assistant.name,
        description: assistant.description,
        soul: assistant.soul,
        model: nextModel,
      });
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSavingId((cur) => (cur === assistant.id ? null : cur));
    }
  };

  return (
    <>
      <SettingsPageHeader title={t("assistants.title")} description={t("assistants.subtitle")} />

      <SettingsSectionHeader title={t("assistants.mainSection")} first />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("assistants.mainSection")}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.rowMain)}>
            <AssistantAvatar size={32} />
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>
                {own.name} <StatusText dot={false}>{t("assistants.mainBadge")}</StatusText>
              </b>
              <small {...stylex.props(settingsStyles.labelDesc)}>{t("assistants.mainDesc")}</small>
            </span>
          </span>
          <span {...stylex.props(styles.rowActions)}>
            <Button size="sm" variant="secondary" onClick={() => onOpenConversation(homeIdOf(client.conversations))}>
              {t("assistants.openChat")}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setIdentityOpen(true)}>
              {t("gookoIdentity.edit")}
            </Button>
          </span>
        </div>
        <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("assistants.model")}</b>
          </span>
          <Select
            xstyle={settingsStyles.selectModel}
            aria-label={`${own.name} ${t("assistants.model")}`}
            value={mainModel}
            disabled={controller.loading || savingId === "main" || models.models.length === 0}
            options={mainModelOptions}
            onChange={saveMainModel}
          />
        </div>
      </section>

      <SettingsSectionHeader
        title={t("assistants.specialistsSection")}
        action={
          assistants.length > 0 ? (
            <Button size="sm" variant="secondary" onClick={onAddAssistant}>
              {t("assistants.add")}
            </Button>
          ) : undefined
        }
      />

      {assistants.length === 0 && (
        <EmptyState
          icon={IconRobot2}
          title={t("assistants.empty")}
          text={t("assistants.emptyHint")}
          xstyle={settingsStyles.empty}
          action={
            <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} size={14} />} onClick={onAddAssistant}>
              {t("assistants.add")}
            </Button>
          }
        />
      )}

      {assistants.map((a) => (
        <section key={a.id} {...stylex.props(settingsStyles.card)} aria-label={a.name}>
          <div {...stylex.props(settingsStyles.row)}>
            <span {...stylex.props(settingsStyles.rowMain)}>
              <SpecialistAvatar id={a.id} name={a.name} avatar={a.avatar} size={32} />
              <span {...stylex.props(settingsStyles.label)}>
                <b {...stylex.props(settingsStyles.labelTitle)}>{a.name}</b>
                {a.description ? <small {...stylex.props(settingsStyles.labelDesc)}>{a.description}</small> : null}
              </span>
            </span>
            <span {...stylex.props(styles.rowActions)}>
              <Button size="sm" variant="secondary" onClick={() => onOpenConversation(a.conversationId)}>
                {t("assistants.openChat")}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => onEditAssistant(a.id)}>
                {t("assistants.edit")}
              </Button>
            </span>
          </div>
          <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t("assistants.model")}</b>
            </span>
            <Select
              xstyle={settingsStyles.selectModel}
              aria-label={`${a.name} ${t("assistants.model")}`}
              value={a.model ?? ""}
              disabled={savingId === a.id || models.models.length === 0}
              options={optionsFor(a.model)}
              onChange={(val) => void saveSpecialistModel(a, val)}
            />
          </div>
        </section>
      ))}
      <GookoIdentityDialog client={client} open={identityOpen} onOpenChange={setIdentityOpen} />
    </>
  );
}

const styles = stylex.create({
  rowActions: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
});
