// Server-projected custom notice row (`routine_result`, `extension_error`, `dream`, or `notes` with optional `RunResultCards`).

import * as stylex from "@stylexjs/stylex";
import { memo, type ReactNode } from "react";
import { colors } from "@/theme/tokens.stylex";
import type { ProjectedEntry, ProjectedNotesHeadline } from "../../../../../src/protocol.ts";
import { safeSlice } from "../../../../../src/shared/message-format.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { Markdown } from "../../components/Markdown.tsx";
import { SuggestionInlineActions } from "../tasks/SuggestionInlineActions.tsx";
import { ExtensionErrorNotice } from "./ConversationStatuses.tsx";
import { EntryBoundary } from "./EntryBoundary.tsx";
import { NotesLine, useNotesHeadline } from "./NotesLine.tsx";
import { RoutineResultItem } from "./RoutineResultItem.tsx";
import { RunResultCards } from "./RunResultCards.tsx";

export type ProjectedNoticeEntry = Extract<ProjectedEntry, { readonly kind: "notice" }>;

const NotesBlock = memo(function NotesBlock({
  headline,
  count,
  body,
  suggestionIds,
  client,
  itemId,
  highlighted,
}: {
  headline: ProjectedNotesHeadline;
  count: number;
  body: string;
  suggestionIds?: readonly string[];
  client: GookoClient;
  itemId?: string;
  highlighted?: boolean;
}) {
  const formatHeadline = useNotesHeadline();
  const suggestions = useClient(client, () => client.suggestions);
  if (!body) return null;
  const waitingSuggestions = suggestionIds?.length ? suggestions.filter((s) => suggestionIds.includes(s.id)) : [];
  return (
    <NotesLine label={formatHeadline(headline, count)} itemId={itemId} highlighted={highlighted}>
      <Markdown client={client}>{body}</Markdown>
      {waitingSuggestions.length > 0 && (
        <div {...stylex.props(styles.suggestions)}>
          {waitingSuggestions.map((s) => (
            <div key={s.id} {...stylex.props(styles.suggestionRow)}>
              <span {...stylex.props(styles.suggestionTitle)}>{s.title}</span>
              <SuggestionInlineActions client={client} suggestionId={s.id} />
            </div>
          ))}
        </div>
      )}
    </NotesLine>
  );
});

export const NoticeEntryRow = memo(function NoticeEntryRow({
  entry,
  client,
  highlighted,
  fallback,
  gap,
  onOpenRun,
}: {
  entry: ProjectedNoticeEntry;
  client: GookoClient;
  highlighted?: boolean;
  fallback: ReactNode;
  gap?: number;
  onOpenRun?: (conversationId: string) => void;
}) {
  const notice = entry.notice;
  if (notice.kind === "extension_error") {
    return (
      <ExtensionErrorNotice
        id={entry.id}
        extensionPath={notice.extensionPath}
        event={notice.event}
        body={notice.body}
        fallback={fallback}
        gap={gap}
        highlighted={highlighted}
      />
    );
  }
  let node: ReactNode;
  if (notice.kind === "routine_result") {
    node = (
      <RoutineResultItem
        client={client}
        id={entry.id}
        name={notice.name}
        conversationId={notice.conversationId}
        body={notice.body}
        timestamp={entry.timestamp}
        highlighted={highlighted}
        onOpenRun={onOpenRun}
      />
    );
  } else if (notice.kind === "dream") {
    const short = !notice.body.includes("\n") && notice.body.length <= 60;
    const summary = notice.body.split(/[。；\n]/)[0]?.trim() || notice.body;
    const label = short ? notice.body : summary.length > 64 ? `${safeSlice(summary, 0, 63)}…` : summary;
    node = (
      <NotesLine label={label} itemId={entry.id} highlighted={highlighted}>
        {short ? null : <Markdown client={client}>{notice.body}</Markdown>}
      </NotesLine>
    );
  } else if (notice.cards && notice.cards.length > 0) {
    node = (
      <div {...stylex.props(styles.withCards)}>
        <RunResultCards client={client} cards={notice.cards} itemId={entry.id} highlighted={highlighted} onOpen={onOpenRun} />
        {notice.rest && (
          <NotesBlock
            headline={notice.rest}
            count={notice.rest.count}
            body={notice.rest.body}
            suggestionIds={notice.suggestionIds}
            client={client}
            itemId={`${entry.id}:rest`}
          />
        )}
      </div>
    );
  } else {
    node = (
      <NotesBlock
        headline={notice}
        count={notice.count}
        body={notice.body}
        suggestionIds={notice.suggestionIds}
        client={client}
        itemId={entry.id}
        highlighted={highlighted}
      />
    );
  }
  return (
    <EntryBoundary fallback={fallback} gap={gap}>
      {node}
    </EntryBoundary>
  );
});

const styles = stylex.create({
  withCards: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
    width: "100%",
    minWidth: 0,
  },
  suggestions: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
  },
  suggestionRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  suggestionTitle: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: colors.ink,
    fontWeight: 500,
  },
});
