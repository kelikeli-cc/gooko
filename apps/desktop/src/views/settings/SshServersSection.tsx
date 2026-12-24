// Settings → Computer & devices: servers without the Gooko app that the owner's assistants reach with SSH
// (src/machines): adding one, testing its connection, removing it.
import * as stylex from "@stylexjs/stylex";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { AlertDialog } from "@/components/ui/Dialog";
import { IconConsole, IconPlusLarge } from "@/icons/central";
import type { MachineInfo } from "../../../../../src/protocol.ts";
import type { GookoClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { MachineDialog } from "./MachineDialog.tsx";
import { settingsKeys } from "./queries.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { settingsStyles } from "./settings.styles.ts";

export function SshServersSection({ client, connected, servers }: { client: GookoClient; connected: boolean; servers: readonly MachineInfo[] }) {
  const t = useT();
  const queryClient = useQueryClient();
  /** The dialog that is open: to test a server, or without one to add it. */
  const [dialog, setDialog] = useState<{ readonly machine?: MachineInfo }>();
  /** Kept while the dialog closes: its title names it. */
  const [removing, setRemoving] = useState<{ readonly machine: MachineInfo; readonly open: boolean }>();

  return (
    <>
      <SettingsSectionHeader
        title={t("machines.ssh")}
        description={t("machines.sshDesc")}
        action={
          <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} />} disabled={!connected} onClick={() => setDialog({})}>
            {t("machines.add")}
          </Button>
        }
      />
      {servers.length > 0 && (
        <section {...stylex.props(settingsStyles.card)} aria-label={t("machines.ssh")}>
          {servers.map((machine, i) => (
            <div key={machine.id} {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider)}>
              <span {...stylex.props(settingsStyles.rowMain)}>
                <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                  <Icon icon={IconConsole} />
                </span>
                <span {...stylex.props(settingsStyles.label)}>
                  <b {...stylex.props(settingsStyles.labelTitle)} title={machine.name}>
                    {machine.name}
                  </b>
                  <small {...stylex.props(settingsStyles.labelDesc)}>{machine.address}</small>
                </span>
              </span>
              <span {...stylex.props(settingsStyles.control)}>
                <Button size="sm" variant="secondary" disabled={!connected} onClick={() => setDialog({ machine })}>
                  {t("machines.check")}
                </Button>
                <Button size="sm" variant="secondary" disabled={!connected} onClick={() => setRemoving({ machine, open: true })}>
                  {t("settings.deviceRevoke")}
                </Button>
              </span>
            </div>
          ))}
        </section>
      )}

      {dialog && <MachineDialog client={client} machine={dialog.machine} onClose={() => setDialog(undefined)} />}
      <AlertDialog
        open={removing?.open === true}
        onOpenChange={(open) => setRemoving((now) => now && { ...now, open })}
        danger
        title={t("machines.removeTitle", { name: removing?.machine.name ?? "" })}
        description={t("machines.removeHint")}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("settings.deviceRevoke")}
        onConfirm={async () => {
          const { machines } = await client.request<{ machines: MachineInfo[] }>("remove_machine", { id: removing?.machine.id });
          queryClient.setQueryData(settingsKeys.machines, machines);
        }}
      />
    </>
  );
}
