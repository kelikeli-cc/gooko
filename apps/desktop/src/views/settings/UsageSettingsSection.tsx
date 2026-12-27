// Settings → Usage: today, the last 7 days and each person's share, in tokens or in what they cost. The owner sees
// everyone's; a member sees their own.
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useState } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import type { PersonUsage, UsageAmount } from "../../../../../src/shared/rpc-results.ts";
import { useT } from "../../i18n.ts";
import { costAmount, tokenAmount } from "../../time.ts";
import { SettingsPageHeader, SettingsSectionHeader } from "./SettingsHeader.tsx";
import { UsageSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { dailyAverage } from "./settingsRules.ts";
import { UsageTrendChart } from "./UsageTrendChart.tsx";
import { usageStyles } from "./usage.styles.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export interface UsageSettingsSectionProps {
  controller: SettingsSnapshotController;
  loadError: ReactNode;
}

export type UsageMetric = keyof UsageAmount;

const FORMAT = { tokens: tokenAmount, cost: costAmount } as const satisfies Record<UsageMetric, (n: number) => string>;

export function UsageSettingsSection({ controller, loadError }: UsageSettingsSectionProps) {
  const t = useT();
  const { snapshot, loading } = controller;
  const [metric, setMetric] = useState<UsageMetric>("tokens");
  const days = snapshot?.usageHistory ?? [];
  const values = days.map((d) => d[metric]);
  const format = FORMAT[metric];
  const people = snapshot?.people ?? [];

  return (
    <>
      <SettingsPageHeader
        title={t("settings.usage")}
        description={t("settings.usageEstimateHint")}
        action={
          <SegmentedControl<UsageMetric>
            size="sm"
            aria-label={t("settings.usageMetric")}
            value={metric}
            onChange={setMetric}
            options={[
              { value: "tokens", label: t("settings.usageMetricTokens") },
              { value: "cost", label: t("settings.usageMetricCost") },
            ]}
          />
        }
      />

      {loading ? (
        <UsageSkeleton label={t("chat.loading")} />
      ) : snapshot ? (
        <>
          <section {...stylex.props(settingsStyles.card, settingsStyles.headFirst, usageStyles.card)} aria-label={t("settings.usageRecent")}>
            <dl {...stylex.props(usageStyles.figures)}>
              <Figure label={t("settings.usageTodayTag")} value={format(snapshot.usage[metric])} />
              <Figure label={t("settings.usageRecent")} value={format(values.reduce((sum, n) => sum + n, 0))} />
              <Figure label={t("settings.usageDailyAvg")} value={format(dailyAverage(values))} />
            </dl>
            {days.some((d) => d.tokens > 0) ? (
              <UsageTrendChart days={days} metric={metric} label={t("settings.usageRecent")} />
            ) : (
              <p {...stylex.props(usageStyles.empty)}>{t("settings.usageRecentEmpty")}</p>
            )}
          </section>

          {people.length > 1 && <PeopleUsage people={people} metric={metric} />}
        </>
      ) : (
        loadError
      )}
    </>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div {...stylex.props(usageStyles.figure)}>
      <dt {...stylex.props(usageStyles.figureLabel)}>{label}</dt>
      <dd {...stylex.props(usageStyles.figureValue)}>{value}</dd>
    </div>
  );
}

/** The owner's view of who used how much, the most first. */
function PeopleUsage({ people, metric }: { people: readonly PersonUsage[]; metric: UsageMetric }) {
  const t = useT();
  // A server from before it knows only today's.
  const recent = people.every((p) => p.recent);
  const rows = people.map((p) => ({ id: p.id, name: p.name, value: (p.recent ?? p)[metric] })).sort((a, b) => b.value - a.value);
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  return (
    <>
      <SettingsSectionHeader title={t("settings.peopleUsage")} description={t(recent ? "settings.usageRecent" : "settings.usageTodayTag")} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.peopleUsage")}>
        {rows.map((row, i) => {
          const share = `${total > 0 ? Math.round((row.value / total) * 100) : 0}%`;
          return (
            <div key={row.id} {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider)}>
              <span {...stylex.props(settingsStyles.rowMain)}>
                <Avatar name={row.name} seed={row.id} size={24} />
                <b {...stylex.props(settingsStyles.labelTitle)}>{row.name}</b>
              </span>
              <span {...stylex.props(settingsStyles.control, usageStyles.amount)}>
                {FORMAT[metric](row.value)}
                <span {...stylex.props(usageStyles.share)}>{share}</span>
              </span>
            </div>
          );
        })}
      </section>
    </>
  );
}
