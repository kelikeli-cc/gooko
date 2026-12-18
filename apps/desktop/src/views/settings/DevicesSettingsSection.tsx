// Devices settings section: owns live presence/device client subscriptions, public URLs, pairing, revoke, and disconnect.

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { AlertDialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import {
  IconArrowBoxLeft,
  IconChainLink1,
  IconCrossMedium,
  IconGlobe2,
  IconImac,
  IconMacbook,
  IconPencil,
  IconPhone,
  IconPlusLarge,
  IconQrCode,
} from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { type ConnectionStatus, type GookoClient, useClient } from "../../client.ts";
import { PairDeviceDialog } from "../../components/PairDeviceDialog.tsx";
import { friendlyDeviceName } from "../../deviceName.ts";
import { connectionStatusKey } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { ago, shortDate } from "../../time.ts";
import { HostPowerSection } from "./HostPowerSection.tsx";
import { ProxySettingRow } from "./ProxySettingRow.tsx";
import { settingsKeys } from "./queries.ts";
import { SettingsPageHeader, SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import type { DeviceInfo, SettingsSnapshot } from "./types.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export interface DevicesSettingsSectionProps {
  client: GookoClient;
  status: ConnectionStatus;
  controller: SettingsSnapshotController;
  loadError: ReactNode;
}

export function DevicesSettingsSection({ client, status, controller, loadError }: DevicesSettingsSectionProps) {
  const owner = client.selfInfo?.user.role !== "member";
  const t = useT();
  const isLocal = useClient(client, () => client.isLocal);
  const connection = useClient(client, () => client.connection);
  const selfInfo = useClient(client, () => client.selfInfo);
  const onlineDevices = useClient(client, () => client.onlineDevices);

  const { snapshot, snapshotRef, loading, setError, applySnapshot, updateDevices, enqueuePatch, patchServer, showToast } = controller;
  const settings = snapshot?.settings;
  const devices = snapshot?.devices ?? [];

  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokingBusy, setRevokingBusy] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renamingName, setRenamingName] = useState("");
  const [renamingBusy, setRenamingBusy] = useState(false);
  const [pairDialogOpen, setPairDialogOpen] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [removeLocalOpen, setRemoveLocalOpen] = useState(false);
  const [repairOpen, setRepairOpen] = useState(false);
  /** The server here was set up by this app (not from a checkout): the owner can remove it. */
  // The rows show from the last visit's answer; their actions wait for this visit's.
  const installQuery = useQuery({
    queryKey: settingsKeys.localInstall,
    queryFn: async () => (await client.localStatus())?.install === "app",
    enabled: isLocal && owner,
  });
  const appInstalled = isLocal && owner && installQuery.data === true;
  const installChecked = installQuery.isFetchedAfterMount && installQuery.isSuccess && !installQuery.isFetching;
  const [addingPublicUrl, setAddingPublicUrl] = useState(false);
  const [addingPublicUrlBusy, setAddingPublicUrlBusy] = useState(false);
  const [newPublicUrl, setNewPublicUrl] = useState("");
  const [publicUrlError, setPublicUrlError] = useState("");
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // A device coming or going changes its row (how it connected, when it was last active): reload the list then.
  const onlineKey = onlineDevices
    .map((d) => d.deviceId)
    .sort()
    .join(",");
  const lastOnlineKey = useRef(onlineKey);
  useEffect(() => {
    if (onlineKey === lastOnlineKey.current) return;
    lastOnlineKey.current = onlineKey;
    if (!snapshotRef.current) return;
    void client
      .request<SettingsSnapshot>("get_settings")
      .then((snap) => mountedRef.current && updateDevices(snap.devices))
      .catch(() => undefined);
  }, [client, onlineKey, snapshotRef, updateDevices]);

  const addPublicUrl = async (e: FormEvent) => {
    e.preventDefault();
    if (addingPublicUrlBusy || !snapshotRef.current?.settings) return;
    const trimmed = newPublicUrl.trim();
    if (!trimmed) return;
    setPublicUrlError("");
    setAddingPublicUrlBusy(true);
    try {
      await enqueuePatch(async () => {
        const cur = snapshotRef.current?.settings;
        if (!cur) return false;
        try {
          const next = await client.request<SettingsSnapshot>("save_settings", {
            publicUrls: [...(cur.publicUrls ?? []), trimmed],
          });
          applySnapshot(next);
          if (!mountedRef.current) return true;
          setNewPublicUrl("");
          setAddingPublicUrl(false);
          return true;
        } catch (reason) {
          if (mountedRef.current) setPublicUrlError(reason instanceof Error ? reason.message : String(reason));
          return false;
        }
      });
    } finally {
      if (mountedRef.current) setAddingPublicUrlBusy(false);
    }
  };

  const [removingUrl, setRemovingUrl] = useState<string | null>(null);
  const removePublicUrl = async (target: string) => {
    if (removingUrl) return;
    setRemovingUrl(target);
    try {
      await enqueuePatch(async () => {
        const cur = snapshotRef.current?.settings;
        if (!cur) return false;
        return patchServer({ publicUrls: (cur.publicUrls ?? []).filter((u) => u !== target) });
      });
    } finally {
      if (mountedRef.current) setRemovingUrl(null);
    }
  };

  const confirmDisconnect = async () => {
    try {
      const result = await client.unpair();
      if (!mountedRef.current) return;
      if (!result.revokedOnServer && result.deviceId) {
        toast.info(t("devices.disconnectOfflineReminder", { id: result.deviceId }));
      }
    } catch (reason) {
      const raw = String(reason).replace(/^Error: (Error invoking remote method 'gooko:unpair': )?(Error: )?/, "");
      throw new Error(raw || t("error.generic"));
    }
  };

  // This device is unpaired first, while the server can still forget it; then the service goes.
  const confirmRemoveLocal = async () => {
    try {
      // Not while it updates: this device would be unpaired and the server left.
      if ((await client.localStatus())?.updating) throw new Error(t("devices.removeLocalUpdating"));
      await client.unpair();
      await client.localUninstall();
    } catch (reason) {
      const raw = String(reason).replace(/^Error: (Error invoking remote method 'gooko:\w+': )?(Error: )?/, "");
      throw new Error(raw || t("error.generic"));
    }
  };

  // Installs the app's copy again: a broken service comes back, and its PATH picks up tools installed since.
  const confirmRepair = async () => {
    try {
      if ((await client.localStatus())?.updating) throw new Error(t("devices.repairUpdating"));
      await client.localInstall();
      toast.success(t("devices.repairDone"));
    } catch (reason) {
      const raw = String(reason).replace(/^Error: (Error invoking remote method 'gooko:\w+': )?(Error: )?/, "");
      throw new Error(raw || t("error.generic"));
    }
  };

  const startRenameDevice = (device: DeviceInfo) => {
    setRevokingId(null);
    setRenamingId(device.id);
    setRenamingName(friendlyDeviceName(device.name));
  };

  const commitRenameDevice = async (device: DeviceInfo) => {
    const trimmed = renamingName.trim();
    if (!trimmed || renamingBusy) return;
    setError("");
    setRenamingBusy(true);
    try {
      const res = await client.request<{ devices: DeviceInfo[] }>("rename_device", { id: device.id, name: trimmed });
      updateDevices(res.devices);
      if (!mountedRef.current) return;
      setRenamingId(null);
      setRenamingName("");
    } catch (reason) {
      if (mountedRef.current) {
        const msg = reason instanceof Error ? reason.message : String(reason);
        setError(msg);
        // An inline row: nothing on it can say why.
        toast.error(msg);
      }
    } finally {
      if (mountedRef.current) setRenamingBusy(false);
    }
  };

  const revokeDevice = async (device: DeviceInfo) => {
    if (revokingBusy) return;
    setError("");
    setRevokingBusy(true);
    try {
      const res = await client.request<{ devices: DeviceInfo[] }>("revoke_device", { id: device.id });
      updateDevices(res.devices);
      if (!mountedRef.current) return;
      setRevokingId(null);
    } catch (reason) {
      if (mountedRef.current) {
        const msg = reason instanceof Error ? reason.message : String(reason);
        setError(msg);
        // An inline row: nothing on it can say why.
        toast.error(msg);
      }
    } finally {
      if (mountedRef.current) setRevokingBusy(false);
    }
  };

  const publicUrls = settings?.publicUrls ?? [];

  return (
    <>
      <SettingsPageHeader title={t("settings.devices")} />

      <SettingsSectionHeader title={t("settings.connectionSection")} first />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.connectionSection")}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.connectionStatus")}</b>
          </span>
          <span {...stylex.props(settingsStyles.control)}>
            <span {...stylex.props(settingsStyles.mutedVal)}>{isLocal ? t("devices.modeLocal") : t("devices.modeRemote")}</span>
            {status === "connected" ? (
              <StatusText tone="ok">{t(connectionStatusKey(status))}</StatusText>
            ) : (
              <Badge size="md" dot tone="warning">
                {t(connectionStatusKey(status))}
              </Badge>
            )}
          </span>
        </div>
        <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.serverAddress")}</b>
          </span>
          <span {...stylex.props(settingsStyles.monoVal)}>{connection?.activeUrl ?? connection?.urls?.[0] ?? "—"}</span>
        </div>
        {snapshot ? (
          <ProxySettingRow client={client} owner={owner} snapshot={snapshot} applySnapshot={applySnapshot} showToast={showToast} />
        ) : (
          loading && (
            // Holds the proxy row's place, so the rows under it stay put when the snapshot lands.
            <Loading label={t("chat.loading")} xstyle={[settingsStyles.row, settingsStyles.rowDivider]}>
              <span {...stylex.props(settingsStyles.label)}>
                <Skeleton width={96} height={12} line />
                <Skeleton width={212} height={10} line />
              </span>
              <Skeleton width={160} height={28} radius={7} />
            </Loading>
          )
        )}
        {appInstalled && (
          <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t("devices.repairTitle")}</b>
              <small {...stylex.props(settingsStyles.labelDesc)}>{t("devices.repairHint")}</small>
            </span>
            <Button size="sm" variant="secondary" disabled={!installChecked} onClick={() => setRepairOpen(true)}>
              {t("devices.repairAction")}
            </Button>
          </div>
        )}
      </section>

      <HostPowerSection client={client} />

      {/* The addresses pairing links carry: the owner's setup. */}
      {owner && (
        <>
          <SettingsSectionHeader title={t("devices.publicUrlsSection")} description={t("devices.publicUrlsSub")} />
          {loading ? (
            <CardSkeleton rows={1} label={t("chat.loading")} />
          ) : settings ? (
            <section {...stylex.props(settingsStyles.card)} aria-label={t("devices.publicUrlsSection")}>
              {publicUrls.length === 0 && !addingPublicUrl ? (
                <div {...stylex.props(settingsStyles.row)}>
                  <span {...stylex.props(settingsStyles.mutedVal)}>{t("devices.publicUrlsEmpty")}</span>
                  <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} size={14} />} onClick={() => setAddingPublicUrl(true)}>
                    {t("devices.addPublicUrl")}
                  </Button>
                </div>
              ) : (
                <>
                  {publicUrls.map((url, i) => (
                    <div key={url} {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider)}>
                      <span {...stylex.props(settingsStyles.rowMain)}>
                        <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                          <Icon icon={IconChainLink1} size={14} />
                        </span>
                        <span {...stylex.props(settingsStyles.monoVal)}>{url}</span>
                      </span>
                      <Tooltip content={t("devices.removePublicUrl", { url })}>
                        <IconButton
                          icon={IconCrossMedium}
                          size="sm"
                          label={t("devices.removePublicUrl", { url })}
                          title=""
                          disabled={removingUrl === url}
                          onClick={() => void removePublicUrl(url)}
                        />
                      </Tooltip>
                    </div>
                  ))}
                  {!addingPublicUrl ? (
                    <div {...stylex.props(settingsStyles.row, publicUrls.length > 0 && settingsStyles.rowDivider)}>
                      <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} size={14} />} onClick={() => setAddingPublicUrl(true)}>
                        {t("devices.addPublicUrl")}
                      </Button>
                    </div>
                  ) : (
                    <form
                      {...stylex.props(settingsStyles.row, publicUrls.length > 0 && settingsStyles.rowDivider, settingsStyles.rootForm)}
                      onSubmit={(e) => void addPublicUrl(e)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape" && !addingPublicUrlBusy) {
                          e.preventDefault();
                          setAddingPublicUrl(false);
                          setNewPublicUrl("");
                          setPublicUrlError("");
                        }
                      }}
                    >
                      <TextField
                        size="sm"
                        xstyle={[settingsStyles.field, settingsStyles.fieldGrow]}
                        aria-label={t("devices.addPublicUrl")}
                        placeholder={t("devices.publicUrlPlaceholder")}
                        value={newPublicUrl}
                        error={publicUrlError || undefined}
                        inputXstyle={sharedStyles.mono}
                        autoFocus
                        spellCheck={false}
                        onChange={(e) => {
                          setNewPublicUrl(e.target.value);
                          setPublicUrlError("");
                        }}
                      />
                      <span {...stylex.props(settingsStyles.control)}>
                        <Button
                          size="md"
                          variant="secondary"
                          type="button"
                          disabled={addingPublicUrlBusy}
                          onClick={() => {
                            setAddingPublicUrl(false);
                            setNewPublicUrl("");
                            setPublicUrlError("");
                          }}
                        >
                          {t("common.cancel")}
                        </Button>
                        <Button size="md" type="submit" loading={addingPublicUrlBusy} disabled={!newPublicUrl.trim()}>
                          {t("devices.addPublicUrlConfirm")}
                        </Button>
                      </span>
                    </form>
                  )}
                </>
              )}
            </section>
          ) : (
            loadError
          )}
        </>
      )}

      <SettingsSectionHeader
        title={t("settings.devicesSection")}
        description={t("settings.devicesSectionSub")}
        action={
          <Button
            size="sm"
            variant="secondary"
            icon={<Icon icon={IconQrCode} size={14} />}
            disabled={status !== "connected"}
            onClick={() => setPairDialogOpen(true)}
          >
            {t("devices.pairNew")}
          </Button>
        }
      />
      {loading ? (
        <CardSkeleton rows={2} variant="list" label={t("chat.loading")} />
      ) : snapshot ? (
        devices.length === 0 ? (
          <EmptyState icon={IconImac} title={t("settings.devicesEmpty")} xstyle={settingsStyles.empty} />
        ) : (
          <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.devicesSection")}>
            {devices.map((device, i) => {
              const selfId = selfInfo?.deviceId ?? connection?.deviceId;
              const isSelf = device.id === selfId;
              const live = onlineDevices.find((d) => d.deviceId === device.id);
              const isOnline = status === "connected" && Boolean(live);
              const deviceIsLocal = live ? live.isLocal : device.isLocal;
              const platform = live?.platform ?? device.platform;
              const deviceIcon =
                platform === "ios" || platform === "android" ? IconPhone : platform === "web" ? IconGlobe2 : deviceIsLocal ? IconImac : IconMacbook;
              const confirming = revokingId === device.id;
              const editing = renamingId === device.id;
              const date = shortDate(device.createdAt);
              // Online, the badge says it; "last active" would be when it connected.
              const meta =
                device.lastSeenAt && !isOnline ? t("settings.deviceMeta", { date, seen: ago(device.lastSeenAt) }) : t("settings.deviceCreatedOnly", { date });
              if (editing) {
                return (
                  <form
                    key={device.id}
                    {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider, settingsStyles.rootForm)}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void commitRenameDevice(device);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && !renamingBusy) {
                        e.preventDefault();
                        setRenamingId(null);
                        setRenamingName("");
                      }
                    }}
                  >
                    <TextField
                      size="sm"
                      xstyle={[settingsStyles.field, settingsStyles.fieldGrow]}
                      aria-label={t("devices.deviceName")}
                      placeholder={t("devices.deviceName")}
                      value={renamingName}
                      maxLength={80}
                      autoFocus
                      onChange={(e) => setRenamingName(e.target.value)}
                    />
                    <span {...stylex.props(settingsStyles.control)}>
                      <Button
                        size="md"
                        variant="secondary"
                        type="button"
                        disabled={renamingBusy}
                        onClick={() => {
                          setRenamingId(null);
                          setRenamingName("");
                        }}
                      >
                        {t("common.cancel")}
                      </Button>
                      <Button size="md" type="submit" loading={renamingBusy} disabled={!renamingName.trim()}>
                        {t("settings.save")}
                      </Button>
                    </span>
                  </form>
                );
              }
              return (
                <div key={device.id} {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider)}>
                  <span {...stylex.props(settingsStyles.rowMain)}>
                    <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                      <Icon icon={deviceIcon} size={15} />
                    </span>
                    <span {...stylex.props(settingsStyles.label)}>
                      <b {...stylex.props(settingsStyles.labelTitle)} title={device.name}>
                        {friendlyDeviceName(device.name)}
                        {isSelf && <StatusText dot={false}>{t("settings.deviceCurrent")}</StatusText>}
                        {isOnline && <StatusText tone="ok">{t("settings.deviceOnline")}</StatusText>}
                      </b>
                      <small {...stylex.props(settingsStyles.labelDesc)}>{meta}</small>
                    </span>
                  </span>
                  <span {...stylex.props(settingsStyles.control)}>
                    {!confirming && (
                      <Tooltip content={t("devices.rename")}>
                        <IconButton
                          icon={IconPencil}
                          size="sm"
                          label={t("devices.rename")}
                          title=""
                          disabled={status !== "connected"}
                          onClick={() => startRenameDevice(device)}
                        />
                      </Tooltip>
                    )}
                    {!isSelf &&
                      (confirming ? (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={revokingBusy}
                            onClick={() => setRevokingId(null)}
                            onKeyDown={(e) => {
                              if (e.key === "Escape" && !revokingBusy) {
                                e.preventDefault();
                                setRevokingId(null);
                              }
                            }}
                          >
                            {t("common.cancel")}
                          </Button>
                          <Button
                            size="sm"
                            variant="destructive"
                            loading={revokingBusy}
                            onClick={() => void revokeDevice(device)}
                            onKeyDown={(e) => {
                              if (e.key === "Escape" && !revokingBusy) {
                                e.preventDefault();
                                setRevokingId(null);
                              }
                            }}
                          >
                            {t("settings.deviceRevokeConfirm")}
                          </Button>
                        </>
                      ) : (
                        <Button size="sm" variant="secondary" disabled={status !== "connected"} onClick={() => setRevokingId(device.id)}>
                          {t("settings.deviceRevoke")}
                        </Button>
                      ))}
                  </span>
                </div>
              );
            })}
          </section>
        )
      ) : (
        loadError
      )}

      {/* Apart from the rest: these end the connection or take the server away. */}
      <SettingsSectionHeader title={t("devices.dangerSection")} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("devices.dangerSection")}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("devices.disconnectTitle")}</b>
            <small {...stylex.props(settingsStyles.labelDesc)}>{t("devices.disconnectHint")}</small>
          </span>
          <Button size="sm" variant="secondary" icon={<Icon icon={IconArrowBoxLeft} size={14} />} onClick={() => setDisconnectOpen(true)}>
            {t("devices.disconnectAction")}
          </Button>
        </div>
        {appInstalled && (
          <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t("devices.removeLocalTitle")}</b>
              <small {...stylex.props(settingsStyles.labelDesc)}>{t("devices.removeLocalHint")}</small>
            </span>
            <Button size="sm" variant="secondary" disabled={!installChecked} onClick={() => setRemoveLocalOpen(true)}>
              {t("devices.removeLocalAction")}
            </Button>
          </div>
        )}
      </section>

      <PairDeviceDialog
        open={pairDialogOpen}
        onOpenChange={(open) => {
          setPairDialogOpen(open);
          if (!open && status === "connected") {
            // Only refresh the device list so unsaved drafts in other settings fields are preserved.
            void client
              .request<SettingsSnapshot>("get_settings")
              .then((next) => {
                if (mountedRef.current) updateDevices(next.devices, next);
              })
              .catch(() => undefined);
          }
        }}
        client={client}
      />

      <AlertDialog
        open={disconnectOpen}
        onOpenChange={setDisconnectOpen}
        title={t("devices.disconnectConfirmTitle")}
        description={
          status === "connected" ? t("devices.disconnectConfirmOnline") : t("devices.disconnectConfirmOffline", { id: connection?.deviceId ?? "<id>" })
        }
        cancelLabel={t("common.cancel")}
        confirmLabel={t("devices.disconnectAction")}
        danger
        onConfirm={confirmDisconnect}
      />
      <AlertDialog
        open={removeLocalOpen}
        onOpenChange={setRemoveLocalOpen}
        title={t("devices.removeLocalConfirmTitle")}
        description={t("devices.removeLocalConfirm")}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("devices.removeLocalAction")}
        danger
        onConfirm={confirmRemoveLocal}
      />
      <AlertDialog
        open={repairOpen}
        onOpenChange={setRepairOpen}
        title={t("devices.repairConfirmTitle")}
        description={t("devices.repairConfirm")}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("devices.repairAction")}
        onConfirm={confirmRepair}
      />
    </>
  );
}
