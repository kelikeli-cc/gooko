// Settings → Computer & devices, with the device in hand: whether this person's assistants may use it. No other device
// can turn the switch (electron/machine-access.ts).
import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Switch } from "@/components/ui/Switch";
import { toast } from "@/components/ui/Toaster";
import type { GookoClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { errorText, settingsKeys } from "./queries.ts";
import { settingsStyles } from "./settings.styles.ts";

export function MachineAccessRow({ client }: { client: GookoClient }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: on } = useQuery({ queryKey: settingsKeys.machineAccess, queryFn: () => client.machineAccess() });
  const allow = useMutation({
    mutationFn: (next: boolean) => client.machineAccess(next),
    onSuccess: (now) => queryClient.setQueryData(settingsKeys.machineAccess, now),
    onError: (error) => toast.error(errorText(error)),
  });
  if (typeof on !== "boolean") return null;
  return (
    <div {...stylex.props(settingsStyles.row, styles.ofDevice)}>
      <span {...stylex.props(settingsStyles.label)}>
        <b {...stylex.props(settingsStyles.labelTitle)}>{t("machines.here")}</b>
        <small {...stylex.props(settingsStyles.labelDesc)}>{t("machines.hereHint")}</small>
      </span>
      <span {...stylex.props(settingsStyles.control)}>
        <Switch aria-label={t("machines.here")} checked={on} disabled={allow.isPending} onCheckedChange={(next) => allow.mutate(next)} />
      </span>
    </div>
  );
}

const styles = stylex.create({
  // Part of the device's own row: no line between them, and its text starts where the device's name does.
  ofDevice: { paddingTop: 0, paddingLeft: 56 },
});
