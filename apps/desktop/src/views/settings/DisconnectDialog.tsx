// Asks before this computer leaves its server, and says so when the server could not be told.
import { AlertDialog } from "@/components/ui/Dialog";
import { toast } from "@/components/ui/Toaster";
import type { GookoClient } from "../../client.ts";
import { useT } from "../../i18n.ts";

export function DisconnectDialog({
  client,
  connected,
  open,
  onOpenChange,
}: {
  client: GookoClient;
  connected: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const disconnect = async () => {
    try {
      const result = await client.unpair();
      if (!result.revokedOnServer && result.deviceId) toast.info(t("devices.disconnectOfflineReminder"));
    } catch (reason) {
      const raw = String(reason).replace(/^Error: (Error invoking remote method 'gooko:unpair': )?(Error: )?/, "");
      throw new Error(raw || t("error.generic"));
    }
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("devices.disconnectConfirmTitle")}
      description={t(connected ? "devices.disconnectConfirmOnline" : "devices.disconnectConfirmOffline")}
      cancelLabel={t("common.cancel")}
      confirmLabel={t("devices.disconnectAction")}
      danger
      onConfirm={disconnect}
    />
  );
}
