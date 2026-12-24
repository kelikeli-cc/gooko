// Settings → Projects → Tasks: the settle check, a second read of a task's run by the model before it finishes, which may
// send the task back to work once (extensions/settle-check.ts). Host-wide: the owner's to change, everyone's to see.
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { Switch } from "@/components/ui/Switch";
import { type GookoClient, useClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { settleCheckRow } from "./settingsRules.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export function SettleCheckSection({ client, controller }: { client: GookoClient; controller: SettingsSnapshotController }) {
  const t = useT();
  const { snapshot, enqueuePatch, patchServer } = controller;
  const owner = useClient(client, () => client.selfInfo?.user.role !== "member");
  // What was just switched, while it is being saved.
  const [picked, setPicked] = useState<boolean | undefined>(undefined);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (!snapshot) return null;
  const row = settleCheckRow(owner, snapshot.settings);

  const save = async (enabled: boolean) => {
    setPicked(enabled);
    try {
      await enqueuePatch(() => patchServer({ settleCheck: { enabled } }));
    } finally {
      if (mountedRef.current) setPicked(undefined);
    }
  };

  return (
    <>
      <SettingsSectionHeader title={t("settings.taskCheckSection")} description={!owner ? t("settings.ownerManaged") : undefined} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.taskCheckSection")}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.settleCheck")}</b>
            <small {...stylex.props(settingsStyles.labelDesc)}>{t("settings.settleCheckHint")}</small>
          </span>
          <span {...stylex.props(settingsStyles.control)}>
            <Switch
              aria-label={t("settings.settleCheck")}
              checked={picked ?? row.checked}
              disabled={row.disabled || picked !== undefined}
              onCheckedChange={(next) => void save(next)}
            />
          </span>
        </div>
      </section>
    </>
  );
}
