// Settings → Computer & devices: the computers this person's assistants may use besides the one Gooko runs on. This one
// is let in here, with a switch no other device can turn (electron/machine-access.ts); the owner also adds servers
// Gooko signs in to with SSH.
import * as stylex from "@stylexjs/stylex";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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

  const access = useQuery({ queryKey: settingsKeys.machineAccess, queryFn: () => client.machineAccess() });
  const list = useQuery({
    queryKey: settingsKeys.machines,
    queryFn: connected ? () => client.request<{ machines: MachineInfo[] }>("list_machines").then(({ machines }) => machines) : skipToken,
    refetchInterval: ASK_AGAIN_MS,
  });
  const allow = useMutation({
    mutationFn: (on: boolean) => client.machineAccess(on),
    onSuccess: (on) => queryClient.setQueryData(settingsKeys.machineAccess, on),
    onError: (error) => toast.error(errorText(error)),
  });
  /** The dialog that is open: to check a server, or without one to add it. */
  const [dialog, setDialog] = useState<{ readonly machine?: MachineInfo }>();
  const [removing, setRemoving] = useState<MachineInfo>();

  // A server from before this has no such list, and nothing to let in.
  if (!list.data) return null;
  const on = access.data ?? null;
  const here = on !== null;
  const others = list.data.filter((machine) => !(here && machine.id === selfInfo?.deviceId));

  return (
    <>
      <SettingsSectionHeader
        title={t("machines.title")}
        description={t("machines.desc")}
        action={
          owner && (
            <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} size={14} />} disabled={!connected} onClick={() => setDialog({})}>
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
              <Switch aria-label={t("machines.here")} checked={on} disabled={allow.isPending} onCheckedChange={(next) => allow.mutate(next)} />
            </span>
          </div>
        )}
        {others.map((machine, i) => (
          <div key={machine.id} {...stylex.props(settingsStyles.row, (i > 0 || here) && settingsStyles.rowDivider)}>
            <span {...stylex.props(settingsStyles.rowMain)}>
              <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                <Icon icon={machine.kind === "ssh" ? IconConsole : IconMacbook} size={15} />
              </span>
              <span {...stylex.props(settingsStyles.label)}>
                <b {...stylex.props(settingsStyles.labelTitle)} title={machine.name}>
                  {machine.kind === "ssh" ? machine.name : friendlyDeviceName(machine.name)}
                  {machine.online && <StatusText tone="ok">{t("settings.deviceOnline")}</StatusText>}
                </b>
                {!machine.online && (
                  <small {...stylex.props(settingsStyles.labelDesc)}>{machine.kind === "ssh" ? machine.address : t("machines.offline")}</small>
                )}
              </span>
            </span>
            {machine.kind === "ssh" && (
              <span {...stylex.props(settingsStyles.control)}>
                <Button size="sm" variant="secondary" disabled={!connected} onClick={() => setDialog({ machine })}>
                  {t("machines.check")}
                </Button>
                <Button size="sm" variant="secondary" disabled={!connected} onClick={() => setRemoving(machine)}>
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

      {dialog && <MachineDialog client={client} machine={dialog.machine} onClose={() => setDialog(undefined)} />}
      <AlertDialog
        open={removing !== undefined}
        onOpenChange={(open) => !open && setRemoving(undefined)}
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
