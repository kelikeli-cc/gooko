// A sidebar card when the server and this app speak different protocol versions (src/protocolCompat.ts): which one
// to update, and where. Dismissed until the mismatch changes.
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { Card, CardHeader } from "@/components/ui/Card";
import { IconButton } from "@/components/ui/IconButton";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconCrossMedium } from "@/icons/central";
import { useT } from "../i18n.ts";
import type { ServerCompat } from "../protocolCompat.ts";

const styles = stylex.create({
  card: {
    paddingBlock: 11,
    paddingInline: 12,
    gap: "8px",
    marginBottom: "6px",
  },
});

export function ServerCompatBanner({ compat, owner }: { compat: ServerCompat; owner: boolean }) {
  const t = useT();
  const [dismissed, setDismissed] = useState<ServerCompat>();
  if (compat === "ok" || dismissed === compat) return null;
  const description = compat === "appOlder" ? t("compat.appOlderDesc") : owner ? t("compat.serverOlderOwnerDesc") : t("compat.serverOlderMemberDesc");
  return (
    <Card as="section" role="status" xstyle={styles.card}>
      <CardHeader
        titleAs="p"
        title={compat === "appOlder" ? t("compat.appOlder") : t("compat.serverOlder")}
        description={description}
        action={
          <Tooltip content={t("update.dismiss")}>
            <IconButton title="" icon={IconCrossMedium} size="sm" label={t("update.dismiss")} onClick={() => setDismissed(compat)} />
          </Tooltip>
        }
      />
    </Card>
  );
}
