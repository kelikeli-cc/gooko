// Above the composer while no model can answer (setup's model step was skipped, or every sign-in stopped working):
// the owner gets a way to Settings → Models (or back into setup, where they skipped signing in), anyone else is told
// who can fix it.

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconBubble2 } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import { type GookoClient, useClient } from "../client.ts";
import { useT } from "../i18n.ts";
import type { ModelChoices } from "../models.ts";
import { setupQuery } from "../views/settings/queries.ts";
import { reopenSetup } from "../views/setup/setupSteps.ts";
import { useGookoIdentity } from "./GookoIdentity.tsx";

const styles = stylex.create({
  row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, paddingBlock: 6, paddingInline: 12, minHeight: 32 },
  text: { display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12.5, color: colors.text },
  dot: { width: 6, height: 6, borderRadius: "50%", flexShrink: 0, backgroundColor: colors.dotWait },
});

/** Loaded (the server named a default) and empty. */
export const noModelAvailable = (models: ModelChoices) => models.fallback !== undefined && models.models.length === 0;

/** The way to an account for who can add one: back into setup where its model step was left for later, else Settings → Models. */
export function useConnectAccount(client: GookoClient, onOpenModels?: () => void) {
  const owner = useClient(client, () => client.selfInfo?.user?.role === "owner");
  const { data: setup } = useQuery({ ...setupQuery(client), enabled: owner, retry: false });
  const skipped = Boolean(setup?.skipped.includes("model"));
  const [busy, setBusy] = useState(false);
  const resume = async () => {
    setBusy(true);
    try {
      await client.request("setup_skip", { step: "model", skip: false });
      reopenSetup();
    } catch (reason) {
      client.showError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  return { owner, skipped, busy, connect: !owner ? undefined : skipped ? () => void resume() : onOpenModels };
}

export function NoModelNotice({ client, onOpenModels, resumeSetup }: { client: GookoClient; onOpenModels?: () => void; resumeSetup?: boolean }) {
  const t = useT();
  const { owner, skipped, busy, connect } = useConnectAccount(client, onOpenModels);
  // Only a skipped model step has setup to go back to; a sign-in that stopped working later is fixed in Settings.
  const toSetup = Boolean(resumeSetup && skipped);
  const go = toSetup ? connect : owner ? onOpenModels : undefined;
  return (
    <div role="status" {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.text)}>
        <span aria-hidden="true" {...stylex.props(styles.dot)} />
        {owner ? t("composer.noModel") : t("composer.noModelMember")}
      </span>
      {go && (
        <Button size="sm" variant="ghost" loading={busy} onClick={go}>
          {t(toSetup ? "setup.checklistResume" : "composer.noModelSignIn")}
        </Button>
      )}
    </div>
  );
}

/** What a conversation without a message says while nothing can answer in it: the one thing to do first. */
export function ConnectToStart({ client, onOpenModels }: { client: GookoClient; onOpenModels?: () => void }) {
  const t = useT();
  const { name } = useGookoIdentity();
  const { owner, busy, connect } = useConnectAccount(client, onOpenModels);
  return (
    <EmptyState
      bare
      tall
      icon={IconBubble2}
      title={owner ? t("chat.connectFirst", { name }) : t("composer.noModelMember")}
      action={
        connect && (
          <Button loading={busy} onClick={connect}>
            {t("setup.modelTitle")}
          </Button>
        )
      }
    />
  );
}
