// Settings → Host & devices → Host: the host Mac itself (identity, remote screen sharing, sleep prevention, and HTTP
// proxy). Host-wide settings are the owner's to change, everyone's to see.
import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconImac, IconSquareArrowTopRight } from "@/icons/central";
import { type GookoClient, type KeepAwakeMode, useClient } from "../../client.ts";
import { friendlyDeviceName } from "../../deviceName.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { ProxySettingRow } from "./ProxySettingRow.tsx";
import { automationQuery, errorText, useAutomationAction } from "./queries.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export function HostSection({ client, controller }: { client: GookoClient; controller: SettingsSnapshotController }) {
  const t = useT();
  const { snapshot, loading: settingsLoading, applySnapshot, showToast } = controller;
  const { data: status, isPending: hostLoading } = useQuery(automationQuery(client));
  const save = useAutomationAction<{ keepAwake: KeepAwakeMode }>(client, "save_automation_settings");
  const saving = save.isPending;

  const isLocal = useClient(client, () => client.isLocal);
  const serverHost = useClient(client, () => client.serverHost);
  const hostInfo = useClient(client, () => client.hostInfo);
  const owner = useClient(client, () => client.selfInfo?.user.role !== "member");

  const hostName = friendlyDeviceName(status?.host?.name || hostInfo?.name || serverHost || "") || "Mac";
  const hostMeta = isLocal
    ? t("automation.hostLocalHint")
    : serverHost && serverHost !== hostName
      ? `${t("automation.hostRemoteShort")} · ${serverHost}`
      : t("automation.hostRemoteShort");

  const keepAwake = status?.host?.keepAwake;
  const updateKeepAwake = (mode: KeepAwakeMode) => save.mutate({ keepAwake: mode }, { onError: (err) => client.showError(errorText(err)) });
  const keepAwakeLive = keepAwake?.mode === "running" && keepAwake.active;

  return (
    <>
      <SettingsSectionHeader title={t("automation.hostSection")} description={!owner ? t("settings.ownerManaged") : undefined} />
      {hostLoading && !snapshot ? (
        <CardSkeleton rows={3} label={t("chat.loading")} />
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

          {keepAwake ? (
            <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
              <span {...stylex.props(settingsStyles.label)}>
                <b {...stylex.props(settingsStyles.labelTitle)}>
                  {t("automation.keepAwakeTitle")}
                  {keepAwakeLive && <StatusText tone="ok">{t("automation.keepAwakeActiveNow")}</StatusText>}
                </b>
                <small {...stylex.props(settingsStyles.labelDesc)}>{t("automation.keepAwakeHint")}</small>
              </span>
              <span {...stylex.props(settingsStyles.control)}>
                <SegmentedControl<KeepAwakeMode>
                  variant="tray"
                  size="sm"
                  aria-label={t("automation.keepAwakeTitle")}
                  disabled={saving || !keepAwake.supported || !owner}
                  value={keepAwake.mode}
                  onChange={(mode) => {
                    if (owner && !saving && keepAwake.supported) updateKeepAwake(mode);
                  }}
                  options={[
                    { value: "off", label: t("automation.keepAwakeOff") },
                    { value: "running", label: t("automation.keepAwakeRunning") },
                    { value: "always", label: t("automation.keepAwakeAlways") },
                  ]}
                />
              </span>
            </div>
          ) : (
            hostLoading && (
              <Loading label={t("chat.loading")} xstyle={[settingsStyles.row, settingsStyles.rowDivider]}>
                <span {...stylex.props(settingsStyles.label)}>
                  <Skeleton width={108} height={12} line />
                  <Skeleton width={236} height={10} line />
                </span>
                <Skeleton width={168} height={24} radius={6} />
              </Loading>
            )
          )}

          {snapshot ? (
            <ProxySettingRow client={client} owner={owner} snapshot={snapshot} applySnapshot={applySnapshot} showToast={showToast} />
          ) : (
            settingsLoading && (
              <Loading label={t("chat.loading")} xstyle={[settingsStyles.row, settingsStyles.rowDivider]}>
                <span {...stylex.props(settingsStyles.label)}>
                  <Skeleton width={96} height={12} line />
                  <Skeleton width={212} height={10} line />
                </span>
                <Skeleton width={160} height={24} radius={6} />
              </Loading>
            )
          )}
        </section>
      )}
    </>
  );
}
