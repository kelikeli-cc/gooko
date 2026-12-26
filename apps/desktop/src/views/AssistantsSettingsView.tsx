// Settings -> Assistants: what all assistants start from, the person's own Gooko and the others. Each is changed in the
// panel beside its chat, and may be given another model in the chat itself.

import * as stylex from "@stylexjs/stylex";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconChevronRightMedium, IconPlusLarge, IconRobot2 } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import type { AssistantInfo, GookoClient } from "../client.ts";
import { useGookoIdentity } from "../components/GookoIdentity.tsx";
import { AssistantAvatar, SpecialistAvatar } from "../components/StatusMark.tsx";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import type { ModelChoices } from "../models.ts";
import { homeIdOf } from "../navigation.ts";
import { SettingsPageHeader, SettingsSectionHeader } from "./settings/SettingsHeader.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";

export interface AssistantsSettingsViewProps {
  client: GookoClient;
  assistants: readonly AssistantInfo[];
  models: ModelChoices;
  onAddAssistant: () => void;
  /** With its conversation. */
  onEditAssistant: (conversationId: string) => void;
  /** To where the default model is chosen. */
  onOpenModels: () => void;
}

export function AssistantsSettingsView({ client, assistants, models, onAddAssistant, onEditAssistant, onOpenModels }: AssistantsSettingsViewProps) {
  const t = useT();
  const own = useGookoIdentity();
  const byDefault = models.assistantFallback ?? models.fallback;
  const defaultName = models.models.find((m) => m.id === byDefault)?.name ?? byDefault?.split("/").pop();
  return (
    <>
      <SettingsPageHeader title={t("assistants.title")} description={t("assistants.subtitle")} />

      <SettingsSectionHeader title={t("assistants.defaultsSection")} first />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("assistants.defaultsSection")}>
        <button type="button" {...stylex.props(settingsStyles.row, settingsStyles.rowBtn)} onClick={onOpenModels}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("setup.modelDefault")}</b>
            <small {...stylex.props(settingsStyles.labelDesc)}>{t("settings.assistantDefaultHint")}</small>
          </span>
          <span {...stylex.props(styles.rowActions, styles.value)}>
            {defaultName}
            <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(settingsStyles.rowChevron).className} />
          </span>
        </button>
      </section>

      <SettingsSectionHeader title={t("assistants.mainSection")} />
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
            <Button size="sm" variant="secondary" onClick={() => onEditAssistant(homeIdOf(client.conversations))}>
              {t("assistants.edit")}
            </Button>
          </span>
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
            <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} />} onClick={onAddAssistant}>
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
              <Button size="sm" variant="secondary" onClick={() => onEditAssistant(a.conversationId)}>
                {t("assistants.edit")}
              </Button>
            </span>
          </div>
        </section>
      ))}
    </>
  );
}

const styles = stylex.create({
  value: { color: colors.muted },
  rowActions: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
});
