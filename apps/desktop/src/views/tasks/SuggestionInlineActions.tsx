// "Start now" beside what a routine found, where it is told in a conversation (PendingNotes and NoticeItem).
import { Button } from "@/components/ui/Button";
import type { GookoClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { useSuggestionActions } from "./taskText.ts";

export function SuggestionInlineActions({
  client,
  suggestionId,
  onOpenConversation,
}: {
  readonly client: GookoClient;
  readonly suggestionId: string;
  readonly onOpenConversation?: (id: string) => void;
}) {
  const t = useT();
  const { start, isBusy } = useSuggestionActions(client, onOpenConversation);
  const busy = isBusy(suggestionId);
  return (
    <Button size="sm" variant="secondary" loading={busy} disabled={busy} onClick={() => void start(suggestionId)}>
      {t("tasks.suggestion.start")}
    </Button>
  );
}
