// Settings → Devices: the host Mac itself – who it is, and screen sharing to it when it is another Mac.
import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconImac, IconSquareArrowTopRight } from "@/icons/central";
import { type GookoClient, useClient } from "../../client.ts";
import { friendlyDeviceName } from "../../deviceName.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { automationQuery } from "./queries.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";

export function HostSection({ client }: { client: GookoClient }) {
  const t = useT();
  const { data: status, isPending: loading } = useQuery(automationQuery(client));
  const isLocal = useClient(client, () => client.isLocal);
  const serverHost = useClient(client, () => client.serverHost);
  const hostInfo = useClient(client, () => client.hostInfo);

  const hostName = friendlyDeviceName(status?.host?.name || hostInfo?.name || serverHost || "") || "Mac";
  const hostMeta = isLocal
    ? t("automation.hostLocalHint")
    : serverHost && serverHost !== hostName
      ? `${t("automation.hostRemoteShort")} · ${serverHost}`
      : t("automation.hostRemoteShort");

  return (
    <>
      <SettingsSectionHeader title={t("automation.hostSection")} />
      {loading ? (
        <CardSkeleton rows={1} variant="toggle" label={t("chat.loading")} />
      ) : (
        <section {...stylex.props(settingsStyles.card)} aria-label={t("automation.hostSection")}>
          <div {...stylex.props(settingsStyles.row)}>
            <span {...stylex.props(settingsStyles.rowMain)}>
              <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                <Icon icon={IconImac} size={15} />
              </span>
              <span {...stylex.props(settingsStyles.label)}>
                <b {...stylex.props(settingsStyles.labelTitle)}>{hostName}</b>
                <small {...stylex.props(settingsStyles.labelDesc)}>{hostMeta}</small>
              </span>
            </span>
            {!isLocal && (
              <span {...stylex.props(settingsStyles.control)}>
                <Tooltip content={t("automation.screenSharingHint")} side="top">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Icon icon={IconSquareArrowTopRight} size={14} />}
                    onClick={() => void client.openScreenSharing()}
                  >
                    {t("automation.screenSharing")}
                  </Button>
                </Tooltip>
              </span>
            )}
          </div>
        </section>
      )}
    </>
  );
}
