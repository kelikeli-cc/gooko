// Above the composer while no model can answer (setup's model step was skipped, or every sign-in stopped working):
// the owner gets a way to Settings → Models, anyone else is told who can fix it.

import * as stylex from "@stylexjs/stylex";
import { Button } from "@/components/ui/Button";
import { colors } from "@/theme/tokens.stylex";
import { type GookoClient, useClient } from "../client.ts";
import { useT } from "../i18n.ts";
import type { ModelChoices } from "../models.ts";

const styles = stylex.create({
  row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, paddingBlock: 6, paddingInline: 12, minHeight: 32 },
  text: { display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12.5, color: colors.text },
  dot: { width: 6, height: 6, borderRadius: "50%", flexShrink: 0, backgroundColor: colors.warn },
});

/** Loaded (the server named a default) and empty. */
export const noModelAvailable = (models: ModelChoices) => models.fallback !== undefined && models.models.length === 0;

export function NoModelNotice({ client, onOpenModels }: { client: GookoClient; onOpenModels?: () => void }) {
  const t = useT();
  const owner = useClient(client, () => client.selfInfo?.user?.role === "owner");
  return (
    <div role="status" {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.text)}>
        <span aria-hidden="true" {...stylex.props(styles.dot)} />
        {owner ? t("composer.noModel") : t("composer.noModelMember")}
      </span>
      {owner && onOpenModels && (
        <Button size="sm" variant="ghost" onClick={onOpenModels}>
          {t("composer.noModelSignIn")}
        </Button>
      )}
    </div>
  );
}
