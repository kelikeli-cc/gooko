// The first-run steps the owner skipped or left (src/setup/status.ts), at the top of Settings until none is left.
// "Continue setup" un-skips them and opens setup again (SetupGate).

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toaster";
import { colors } from "@/theme/tokens.stylex";
import { type GookoClient, useClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { reopenSetup, STEP_ORDER, STEP_TITLES } from "../setup/setupSteps.ts";
import { errorText, setupQuery } from "./queries.ts";
import { settingsStyles } from "./settings.styles.ts";

const local = stylex.create({
  wrap: { marginTop: 24 },
  list: { display: "flex", flexWrap: "wrap", columnGap: 16, rowGap: 4, marginTop: 6, fontSize: 12, color: colors.muted },
  item: { display: "inline-flex", alignItems: "center", gap: 6 },
  dot: { width: 6, height: 6, borderRadius: "50%", flexShrink: 0, backgroundColor: colors.dotWait },
  dotSkipped: { backgroundColor: colors.faint },
});

export function SetupChecklist({ client }: { client: GookoClient }) {
  const t = useT();
  const owner = useClient(client, () => client.selfInfo?.user?.role === "owner");
  const isLocal = useClient(client, () => client.isLocal);
  const { data: status } = useQuery({ ...setupQuery(client), enabled: owner });
  const [busy, setBusy] = useState(false);

  if (!owner || !status) return null;
  // Git is installed on the host itself.
  const left = STEP_ORDER.filter((step) => (status.steps.includes(step) || status.skipped.includes(step)) && (step !== "git" || isLocal));
  if (left.length === 0) return null;

  const resume = async () => {
    setBusy(true);
    try {
      await Promise.all(left.filter((s) => status.skipped.includes(s)).map((step) => client.request("setup_skip", { step, skip: false })));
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
                  <span aria-hidden="true" {...stylex.props(local.dot, skipped && local.dotSkipped)} />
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
