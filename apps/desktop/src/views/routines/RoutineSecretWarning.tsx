// One line saying a routine names saved secrets it may not use, with the owner's "allow" button. Shown in the
// routine list, detail and editor in Settings, and above the composer of the conversation that made the routine.
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toaster";
import { IconKey1 } from "@/icons/central";
import { colors, fontSize, lineHeight, radii } from "@/theme/tokens.stylex";
import type { GookoClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";

export function RoutineSecretWarning({
  client,
  routine,
  name,
  secrets,
  spaced,
  onAllow,
  onAllowed,
}: {
  client: GookoClient;
  routine: string;
  /** Named in the line where the routine is not already the subject (the list, a conversation). */
  name?: string;
  secrets: readonly string[];
  /** Leaves room under the line, where the content below has no gap of its own. */
  spaced?: boolean;
  /** Replaces the request: the editor ticks the secrets in its own form. */
  onAllow?: () => void;
  onAllowed?: () => unknown;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const list = secrets.join(", ");
  const allow = async () => {
    if (onAllow) return onAllow();
    setBusy(true);
    try {
      await client.request("schedules.secrets.allow", { id: routine, names: secrets });
      await onAllowed?.();
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div {...stylex.props(styles.line, spaced && styles.spaced)} role="status">
      <span {...stylex.props(styles.icon)}>
        <Icon icon={IconKey1} />
      </span>
      <span {...stylex.props(styles.text)}>
        {name ? t("routines.secretsMissingNamed", { name, secrets: list }) : t("routines.secretsMissing", { secrets: list })}
      </span>
      <Button size="sm" variant="secondary" loading={busy} onClick={() => void allow()}>
        {t("routines.allowSecrets")}
      </Button>
    </div>
  );
}

const styles = stylex.create({
  line: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
    paddingBlock: 6,
    paddingInline: 10,
    borderRadius: radii.md,
    backgroundColor: colors.warnSoft,
  },
  spaced: {
    marginBottom: 10,
  },
  icon: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.warn,
  },
  text: {
    flex: 1,
    minWidth: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.text,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});
