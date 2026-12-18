// Updates & about: this app's and the server's updates, then the server's own health checks (src/setup/doctor.ts)
// and a diagnostics file to share when asking for help. The checks and the file are the owner's.

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toaster";
import { IconArrowRotateClockwise } from "@/icons/central";
import { colors, typography } from "@/theme/tokens.stylex";
import type { DoctorCheck } from "../../../../../src/setup/types.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { AppUpdateCard } from "./AppUpdateCard.tsx";
import { errorText, settingsKeys, useQueryErrorNotice } from "./queries.ts";
import { ServerUpdateCard } from "./ServerUpdateCard.tsx";
import { SettingsPageHeader, SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";

const local = stylex.create({
  checkTitle: { display: "inline-flex", alignItems: "center", gap: 8 },
  dot: { width: 6, height: 6, borderRadius: "50%", flexShrink: 0 },
  ok: { backgroundColor: colors.ok },
  warn: { backgroundColor: colors.warn },
  fail: { backgroundColor: colors.danger },
  // A missing optional tool: information, no colour of health.
  info: { backgroundColor: colors.muted },
  detail: { fontFamily: typography.mono, fontSize: 11.5, overflowWrap: "anywhere" },
  hint: { color: colors.text },
});

const toastError = (message: string) => {
  toast.error(message);
};

function SystemStatus({ client }: { client: GookoClient }) {
  const t = useT();
  const checksQuery = useQuery({
    queryKey: settingsKeys.doctor,
    queryFn: async () => (await client.request<{ checks: DoctorCheck[] }>("setup_doctor")).checks,
  });
  const checks = checksQuery.data;
  const checking = checksQuery.isFetching;
  const check = () => void checksQuery.refetch();
  useQueryErrorNotice(checksQuery, toastError);
  const [exporting, setExporting] = useState(false);

  const exportFile = async () => {
    setExporting(true);
    try {
      const { diagnostics } = await client.request<{ diagnostics: string }>("setup_doctor", { export: true });
      // The window's download asks where to save it.
      const url = URL.createObjectURL(new Blob([diagnostics], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `gooko-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (reason) {
      toast.error(errorText(reason));
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <SettingsSectionHeader
        title={t("about.statusTitle")}
        action={
          <>
            <Button size="sm" variant="secondary" loading={checking} icon={<Icon icon={IconArrowRotateClockwise} size={14} />} onClick={check}>
              {t("about.statusCheck")}
            </Button>
            <Button size="sm" variant="secondary" loading={exporting} onClick={() => void exportFile()}>
              {t("about.export")}
            </Button>
          </>
        }
      />
      {!checks ? (
        <CardSkeleton rows={4} label={t("chat.loading")} />
      ) : (
        <section {...stylex.props(settingsStyles.card)} aria-label={t("about.statusTitle")}>
          {checks.map((c, i) => (
            <div key={c.id} {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider)}>
              <span {...stylex.props(settingsStyles.label)}>
                <b {...stylex.props(settingsStyles.labelTitle, local.checkTitle)}>
                  <span
                    role="img"
                    aria-label={t(`about.level.${c.info ? "info" : c.level}`)}
                    {...stylex.props(local.dot, c.info ? local.info : local[c.level])}
                  />
                  {c.title}
                </b>
                <small {...stylex.props(settingsStyles.labelDesc, local.detail)}>{c.detail}</small>
                {c.hint && <small {...stylex.props(settingsStyles.labelDesc, local.hint)}>{c.hint}</small>}
              </span>
            </div>
          ))}
        </section>
      )}
      <p {...stylex.props(settingsStyles.headDesc)}>{t("about.exportHint")}</p>
    </>
  );
}

export function AboutSettingsSection({ client }: { client: GookoClient }) {
  const t = useT();
  const role = useClient(client, () => client.selfInfo?.user.role);
  return (
    <>
      <SettingsPageHeader title={t("settings.about")} />
      <AppUpdateCard />
      {role !== "member" && <ServerUpdateCard client={client} />}
      {role === "owner" && <SystemStatus client={client} />}
    </>
  );
}
