// Where earlier conversation context was organized into memory: the same quiet line as background notes, the summary it
// carried forward one click away.

import * as stylex from "@stylexjs/stylex";
import { memo } from "react";
import { ScrollArea } from "@/components/ui/ScrollArea";
import type { GookoClient } from "../../client.ts";
import { Markdown } from "../../components/Markdown.tsx";
import { useT } from "../../i18n.ts";
import { NotesLine } from "./NotesLine.tsx";

export const CompactionItem = memo(function CompactionItem({ summary, client, itemId }: { summary?: string; client: GookoClient; itemId?: string }) {
  const t = useT();
  const cleanSummary = summary?.trim() ?? "";
  return (
    <NotesLine label={t("chat.memoryOrganized")} itemId={itemId}>
      {cleanSummary ? (
        <ScrollArea maxHeight="min(320px, 45vh)" fade aria-label={t("chat.memoryOrganized")}>
          <div {...stylex.props(styles.summary)}>
            <Markdown client={client}>{cleanSummary}</Markdown>
          </div>
        </ScrollArea>
      ) : null}
    </NotesLine>
  );
});

const styles = stylex.create({
  summary: {
    paddingRight: 10,
  },
});
