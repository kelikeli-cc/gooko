// Above the composer while no model can answer (setup's model step was skipped, or every sign-in stopped working):
// the owner gets a way to Settings → Models (or back into setup, where they skipped signing in), anyone else is told
// who can fix it.

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { colors } from "@/theme/tokens.stylex";
import { type GookoClient, useClient } from "../client.ts";
import { useT } from "../i18n.ts";
import type { ModelChoices } from "../models.ts";
import { setupQuery } from "../views/settings/queries.ts";
import { reopenSetup } from "../views/setup/setupSteps.ts";

const styles = stylex.create({
  row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, paddingBlock: 6, paddingInline: 12, minHeight: 32 },
  text: { display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12.5, color: colors.text },
  dot: { width: 6, height: 6, borderRadius: "50%", flexShrink: 0, backgroundColor: colors.warn },
});

/** Loaded (the server named a default) and empty. */
export const noModelAvailable = (models: ModelChoices) => models.fallback !== undefined && models.models.length === 0;

export function NoModelNotice({ client, onOpenModels, resumeSetup }: { client: GookoClient; onOpenModels?: () => void; resumeSetup?: boolean }) {
  const t = useT();
  const owner = useClient(client, () => client.selfInfo?.user?.role === "owner");
  // Only a skipped model step has setup to go back to; a sign-in that stopped working later is fixed in Settings.
  const { data: setup } = useQuery({ ...setupQuery(client), enabled: owner && Boolean(resumeSetup), retry: false });
  const skipped = Boolean(resumeSetup && setup?.skipped.includes("model"));
  const [resuming, setResuming] = useState(false);
  const resume = async () => {
    setResuming(true);
    try {
      await client.request("setup_skip", { step: "model", skip: false });
      reopenSetup();
    } catch (reason) {
      client.showError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setResuming(false);
    }
  };
  return (
    <div role="status" {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.text)}>
        <span aria-hidden="true" {...stylex.props(styles.dot)} />
        {owner ? t("composer.noModel") : t("composer.noModelMember")}
      </span>
      {owner && skipped ? (
        <Button size="sm" variant="ghost" loading={resuming} onClick={() => void resume()}>
          {t("setup.checklistResume")}
        </Button>
      ) : (
        owner &&
        onOpenModels && (
          <Button size="sm" variant="ghost" onClick={onOpenModels}>
            {t("composer.noModelSignIn")}
          </Button>
        )
      )}
    </div>
  );
}
