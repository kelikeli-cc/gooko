// The saved secrets every session of a project may use without a prompt: the person's own grant (src/vault/secrets.ts),
// kept with their secrets on the server, never in project.json.

import * as stylex from "@stylexjs/stylex";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu } from "@/components/ui/Menu";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconKey1, IconTrashCan } from "@/icons/central";
import { colors, fontSize, lineHeight, typography } from "@/theme/tokens.stylex";
import { SettingsSectionHeader } from "@/views/settings/SettingsHeader";
import { settingsStyles } from "@/views/settings/settings.styles";
import type { GookoClient, SecretsSnapshot } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { ago } from "../../time.ts";
import { errorText, settingsKeys } from "../settings/queries.ts";

export function ProjectSecretsSection({ client, projectId }: { client: GookoClient; projectId: string }) {
  const t = useT();
  const queryClient = useQueryClient();
  const secretsQuery = useQuery({ queryKey: settingsKeys.secrets, queryFn: () => client.listSecrets() });
  const saved = secretsQuery.data?.permanent ?? [];
  const granted = saved.filter((s) => s.projects?.includes(projectId));
  // One change at a time, each from the server's list as it is now (ticks in the open menu come quickly, another
  // device or a card may have changed it): the request replaces the whole list.
  const chain = useRef<Promise<unknown>>(Promise.resolve());

  const toggle = (name: string, on?: boolean) => {
    chain.current = chain.current.then(async () => {
      try {
        const fresh = await client.listSecrets();
        const names = fresh.permanent.filter((s) => s.projects?.includes(projectId)).map((s) => s.name);
        const want = on ?? !names.includes(name);
        const next = want ? [...new Set([...names, name])] : names.filter((n) => n !== name);
        const res = await client.request("set_project_secrets", { id: projectId, names: next });
        queryClient.setQueryData(settingsKeys.secrets, res.snapshot);
        void queryClient.cancelQueries({ queryKey: settingsKeys.secrets });
      } catch (reason) {
        toast.error(errorText(reason));
      }
    });
  };

  return (
    <>
      <SettingsSectionHeader
        title={t("project.secrets")}
        description={t("project.secretsSub")}
        action={
          <DropdownMenu
            aria-label={t("project.secretsPick")}
            align="end"
            items={saved.map((secret) => ({
              label: secret.name,
              ...(secret.label ? { description: secret.label } : {}),
              type: "checkbox" as const,
              checked: granted.some((g) => g.name === secret.name),
              keepOpen: true,
              onSelect: () => toggle(secret.name),
            }))}
            empty={t("project.secretsNoSaved")}
            trigger={({ triggerProps }) => (
              <Button size="sm" variant="secondary" icon={<Icon icon={IconKey1} />} {...triggerProps}>
                {t("project.secretsPick")}
              </Button>
            )}
          />
        }
      />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("project.secrets")}>
        {secretsQuery.isError || granted.length === 0 ? (
          <div {...stylex.props(settingsStyles.row)}>
            <span {...stylex.props(settingsStyles.mutedVal)}>{secretsQuery.isError ? errorText(secretsQuery.error) : t("project.secretsEmpty")}</span>
          </div>
        ) : (
          granted.map((secret, index) => (
            <div key={secret.name} {...stylex.props(settingsStyles.row, index > 0 && settingsStyles.rowDivider)}>
              <span {...stylex.props(settingsStyles.rowMain)}>
                <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                  <Icon icon={IconKey1} />
                </span>
                <span {...stylex.props(settingsStyles.label)}>
                  <b {...stylex.props(settingsStyles.labelTitle)}>
                    <code {...stylex.props(styles.codeName)}>{secret.name}</code>
                    {secret.label && <span {...stylex.props(styles.itemLabel)}>{secret.label}</span>}
                  </b>
                  <small {...stylex.props(settingsStyles.labelDesc)}>
                    {secret.lastUsedAt ? t("secrets.lastUsedAt", { time: ago(secret.lastUsedAt) }) : t("project.secretsNeverUsed")}
                  </small>
                </span>
              </span>
              <span {...stylex.props(settingsStyles.control)}>
                <Tooltip content={t("project.secretsRemove")} side="bottom">
                  <IconButton icon={IconTrashCan} size="sm" label={t("project.secretsRemove")} title="" onClick={() => toggle(secret.name, false)} />
                </Tooltip>
              </span>
            </div>
          ))
        )}
      </section>
    </>
  );
}

const styles = stylex.create({
  codeName: {
    fontFamily: typography.mono,
    fontSize: fontSize.code,
    lineHeight: lineHeight.code,
    fontWeight: 500,
    color: colors.strong,
  },
  itemLabel: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 400,
    color: colors.text,
  },
});
