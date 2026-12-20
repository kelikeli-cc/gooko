// Settings → General → Host: whether the host Mac may sleep and the HTTP proxy, with which other traffic takes the
// proxy folded under Advanced. Host-wide: the owner's to change, everyone's to see.
import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { type GookoClient, type KeepAwakeMode, useClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { ProxyScopeRow, ProxySettingRow } from "./ProxySettingRow.tsx";
import { automationQuery, errorText, useAutomationAction } from "./queries.ts";
import { SettingsFold } from "./SettingsFold.tsx";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { proxyScopeVisible } from "./settingsRules.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export function HostSettingsSection({ client, controller }: { client: GookoClient; controller: SettingsSnapshotController }) {
  const t = useT();
  const { snapshot, loading, applySnapshot, showToast } = controller;
  const { data: status } = useQuery(automationQuery(client));
  const save = useAutomationAction<{ keepAwake: KeepAwakeMode }>(client, "save_automation_settings");
  const saving = save.isPending;
  const owner = useClient(client, () => client.selfInfo?.user.role !== "member");

  // Without the status there is nothing to show for it; the proxy row stands alone then.
  const updateKeepAwake = (mode: KeepAwakeMode) => save.mutate({ keepAwake: mode }, { onError: (err) => client.showError(errorText(err)) });
  const keepAwake = status?.host?.keepAwake;
  const keepAwakeSubtitle =
    keepAwake?.mode === "running" && keepAwake.active
      ? `${t("automation.keepAwakeHint")} · ${t("automation.keepAwakeActiveNow")}`
      : t("automation.keepAwakeHint");

  return (
    <>
      <SettingsSectionHeader title={t("automation.hostSection")} description={!owner ? t("settings.ownerManaged") : undefined} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("automation.hostSection")}>
        {keepAwake && (
          <div {...stylex.props(settingsStyles.row)}>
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
        {snapshot ? (
          <ProxySettingRow client={client} owner={owner} snapshot={snapshot} applySnapshot={applySnapshot} showToast={showToast} first={!keepAwake} />
        ) : (
          loading && (
            // Holds the proxy row's place, so the rows under it stay put when the snapshot lands.
            <Loading label={t("chat.loading")} xstyle={[settingsStyles.row, keepAwake && settingsStyles.rowDivider]}>
              <span {...stylex.props(settingsStyles.label)}>
                <Skeleton width={96} height={12} line />
                <Skeleton width={212} height={10} line />
              </span>
              <Skeleton width={160} height={28} radius={7} />
            </Loading>
          )
        )}
      </section>
      {snapshot && proxyScopeVisible(owner, snapshot.httpProxy) && (
        // Open when the choice is already the less common one, so what is in effect is in sight.
        <SettingsFold title={t("settings.advanced")} defaultOpen={snapshot.settings.httpProxyScope === "all"}>
          <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.advanced")}>
            <ProxyScopeRow client={client} snapshot={snapshot} applySnapshot={applySnapshot} showToast={showToast} />
          </section>
        </SettingsFold>
      )}
    </>
  );
}
