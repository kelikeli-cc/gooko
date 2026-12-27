// The first-run steps the owner skipped or left (src/setup/status.ts), at the top of Settings until none is left.
// "Continue setup" un-skips them and opens setup again (SetupGate).

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dot } from "@/components/ui/Dot";
import { toast } from "@/components/ui/Toaster";
import { colors, fontSize, lineHeight } from "@/theme/tokens.stylex";
import { type GookoClient, useClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { reopenSetup, STEP_ORDER, STEP_TITLES } from "../setup/setupSteps.ts";
import { errorText, setupQuery } from "./queries.ts";
import { settingsStyles } from "./settings.styles.ts";

const local = stylex.create({
  wrap: { marginTop: 24 },
  list: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: 16,
    rowGap: 4,
    marginTop: 6,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  item: { display: "inline-flex", alignItems: "center", gap: 6 },
});

export function useRemainingSetupSteps(client: GookoClient) {
  const owner = useClient(client, () => client.selfInfo?.user?.role === "owner");
  const isLocal = useClient(client, () => client.isLocal);
  const { data: status } = useQuery({ ...setupQuery(client), enabled: owner });
  if (!owner || !status) return { status: undefined, left: [] as (typeof STEP_ORDER)[number][] };
  // Git is installed on the host itself.
  const left = STEP_ORDER.filter((step) => (status.steps.includes(step) || status.skipped.includes(step)) && (step !== "git" || isLocal));
  return { status, left };
}

export function SetupChecklist({ client }: { client: GookoClient }) {
  const t = useT();
  const { status, left } = useRemainingSetupSteps(client);
  const [busy, setBusy] = useState(false);

  if (!status || left.length === 0) return null;

  const resume = async () => {
    setBusy(true);
    try {
      await Promise.all(left.filter((s) => status.skipped.includes(s)).map((step) => client.request("setup.setSkipped", { step, skip: false })));
      reopenSetup();
    } catch (reason) {
      toast.error(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section {...stylex.props(settingsStyles.card, local.wrap)} aria-label={t("setup.checklistTitle")}>
      <div {...stylex.props(settingsStyles.row)}>
        <span {...stylex.props(settingsStyles.label)}>
          <b {...stylex.props(settingsStyles.labelTitle)}>{t("setup.checklistTitle")}</b>
          <span {...stylex.props(local.list)}>
            {left.map((step) => {
              const skipped = status.skipped.includes(step);
              return (
                <span key={step} {...stylex.props(local.item)}>
                  <Dot tone={skipped ? "idle" : "wait"} />
                  {skipped ? t("setup.checklistSkipped", { step: t(STEP_TITLES[step]) }) : t(STEP_TITLES[step])}
                </span>
              );
            })}
          </span>
        </span>
        <Button size="sm" loading={busy} onClick={() => void resume()}>
          {t("setup.checklistResume")}
        </Button>
      </div>
    </section>
  );
}
