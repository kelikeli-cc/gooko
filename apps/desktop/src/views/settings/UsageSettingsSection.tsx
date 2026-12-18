// Usage settings section: today's consumption and the last 7 days. The owner sees everyone's (and each person's today);
// a member sees their own.
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { useT } from "../../i18n.ts";
import { tokenAmount } from "../../time.ts";
import { SettingsPageHeader, SettingsSectionHeader } from "./SettingsHeader.tsx";
import { UsageSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import type { PersonUsage } from "./types.ts";
import { UsageTrendChart } from "./UsageTrendChart.tsx";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export interface UsageSettingsSectionProps {
  controller: SettingsSnapshotController;
  loadError: ReactNode;
}

export function UsageSettingsSection({ controller, loadError }: UsageSettingsSectionProps) {
  const t = useT();
  const { snapshot, loading } = controller;
  const settings = snapshot?.settings;
  const usage = snapshot?.usage;
  const usageHistory = snapshot?.usageHistory ?? [];
  const hasRecentUsage = usageHistory.some((d) => d.tokens > 0);
  const usageDays = usageHistory.map((d, i) => ({
    short: i === usageHistory.length - 1 ? t("settings.usageTodayTag") : d.day.slice(5).replace("-", "/"),
    full: d.day,
    value: d.tokens,
  }));

  return (
    <>
      <SettingsPageHeader title={t("settings.usage")} />

      <SettingsSectionHeader title={t("settings.todaySection")} first />
      {loading ? (
        <UsageSkeleton label={t("chat.loading")} />
      ) : settings && usage ? (
        <>
          <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.todaySection")}>
            <div {...stylex.props(settingsStyles.usageHero)}>
              <div {...stylex.props(settingsStyles.usageNum)}>
                {tokenAmount(usage.tokens)}
                {usage.cost > 0 && <span {...stylex.props(settingsStyles.usageCost)}> · ${usage.cost.toFixed(2)}</span>}
              </div>
            </div>

            {usageHistory.length > 0 && (
              <div {...stylex.props(settingsStyles.usageDays)}>
                <div {...stylex.props(settingsStyles.usageDaysHead)}>{t("settings.usageRecent")}</div>
                {hasRecentUsage ? (
                  <UsageTrendChart days={usageDays} format={tokenAmount} label={t("settings.usageRecent")} />
                ) : (
                  <div {...stylex.props(settingsStyles.usageEmpty)}>{t("settings.usageRecentEmpty")}</div>
                )}
              </div>
            )}
          </section>

          {(snapshot?.people?.length ?? 0) > 1 && <PeopleUsage people={snapshot?.people ?? []} />}
        </>
      ) : (
        loadError
      )}
    </>
  );
}

/** The owner's view of everyone's usage today. */
function PeopleUsage({ people }: { people: readonly PersonUsage[] }) {
  const t = useT();
  return (
    <>
      <SettingsSectionHeader title={t("settings.peopleUsage")} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.peopleUsage")}>
        {people.map((person, i) => (
          <div key={person.id} {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{person.name}</b>
              <small {...stylex.props(settingsStyles.labelDesc)}>{t("settings.personToday", { tokens: tokenAmount(person.tokens) })}</small>
            </span>
          </div>
        ))}
      </section>
    </>
  );
}
