// Settings → Projects → Task behavior: automatic PR follow-up (personal) and pre-settle review (host-wide, owner-only).
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useRef, useState } from "react";
import { Switch } from "@/components/ui/Switch";
import { type GookoClient, useClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { settleCheckRow } from "./settingsRules.ts";
import { useHasOtherPeople } from "./useHasOtherPeople.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export function TaskBehaviorSection({ client, controller }: { client: GookoClient; controller: SettingsSnapshotController }) {
  const t = useT();
  const settleScopeId = useId();
  const { snapshot, loading, enqueuePatch, patchServer } = controller;
  const owner = useClient(client, () => client.selfInfo?.user.role !== "member");
  const hasOthers = useHasOtherPeople(client);
  const [prPicked, setPrPicked] = useState<boolean | undefined>(undefined);
  const [settlePicked, setSettlePicked] = useState<boolean | undefined>(undefined);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (!snapshot) {
    if (!loading) return null;
    return (
      <>
        <SettingsSectionHeader title={t("settings.taskBehaviorSection")} />
        <CardSkeleton rows={2} variant="toggle" label={t("chat.loading")} />
      </>
    );
  }
  const settle = settleCheckRow(owner, snapshot.settings);
  const settleScopeNote = !owner ? t("settings.ownerManaged") : hasOthers ? t("settings.sharedByEveryone") : undefined;

  const saveAutoFollowPrs = async (next: boolean) => {
    setPrPicked(next);
    try {
      await enqueuePatch(() => patchServer({ autoFollowPrs: next }));
    } finally {
      if (mountedRef.current) setPrPicked(undefined);
    }
  };

  const saveSettleCheck = async (enabled: boolean) => {
    setSettlePicked(enabled);
    try {
      await enqueuePatch(() => patchServer({ settleCheck: { enabled } }));
    } finally {
      if (mountedRef.current) setSettlePicked(undefined);
    }
  };

  return (
    <>
      <SettingsSectionHeader title={t("settings.taskBehaviorSection")} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.taskBehaviorSection")}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.autoFollowPrs")}</b>
            <small {...stylex.props(settingsStyles.labelDesc)}>{t("settings.autoFollowPrsHint")}</small>
          </span>
          <span {...stylex.props(settingsStyles.control)}>
            <Switch
              aria-label={t("settings.autoFollowPrs")}
              checked={prPicked ?? snapshot.autoFollowPrs}
              disabled={prPicked !== undefined}
              onCheckedChange={(next) => void saveAutoFollowPrs(next)}
            />
          </span>
        </div>
        <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.settleCheck")}</b>
            <small {...stylex.props(settingsStyles.labelDesc)}>{t("settings.settleCheckHint")}</small>
            {settleScopeNote && (
              <small id={settleScopeId} {...stylex.props(settingsStyles.labelDesc)}>
                {settleScopeNote}
              </small>
            )}
          </span>
          <span {...stylex.props(settingsStyles.control)}>
            <Switch
              aria-label={t("settings.settleCheck")}
              aria-describedby={settleScopeNote ? settleScopeId : undefined}
              checked={settlePicked ?? settle.checked}
              disabled={settle.disabled || settlePicked !== undefined}
              onCheckedChange={(next) => void saveSettleCheck(next)}
            />
          </span>
        </div>
      </section>
    </>
  );
}
