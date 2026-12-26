// Settings → Profile & memory → Memory: the memory work that runs on the model in the background (remembering from
// conversations, bringing up related memories, the daily tidy-up). Host-wide: the owner's to change, everyone's to see.
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { Switch } from "@/components/ui/Switch";
import { type GookoClient, useClient } from "../../client.ts";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { MemoryFlowStrip } from "./MemoryFlowStrip.tsx";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { type MemorySwitchKey, memorySwitchRows } from "./settingsRules.ts";
import { useHasOtherPeople } from "./useHasOtherPeople.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

const TEXT: Record<MemorySwitchKey, { readonly title: PlainMessageKey; readonly hint: PlainMessageKey }> = {
  memoryCapture: { title: "settings.memoryCapture", hint: "settings.memoryCaptureHint" },
  memoryRecall: { title: "settings.memoryRecall", hint: "settings.memoryRecallHint" },
  memoryDream: { title: "settings.memoryDream", hint: "settings.memoryDreamHint" },
};

export function MemorySettingsSection({ client, controller }: { client: GookoClient; controller: SettingsSnapshotController }) {
  const t = useT();
  const { snapshot, loading, enqueuePatch, patchServer } = controller;
  const owner = useClient(client, () => client.selfInfo?.user.role !== "member");
  const hasOthers = useHasOtherPeople(client);
  // What was just switched, while it is being saved.
  const [picked, setPicked] = useState<Partial<Record<MemorySwitchKey, boolean>>>({});
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const description = !owner ? t("settings.ownerManaged") : hasOthers ? t("settings.sharedByEveryone") : undefined;

  if (!snapshot) {
    if (!loading) return null;
    return (
      <>
        <SettingsSectionHeader title={t("settings.memorySection")} description={description} />
        <CardSkeleton rows={3} variant="toggle" label={t("chat.loading")} />
      </>
    );
  }
  const rows = memorySwitchRows(owner, snapshot.settings);

  const save = async (key: MemorySwitchKey, enabled: boolean) => {
    setPicked((cur) => ({ ...cur, [key]: enabled }));
    try {
      await enqueuePatch(() => patchServer({ [key]: { enabled } }));
    } finally {
      if (mountedRef.current) setPicked(({ [key]: _, ...rest }) => rest);
    }
  };

  const effectiveStates = Object.fromEntries(rows.map((row) => [row.key, picked[row.key] ?? row.checked])) as Record<MemorySwitchKey, boolean>;

  return (
    <>
      <SettingsSectionHeader title={t("settings.memorySection")} description={description} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.memorySection")}>
        <MemoryFlowStrip states={effectiveStates} />
        {rows.map((row, index) => (
          <div key={row.key} {...stylex.props(settingsStyles.row, index > 0 && settingsStyles.rowDivider)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t(TEXT[row.key].title)}</b>
              <small {...stylex.props(settingsStyles.labelDesc)}>{t(TEXT[row.key].hint)}</small>
            </span>
            <span {...stylex.props(settingsStyles.control)}>
              <Switch
                aria-label={t(TEXT[row.key].title)}
                checked={picked[row.key] ?? row.checked}
                disabled={row.disabled || picked[row.key] !== undefined}
                onCheckedChange={(next) => void save(row.key, next)}
              />
            </span>
          </div>
        ))}
      </section>
    </>
  );
}
