// Settings -> Assistants: what all assistants start from, the person's own Gooko and the others. Each is changed in the
// panel beside its chat, and may be given another model in the chat itself.

import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { ContextMenu } from "@/components/ui/Menu";
import { IconBubble3, IconChevronRightMedium, IconPlusLarge, IconSettingsGear2 } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import type { AssistantInfo, GookoClient } from "../client.ts";
import { useGookoIdentity } from "../components/GookoIdentity.tsx";
import { AssistantAvatar, SpecialistAvatar } from "../components/StatusMark.tsx";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import type { ModelChoices } from "../models.ts";
import { homeIdOf } from "../navigation.ts";
import { SettingsPageHeader } from "./settings/SettingsHeader.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";

export interface AssistantsSettingsViewProps {
  client: GookoClient;
  assistants: readonly AssistantInfo[];
  models: ModelChoices;
  onAddAssistant: () => void;
  onOpenConversation: (id: string) => void;
  /** With its conversation. */
  onEditAssistant: (conversationId: string) => void;
  /** To where the default model is chosen. */
  onOpenModels: () => void;
}

export function AssistantsSettingsView({
  client,
  assistants,
  models,
  onAddAssistant,
  onOpenConversation,
  onEditAssistant,
  onOpenModels,
}: AssistantsSettingsViewProps) {
  const t = useT();
  const own = useGookoIdentity();
  const byDefault = models.assistantFallback ?? models.fallback;
  const defaultName = models.models.find((m) => m.id === byDefault)?.name ?? byDefault?.split("/").pop();
  const row = (conversationId: string, name: string, avatar: ReactNode, desc: string | undefined, main?: boolean) => (
    <ContextMenu
      key={conversationId}
      aria-label={name}
      items={[
        { label: t("assistants.openChat"), icon: IconBubble3, onSelect: () => onOpenConversation(conversationId) },
        { label: t("assistants.edit"), icon: IconSettingsGear2, onSelect: () => onEditAssistant(conversationId) },
      ]}
    >
      <button
        type="button"
        {...stylex.props(settingsStyles.row, !main && settingsStyles.rowDivider, settingsStyles.rowBtn)}
        onClick={() => onEditAssistant(conversationId)}
      >
        <span {...stylex.props(settingsStyles.rowMain)}>
          {avatar}
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>
              {name}
              {main && <StatusText dot={false}>{t("assistants.mainBadge")}</StatusText>}
            </b>
            {desc && <small {...stylex.props(settingsStyles.labelDesc)}>{desc}</small>}
          </span>
        </span>
        <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(settingsStyles.rowChevron).className} />
      </button>
    </ContextMenu>
  );
  return (
    <>
      <SettingsPageHeader
        title={t("assistants.title")}
        description={t("assistants.subtitle")}
        action={
          <Button size="sm" variant="primary" icon={<Icon icon={IconPlusLarge} />} onClick={onAddAssistant}>
            {t("assistants.add")}
          </Button>
        }
      />

      <section {...stylex.props(settingsStyles.card, settingsStyles.headFirst)} aria-label={t("assistants.title")}>
        {row(homeIdOf(client.conversations), own.name, <AssistantAvatar size={32} />, t("assistants.mainDesc"), true)}
        {assistants.map((a) => row(a.conversationId, a.name, <SpecialistAvatar id={a.id} name={a.name} avatar={a.avatar} size={32} />, a.description))}
      </section>

      <section {...stylex.props(settingsStyles.card, settingsStyles.headFirst)} aria-label={t("setup.modelDefault")}>
        <button type="button" {...stylex.props(settingsStyles.row, settingsStyles.rowBtn)} onClick={onOpenModels}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("setup.modelDefault")}</b>
            <small {...stylex.props(settingsStyles.labelDesc)}>{t("settings.assistantDefaultHint")}</small>
          </span>
          <span {...stylex.props(settingsStyles.control, styles.value)}>
            {defaultName}
            <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(settingsStyles.rowChevron).className} />
          </span>
        </button>
      </section>
    </>
  );
}

const styles = stylex.create({
  value: { color: colors.muted },
});
