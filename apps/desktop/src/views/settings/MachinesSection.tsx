// Settings → Computer & devices: the computers this person's assistants may use besides the one Gooko runs on. This one
// is let in here, with a switch no other device can turn (electron/machine-access.ts); the owner also adds servers
// Gooko signs in to with SSH.
import * as stylex from "@stylexjs/stylex";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { AlertDialog } from "@/components/ui/Dialog";
import { Switch } from "@/components/ui/Switch";
import { toast } from "@/components/ui/Toaster";
import { IconConsole, IconMacbook, IconPlusLarge } from "@/icons/central";
import type { MachineInfo } from "../../../../../src/protocol.ts";
import { type ConnectionStatus, type GookoClient, useClient } from "../../client.ts";
import { friendlyDeviceName } from "../../deviceName.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { MachineDialog } from "./MachineDialog.tsx";
import { errorText, settingsKeys } from "./queries.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { settingsStyles } from "./settings.styles.ts";

/** A computer comes and goes without a word to this page. */
const ASK_AGAIN_MS = 5_000;

export function MachinesSection({ client, status }: { client: GookoClient; status: ConnectionStatus }) {
  const t = useT();
  const queryClient = useQueryClient();
  const connected = status === "connected";
  const selfInfo = useClient(client, () => client.selfInfo);
  const owner = selfInfo?.user.role === "owner";

  const access = useQuery({ queryKey: settingsKeys.machineAccess, queryFn: async () => (await client.machineAccess()) ?? null });
  const list = useQuery({
    queryKey: settingsKeys.machines,
    queryFn: connected ? () => client.request<{ machines: MachineInfo[] }>("list_machines").then(({ machines }) => machines) : skipToken,
    refetchInterval: ASK_AGAIN_MS,
  });
  const [saving, setSaving] = useState(false);
  /** The dialog: a server to add, or one to check. */
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<MachineInfo>();
  const [removing, setRemoving] = useState<MachineInfo>();
  const [removeOpen, setRemoveOpen] = useState(false);

  // A server from before this has no such list, and nothing to let in.
  if (!list.data) return null;
  const here = access.data?.available ? access.data : undefined;
  const others = list.data.filter((machine) => !(here && machine.id === selfInfo?.deviceId));

  const allow = async (on: boolean) => {
    setSaving(true);
    try {
      queryClient.setQueryData(settingsKeys.machineAccess, (await client.machineAccess(on)) ?? null);
    } catch (reason) {
      toast.error(errorText(reason));
    } finally {
      setSaving(false);
    }
  };
  const check = (machine?: MachineInfo) => {
    setShown(machine);
    setOpen(true);
  };

  return (
    <>
      <SettingsSectionHeader
        title={t("machines.title")}
        description={t("machines.desc")}
        action={
          owner && (
            <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} size={14} />} disabled={!connected} onClick={() => check()}>
              {t("machines.add")}
            </Button>
          )
        }
      />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("machines.title")}>
        {here && (
          <div {...stylex.props(settingsStyles.row)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t("machines.here")}</b>
              <small {...stylex.props(settingsStyles.labelDesc)}>{t("machines.hereHint")}</small>
            </span>
            <span {...stylex.props(settingsStyles.control)}>
              <Switch aria-label={t("machines.here")} checked={here.on} disabled={saving} onCheckedChange={(on) => void allow(on)} />
            </span>
          </div>
        )}
        {others.map((machine, i) => (
          <div key={machine.id} {...stylex.props(settingsStyles.row, (i > 0 || here !== undefined) && settingsStyles.rowDivider)}>
            <span {...stylex.props(settingsStyles.rowMain)}>
              <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                <Icon icon={machine.kind === "ssh" ? IconConsole : IconMacbook} size={15} />
              </span>
              <span {...stylex.props(settingsStyles.label)}>
                <b {...stylex.props(settingsStyles.labelTitle)} title={machine.name}>
                  {machine.kind === "ssh" ? machine.name : friendlyDeviceName(machine.name)}
                  {machine.online && <StatusText tone="ok">{t("settings.deviceOnline")}</StatusText>}
                </b>
                <small {...stylex.props(settingsStyles.labelDesc)}>
                  {machine.kind === "ssh" ? machine.address : t(machine.online ? "machines.viaApp" : "machines.offline")}
                </small>
              </span>
            </span>
            {machine.kind === "ssh" && (
              <span {...stylex.props(settingsStyles.control)}>
                <Button size="sm" variant="secondary" disabled={!connected} onClick={() => check(machine)}>
                  {t("machines.check")}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!connected}
                  onClick={() => {
                    setRemoving(machine);
                    setRemoveOpen(true);
                  }}
                >
                  {t("settings.deviceRevoke")}
                </Button>
              </span>
            )}
          </div>
        ))}
        {!here && others.length === 0 && (
          <div {...stylex.props(settingsStyles.row)}>
            <span {...stylex.props(settingsStyles.label)}>
              <small {...stylex.props(settingsStyles.labelDesc)}>{t("machines.empty")}</small>
            </span>
          </div>
        )}
      </section>

      <MachineDialog client={client} open={open} machine={shown} onOpenChange={setOpen} />
      <AlertDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title={t("machines.removeTitle", { name: removing?.name ?? "" })}
        description={t("machines.removeHint")}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("settings.deviceRevoke")}
        onConfirm={async () => {
          const { machines } = await client.request<{ machines: MachineInfo[] }>("remove_machine", { id: removing?.id });
          queryClient.setQueryData(settingsKeys.machines, machines);
        }}
      />
    </>
  );
}
