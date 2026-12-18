// Shared inline "Add as task" / "Start now" buttons for routine finding cards in PendingNotes and NoticeItem.
import * as stylex from "@stylexjs/stylex";
import { Button } from "@/components/ui/Button";
import type { GookoClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { useSuggestionActions } from "./taskText.ts";

export function SuggestionInlineActions({ client, suggestionId }: { readonly client: GookoClient; readonly suggestionId: string }) {
  const t = useT();
  const { acceptWithToast, isBusy } = useSuggestionActions(client);
  const busy = isBusy(suggestionId);
  return (
    <span {...stylex.props(styles.actions)}>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => acceptWithToast(suggestionId, false)}>
        {t("tasks.suggestion.add")}
      </Button>
      <Button size="sm" variant="primary" loading={busy} disabled={busy} onClick={() => acceptWithToast(suggestionId, true)}>
        {t("tasks.suggestion.start")}
      </Button>
    </span>
  );
}

const styles = stylex.create({
  actions: {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    gap: 6,
  },
});
