// Settings → Computer & devices → Host: the host Mac itself (identity, live connection status, network access for other
// devices, remote screen sharing, sleep prevention, and HTTP proxy). Host-wide settings are the owner's to change,
// everyone's to see.
import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { AlertDialog } from "@/components/ui/Dialog";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconImac, IconSquareArrowTopRight } from "@/icons/central";
import type { RpcParams } from "../../../../../src/shared/rpc-contracts.ts";
import { type ConnectionStatus, type GookoClient, type KeepAwakeMode, useClient } from "../../client.ts";
import { friendlyDeviceName } from "../../deviceName.ts";
import { connectionStatusKey, connectionTone } from "../../format.ts";
import { useHostPlace } from "../../hostPlace.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { ProxySettingRow } from "./ProxySettingRow.tsx";
import { automationQuery, errorText, useAutomationAction } from "./queries.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { listenOnNetworkRow } from "./settingsRules.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export function HostSection({ client, status, controller }: { client: GookoClient; status: ConnectionStatus; controller: SettingsSnapshotController }) {
  const t = useT();
  const { snapshot, loading: settingsLoading, applySnapshot, enqueuePatch, patchServer, showToast } = controller;
  const connected = status === "connected";
  const automationQueryState = useQuery({ ...automationQuery(client), enabled: connected });
  const automation = automationQueryState.data;
  const hostLoading = connected && automationQueryState.isPending && automationQueryState.isFetching;
  const save = useAutomationAction((params: RpcParams<"automation.update">) => client.request("automation.update", params));
  const saving = save.isPending;

  const { isLocal, host, screenSharing } = useHostPlace(client);
  const serverHost = useClient(client, () => client.serverHost);
  const hostInfo = useClient(client, () => client.hostInfo);
  const owner = useClient(client, () => client.selfInfo?.user.role !== "member");

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const listen = listenOnNetworkRow(owner, snapshot);
  const [listenPicked, setListenPicked] = useState<boolean>();
  const [listenOffOpen, setListenOffOpen] = useState(false);
  const saveListen = async (next: boolean) => {
    setListenPicked(next);
    try {
      await enqueuePatch(() => patchServer({ listenOnNetwork: next }));
    } finally {
      if (mountedRef.current) setListenPicked(undefined);
    }
  };

  const hostName = friendlyDeviceName(automation?.host?.name || hostInfo?.name || serverHost || "") || host;
  const hostMeta = isLocal
    ? t("automation.hostLocalHint")
    : serverHost && serverHost !== hostName
      ? `${t("automation.hostRemoteShort")} · ${serverHost}`
      : t("automation.hostRemoteShort");

  const keepAwake = automation?.host?.keepAwake;
  const updateKeepAwake = (mode: KeepAwakeMode) => save.mutate({ keepAwake: mode }, { onError: (err) => client.showError(errorText(err)) });
  const keepAwakeLive = keepAwake?.mode === "running" && keepAwake.active;
  const pendingListenAndProxy = !snapshot && settingsLoading;
  const pendingKeepAwake = !keepAwake && hostLoading;
  const showPendingRows = pendingListenAndProxy || pendingKeepAwake;

  const title = isLocal ? t("automation.hostSection") : t("automation.hostSectionRemote");

  return (
    <>
      <SettingsSectionHeader title={title} description={!owner ? t("settings.ownerManaged") : undefined} first />
      <section {...stylex.props(settingsStyles.card)} aria-label={title}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.rowMain)}>
            <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
              <Icon icon={IconImac} />
            </span>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>
                {hostName}
                {connected ? (
                  <StatusText tone="ok">{t(connectionStatusKey(status))}</StatusText>
                ) : (
                  <Badge size="md" dot tone={connectionTone(status)}>
                    {t(connectionStatusKey(status))}
                  </Badge>
                )}
              </b>
              <small {...stylex.props(settingsStyles.labelDesc)}>{hostMeta}</small>
            </span>
          </span>
          {screenSharing && (
            <span {...stylex.props(settingsStyles.control)}>
              <Tooltip content={t("automation.screenSharingHint", { host })} side="top">
                <Button size="sm" variant="secondary" icon={<Icon icon={IconSquareArrowTopRight} />} onClick={() => void client.openScreenSharing()}>
                  {t("automation.screenSharing")}
                </Button>
              </Tooltip>
            </span>
          )}
        </div>

        {listen && (
          <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t("devices.listenTitle")}</b>
              <small {...stylex.props(settingsStyles.labelDesc)}>
                {listen.fromEnv
                  ? t("devices.listenFromEnv")
                  : isLocal
                    ? t(owner ? "devices.listenHint" : "devices.listenHintMember")
                    : t("devices.listenHintRemote", { host })}
              </small>
            </span>
            <span {...stylex.props(settingsStyles.control)}>
              <Switch
                aria-label={t("devices.listenTitle")}
                checked={listenPicked ?? listen.checked}
                disabled={!connected || listen.disabled || listenPicked !== undefined}
                // From another computer this may end its own connection, with no way back from here.
                onCheckedChange={(next) => (next || isLocal ? void saveListen(next) : setListenOffOpen(true))}
              />
            </span>
          </div>
        )}

        {/* A server that cannot be kept awake (no Mac) is one that does not go to sleep: nothing to choose. */}
        {keepAwake?.supported && (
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
                disabled={!connected || saving || !owner}
                value={keepAwake.mode}
                onChange={(mode) => {
                  if (connected && owner && !saving) updateKeepAwake(mode);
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

        {snapshot && (
          <ProxySettingRow
            client={client}
            owner={owner}
            disabled={!connected}
            snapshot={snapshot}
            applySnapshot={applySnapshot}
            enqueuePatch={enqueuePatch}
            showToast={showToast}
          />
        )}

        {showPendingRows && (
          <Loading label={t("chat.loading")}>
            {pendingListenAndProxy && (
              <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
                <span {...stylex.props(settingsStyles.label)}>
                  <Skeleton width={144} height={12} line={20} />
                  <Skeleton width={248} height={10} line={16} />
                </span>
                <Skeleton width={32} height={18} radius={9} />
              </div>
            )}
            {pendingKeepAwake && (
              <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
                <span {...stylex.props(settingsStyles.label)}>
                  <Skeleton width={108} height={12} line={20} />
                  <Skeleton width={236} height={10} line={16} />
                </span>
                <Skeleton width={168} height={24} radius={6} />
              </div>
            )}
            {pendingListenAndProxy && (
              <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
                <span {...stylex.props(settingsStyles.label)}>
                  <Skeleton width={96} height={12} line={20} />
                  <Skeleton width={212} height={10} line={16} />
                </span>
                <Skeleton width={160} height={24} radius={6} />
              </div>
            )}
          </Loading>
        )}
      </section>
      <AlertDialog
        open={listenOffOpen}
        onOpenChange={setListenOffOpen}
        title={t("devices.listenOffTitle")}
        description={t("devices.listenOffRemote", { host })}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("devices.listenOffConfirm")}
        danger
        onConfirm={() => {
          setListenOffOpen(false);
          void saveListen(false);
        }}
      />
    </>
  );
}
