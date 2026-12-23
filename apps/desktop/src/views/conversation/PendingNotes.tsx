// What happened in the background that this assistant has not read yet (a session it handed out stopped, a routine
// found something): the same quiet line the notes become once it reads them, at the end of the conversation, marked
// unread. A note about a conversation opens it.

import * as stylex from "@stylexjs/stylex";
import { memo } from "react";
import { colors } from "@/theme/tokens.stylex";
import { type GookoClient, type PendingNoteSummary, useClient } from "../../client.ts";
import { useClock } from "../../clock.ts";
import { useGookoIdentity } from "../../components/GookoIdentity.tsx";
import { useT } from "../../i18n.ts";
import { SuggestionInlineActions } from "../tasks/SuggestionInlineActions.tsx";
import { NotesLine, usePendingNotesHeadline } from "./NotesLine.tsx";

export const PendingNotes = memo(function PendingNotes({
  client,
  conversationId,
  notes,
  onSelectConversation,
}: {
  client: GookoClient;
  conversationId: string;
  notes: readonly PendingNoteSummary[];
  onSelectConversation?: (id: string) => void;
}) {
  const t = useT();
  const clock = useClock();
  const headline = usePendingNotesHeadline();
  const known = useClient(client, () => client.conversations);
  const tasks = useClient(client, () => client.tasks);
  const suggestions = useClient(client, () => client.suggestions);
  const own = useGookoIdentity();
  if (notes.length === 0) return null;
  const self = known.find((c) => c.id === conversationId);
  // A coding session takes its notes with the person's next message; its title would read as what the note is about.
  const tag = self?.kind === "session" ? t("chat.notesNextMessage") : t("chat.notesUnread", { name: self?.title || own.name });
  return (
    <NotesLine label={headline(notes)} tag={tag}>
      {notes.map((note) => {
        const target = note.subject && [...known, ...tasks].some((c) => c.id === note.subject) ? note.subject : undefined;
        const waitingSuggestion = note.suggestionId ? suggestions.find((s) => s.id === note.suggestionId) : undefined;
        return (
          <div key={note.id} {...stylex.props(local.row)}>
            <span {...stylex.props(local.time)}>{clock.time(note.createdAt)}</span>
            <span {...stylex.props(local.text)}>{note.routine ? t("chat.findingLine", { title: note.routine, text: note.text }) : note.text}</span>
            {waitingSuggestion && <SuggestionInlineActions client={client} suggestionId={waitingSuggestion.id} onOpenConversation={onSelectConversation} />}
            {target && onSelectConversation && (
              <button type="button" {...stylex.props(local.open)} onClick={() => onSelectConversation(target)}>
                {t("chat.notesOpen")}
              </button>
            )}
          </div>
        );
      })}
    </NotesLine>
  );
});

const local = stylex.create({
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: 8,
  },
  time: {
    flexShrink: 0,
    fontSize: 11.5,
    fontVariantNumeric: "tabular-nums",
    color: colors.muted,
  },
  text: {
    flexGrow: 1,
    minWidth: 0,
    overflowWrap: "anywhere",
  },
  open: {
    flexShrink: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: 12,
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
  },
});
