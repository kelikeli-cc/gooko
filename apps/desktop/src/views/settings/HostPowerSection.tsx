// Settings → Host & devices: the host Mac itself – who it is, screen sharing to it, and whether it may sleep.
import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconImac, IconSquareArrowTopRight } from "@/icons/central";
import { type GookoClient, type KeepAwakeMode, useClient } from "../../client.ts";
import { friendlyDeviceName } from "../../deviceName.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { automationQuery, errorText, useAutomationAction } from "./queries.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";

export function HostPowerSection({ client }: { client: GookoClient }) {
  const t = useT();
  const { data: status, isPending: loading } = useQuery(automationQuery(client));
  const save = useAutomationAction<{ keepAwake: KeepAwakeMode }>(client, "save_automation_settings");
  const saving = save.isPending;
  const isLocal = useClient(client, () => client.isLocal);
  const serverHost = useClient(client, () => client.serverHost);
  const hostInfo = useClient(client, () => client.hostInfo);
  const owner = useClient(client, () => client.selfInfo?.user.role !== "member");

  // Without the status the card still names the host; keeping it awake waits for the next visit.
  const updateKeepAwake = (mode: KeepAwakeMode) => save.mutate({ keepAwake: mode }, { onError: (err) => client.showError(errorText(err)) });

  const hostName = friendlyDeviceName(status?.host?.name || hostInfo?.name || serverHost || "") || "Mac";
  const hostMeta = isLocal
    ? t("automation.hostLocalHint")
    : serverHost && serverHost !== hostName
      ? `${t("automation.hostRemoteShort")} · ${serverHost}`
      : t("automation.hostRemoteShort");
  const keepAwake = status?.host?.keepAwake;
  const keepAwakeSubtitle =
    keepAwake?.mode === "running" && keepAwake.active
      ? `${t("automation.keepAwakeHint")} · ${t("automation.keepAwakeActiveNow")}`
      : t("automation.keepAwakeHint");

  return (
    <>
      <SettingsSectionHeader title={t("automation.hostSection")} description={!owner ? t("settings.ownerManaged") : undefined} />
      {loading ? (
        <CardSkeleton rows={2} variant="toggle" label={t("chat.loading")} />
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

          {keepAwake && (
            <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
              <span {...stylex.props(settingsStyles.label)}>
                <b {...stylex.props(settingsStyles.labelTitle)}>{t("automation.keepAwakeTitle")}</b>
                <small {...stylex.props(settingsStyles.labelDesc)}>{keepAwakeSubtitle}</small>
              </span>
              <span {...stylex.props(settingsStyles.control)}>
                <SegmentedControl<KeepAwakeMode>
                  variant="tray"
                  size="sm"
                  aria-label={t("automation.keepAwakeTitle")}
                  disabled={saving || !keepAwake.supported || !owner}
                  value={keepAwake.mode}
                  onChange={(mode) => {
                    if (!saving && keepAwake.supported) updateKeepAwake(mode);
                  }}
                  options={[
                    { value: "off", label: t("automation.keepAwakeOff") },
                    { value: "running", label: t("automation.keepAwakeRunning") },
                    { value: "always", label: t("automation.keepAwakeAlways") },
                  ]}
                />
              </span>
            </div>
          )}
        </section>
      )}
    </>
  );
}
