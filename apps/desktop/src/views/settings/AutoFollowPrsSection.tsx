// Settings → Projects → PR: whether the pull requests this person's sessions open are followed without asking
// (src/sessions/pr-follow.ts). Each person's own; a project may say otherwise (ProjectBasicGitSection).
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { Switch } from "@/components/ui/Switch";
import { useT } from "../../i18n.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { settingsStyles } from "./settings.styles.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export function AutoFollowPrsSection({ controller }: { controller: SettingsSnapshotController }) {
  const t = useT();
  const { snapshot, enqueuePatch, patchServer } = controller;
  // What was just switched, while it is being saved.
  const [picked, setPicked] = useState<boolean | undefined>(undefined);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // A server from before says nothing about it.
  if (snapshot?.autoFollowPrs === undefined) return null;

  const save = async (next: boolean) => {
    setPicked(next);
    try {
      await enqueuePatch(() => patchServer({ autoFollowPrs: next }));
    } finally {
      if (mountedRef.current) setPicked(undefined);
    }
  };

  return (
    <>
      <SettingsSectionHeader title={t("settings.prSection")} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.prSection")}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.autoFollowPrs")}</b>
            <small {...stylex.props(settingsStyles.labelDesc)}>{t("settings.autoFollowPrsHint")}</small>
          </span>
          <span {...stylex.props(settingsStyles.control)}>
            <Switch
              aria-label={t("settings.autoFollowPrs")}
              checked={picked ?? snapshot.autoFollowPrs}
              disabled={picked !== undefined}
              onCheckedChange={(next) => void save(next)}
            />
          </span>
        </div>
      </section>
    </>
  );
}
