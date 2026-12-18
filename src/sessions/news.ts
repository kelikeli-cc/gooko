// What the assistant that hands a session its work hears about it besides its own delegations:
// - the person's own messages to the session (they often talk to it directly), shown by session_digest and before
//   send_to_session lets a message through, so the assistant does not act on what the person has already settled;
// - notes about a session the person has talked to since, which are no longer what to act on when they arrive;
// - a reply of the session that names the assistant with @ (`@Biscuit, please open a ticket`): handed to it even on a
//   turn the person started.

import type { CommandActor } from "../conversations.ts";
import { type FileRefRow, toFileObject } from "../files/types.ts";
import { projectUserText } from "../files/user-entry.ts";
import { clip, coalesceNotes, formatNotes } from "../gooko/helpers.ts";
import type { FileObject, ProjectedNotesHeadline, RunResultCard } from "../protocol.ts";
import { stripGookoComments } from "../shared/gooko-comments.ts";
import { ATTACHMENT_ONLY_LINES } from "../shared/message-format.ts";
import type { ConversationRow, EntryRow, NoteDetails, NotePriority, NoteRow, Store } from "../store.ts";
import { textOf } from "../store-format.ts";
import { runResultCard } from "./result-cards.ts";

export interface OwnerMessage {
  readonly seq: number;
  readonly at: number;
  readonly text: string;
}

/** The host's own time zone, the way notes write it (2026-12-04 19:05). */
const when = (at: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short" }).format(at);

function commandMessagesFor(store: Store, rows: readonly EntryRow[]): Map<string, string> {
  const keys = rows.map((r) => r.commandKey ?? "").filter(Boolean);
  if (keys.length === 0) return new Map();
  const meta = store.commandMetaBatch(keys);
  const out = new Map<string, string>();
  for (const [key, row] of meta) {
    if (row.commandMessage !== undefined) out.set(key, row.commandMessage);
  }
  return out;
}

/** The person's own messages among stored entries: user messages originated by the owner (not an assistant, system wake, or task handover). */
export function ownerMessages(rows: readonly EntryRow[], maxChars = 400, commandMessages?: ReadonlyMap<string, string>): OwnerMessage[] {
  const out: OwnerMessage[] = [];
  for (const row of rows) {
    const entry = row.entry as { type?: string; timestamp?: string; message?: { role?: string; content?: unknown } };
    if (entry?.type !== "message" || entry.message?.role !== "user") continue;
    if ((row.origin && row.origin !== "owner") || row.intent === "handover") continue;
    const raw = textOf(entry.message.content);
    const cmdMsg = row.commandKey ? commandMessages?.get(row.commandKey) : undefined;
    const text = stripGookoComments(
      projectUserText(raw, cmdMsg, {
        stripCommandKey: Boolean(row.commandKey),
      }),
    ).trim();
    out.push({ seq: row.seq, at: Date.parse(entry.timestamp ?? "") || 0, text: clip(text || "(attachments only)", maxChars) });
  }
  return out;
}

/** How much of what the person wrote goes along with the work an assistant hands out: one message, several. */
const MAX_BRIEF_WORDS_CHARS = 6000;
const MAX_HANDED_WORDS_CHARS = 12_000;
/** At most this many of the person's messages, and of the files they attached, go along. */
export const MAX_HANDED_MESSAGES = 8;
const MAX_HANDED_FILES = 6;
/** Between two of their messages: quoted, a paragraph break inside one message would look the same. */
const MESSAGE_BREAK = "\n\n---\n\n";

/** What of the person's own messages goes along with work handed out: their words, and the files they attached. */
export interface PersonWords {
  readonly said?: string;
  readonly files: readonly FileObject[];
}

/**
 * What the person wrote that `conversation`'s assistant is answering right now, word for word: their newest message,
 * when nothing since has ended that turn. Undefined when the turn began some other way (a note that woke the
 * assistant, another assistant's message, a routine's result) or their message was only attachments.
 */
export function personSaidThisTurn(store: Store, conversation: string): string | undefined {
  return personWords(store, conversation, undefined).said;
}

/**
 * The person's own messages in `conversation` that go along with work its assistant hands out, word for word:
 * `count` undefined is their message this turn (personSaidThisTurn), 0 none, n their last n messages here. With the
 * files those messages carried (authoritatively bound in `file_refs` as `upload`), newest first.
 */
export function personWords(store: Store, conversation: string, count: number | undefined): PersonWords {
  const rows =
    count === undefined
      ? [thisTurnMessage(store, conversation)].filter((row) => row !== undefined)
      : count <= 0
        ? []
        : store
            .latestUserMessages(conversation, 200)
            .filter((row) => ownerMessages([row]).length > 0)
            .slice(-Math.min(count, MAX_HANDED_MESSAGES));
  const cmdMessages = commandMessagesFor(store, rows);
  const refsByEntry: Map<string, FileRefRow[]> =
    rows.length > 0
      ? store.files.entryRefs(
          conversation,
          rows.map((r) => r.entryId),
        )
      : new Map();
  const budget = rows.length > 1 ? MAX_HANDED_WORDS_CHARS : MAX_BRIEF_WORDS_CHARS;
  const texts: string[] = [];
  const files: FileObject[] = [];
  const seenFileIds = new Set<string>();
  let used = 0;
  let full = false;
  // Newest first: the newest message always goes (cut to the budget); older ones go whole while they fit, and the
  // first that does not stops the words, so no message is missing from between the ones shown.
  for (const row of [...rows].reverse()) {
    const text = full ? undefined : ownerMessages([row], Number.POSITIVE_INFINITY, cmdMessages)[0]?.text;
    if (text && text !== "(attachments only)" && !ATTACHMENT_ONLY_LINES.has(text)) {
      const cost = text.length + (texts.length ? MESSAGE_BREAK.length : 0);
      if (!texts.length) {
        const kept = clip(text, budget - 1);
        texts.unshift(kept);
        used = kept.length;
      } else if (used + cost <= budget) {
        texts.unshift(text);
        used += cost;
      } else full = true;
    }
    const entryRefs = refsByEntry.get(row.entryId) ?? [];
    for (const ref of entryRefs) {
      if (ref.role !== "upload") continue;
      const file = toFileObject(ref);
      if (file && files.length < MAX_HANDED_FILES && !seenFileIds.has(file.id)) {
        seenFileIds.add(file.id);
        files.push(file);
      }
    }
  }
  return { ...(texts.length ? { said: texts.join(MESSAGE_BREAK) } : {}), files };
}

/** The person's newest message, while the turn it began is still the one running. */
function thisTurnMessage(store: Store, conversation: string): EntryRow | undefined {
  const newest = store.latestUserMessages(conversation, 1).at(-1);
  if (!newest || ownerMessages([newest]).length === 0) return undefined;
  const since = store.entriesAfter(conversation, newest.seq, 500);
  if (since.length >= 500) return undefined;
  // An assistant message that did not stop to call a tool ended the turn their message began. So did notes or a
  // routine's result that woke the assistant after it (that turn may have had no reply, when its run broke off).
  const ended = since.some((row) => {
    const entry = row.entry as { type?: string; customType?: string; details?: { mode?: string }; message?: { role?: string; stopReason?: string } };
    // Notes that came along with their message (mode "idle") are part of the turn it began.
    if (entry?.type === "custom_message")
      return (
        (entry.customType === "gooko-notes" && entry.details?.mode !== "idle") ||
        entry.customType === "gooko-routine-result" ||
        entry.customType === "gooko-job" ||
        entry.customType === "gooko-pr-follow"
      );
    return entry?.type === "message" && entry.message?.role === "assistant" && entry.message.stopReason !== "toolUse";
  });
  return ended ? undefined : newest;
}

/**
 * The first message of work an assistant hands out, with the person's own words under its brief: a session reads the
 * request as it was made, not only as it was retold. Left as it is when the brief already quotes them.
 */
export function briefWithPersonWords(brief: string, said: string | undefined): string {
  if (!said || brief.includes(said)) return brief;
  const quoted = said
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `${brief}\n\n---\nYour person's own words that led to this, word for word. The brief above is your task; this is for their wording and the details a retelling loses, not for taking on parts of it the brief did not give you.\n\n${quoted}`;
}

/** The messages as the assistant reads them: the newest few, with how many earlier ones are left out. */
export function ownerMessagesView(messages: readonly OwnerMessage[], max = 8): { said: { at: string; text: string }[]; earlier_not_shown?: number } {
  const shown = messages.slice(-max);
  return {
    said: shown.map((m) => ({ at: when(m.at), text: m.text })),
    ...(messages.length > shown.length ? { earlier_not_shown: messages.length - shown.length } : {}),
  };
}

const seenKey = (reader: string, session: string) => `owner-seen:${reader}:${session}`;

/**
 * What the person said to a session that `reader` (an assistant conversation) has not seen: after its own last message
 * there and after what it was last shown. `markSeen` records them as shown.
 */
export function unseenOwnerMessages(store: Store, sessionId: string, reader: string): { messages: OwnerMessage[]; firstLook: boolean; markSeen: () => void } {
  let after = Number(store.kvGet(seenKey(reader, sessionId)) ?? 0) || 0;
  const firstLook = after === 0;
  const recent = store.latestUserMessages(sessionId, 200);
  let wrote = false;
  for (let i = recent.length - 1; i >= 0 && recent[i]!.seq > after; i -= 1) {
    if (recent[i]!.origin === `assistant:${reader}`) {
      after = recent[i]!.seq;
      wrote = true;
      break;
    }
  }
  const filtered = recent.filter((r) => r.seq > after);
  const messages = ownerMessages(filtered, 400, commandMessagesFor(store, filtered));
  return {
    messages,
    /** It has neither written to the session nor been shown it: everything the person said there is new to it. */
    firstLook: firstLook && !wrote,
    markSeen: () => {
      const last = messages.at(-1);
      if (last) store.kvSet(seenKey(reader, sessionId), String(last.seq));
    },
  };
}

/** Where a session stands when a note about it is handed over. */
export interface SessionNow {
  readonly title: string;
  readonly running: boolean;
  /** The person's messages to it since the note was written. */
  readonly ownerSince: readonly OwnerMessage[];
}

interface NoteLike {
  readonly subject?: string | null;
  readonly text: string;
  readonly priority: NotePriority;
  readonly createdAt: number;
  readonly details?: NoteDetails;
}

/** What the agent is told after a worktree was added mid-session: where it is, and the setup still to run. */
export function worktreeReply(result: {
  readonly workspace: unknown;
  readonly setupCommand?: string;
  readonly setupStarted?: boolean;
  readonly copyError?: string;
}) {
  const { workspace } = result;
  const setup = result.setupCommand
    ? ` Its setup script has not run yet: run \`${result.setupCommand}\` before building or testing there.`
    : result.setupStarted
      ? " Its setup script is running in the background."
      : "";
  const copy = result.copyError ? ` Copying its ignored files (copyFiles / .worktreeinclude) failed: ${result.copyError}` : "";
  return {
    workspace,
    ...(result.setupCommand ? { setup_command: result.setupCommand } : {}),
    note: `Created isolated worktree at ${(workspace as { path: string; branch?: string }).path} on branch ${(workspace as { path: string; branch?: string }).branch}. Its AGENTS.md and skills load from the session's next turn.${copy}${setup}`,
  };
}

/** The note for a session's reply that names the assistant with @ on a turn it did not hand out. */
export function addressedNote(title: string, id: string, name: string, reply: string): string {
  return `Session "${title}" (${id}) wrote to you (@${name}) at the end of a turn you did not hand out. Last reply:\n${clip(reply, 1500)}`;
}

/**
 * Whether a reply names `name` with @ (`@Biscuit`, not `@Biscuits` or an e-mail address). Text written without
 * spaces (Chinese, Japanese) may run right up to it: only a Latin letter or digit continues the name or address.
 */
export function addressesName(text: string, name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const after = /[A-Za-z0-9_]$/.test(trimmed) ? "(?![A-Za-z0-9_])" : "";
  return new RegExp(`(?<![A-Za-z0-9_.@])@${escaped}${after}`, "i").test(text);
}

/**
 * Notes about a session brought up to date at hand-over. One the person has overtaken by talking to the session
 * directly becomes a line saying so (info: nothing to act on); one about a session running again says it is.
 * A session's request to the assistant (`addressedReply`, marked `addressed` in its details) stays as it is.
 */
export function refreshNotes<T extends NoteLike>(notes: readonly T[], now: (subject: string, since: number) => SessionNow | undefined): T[] {
  return notes.map((note) => {
    if (!note.subject || (note.details && "addressed" in note.details && note.details.addressed)) return note;
    const session = now(note.subject, note.createdAt);
    if (!session) return note;
    const last = session.ownerSince.at(-1);
    if (last) {
      const count = session.ownerSince.length;
      return {
        ...note,
        priority: "info",
        details: undefined, // its run is no longer what the person reads
        text:
          `Session "${session.title}" (${note.subject}): what it reported at ${when(note.createdAt)} is out of date. ` +
          `Your person has talked to it directly since (${count} message${count === 1 ? "" : "s"}; the latest, at ${when(last.at)}: "${clip(last.text, 300)}"), ` +
          `and it is ${session.running ? "running again" : "idle"} now. Do not act on the earlier report; get_session_digest shows where it stands.`,
      };
    }
    if (session.running) return { ...note, text: `${note.text}\n(It has been running again since; this was where it stood at ${when(note.createdAt)}.)` };
    return note;
  });
}

/** Notes handed over together: their text for the model, and what the person reads as their headline. */
export interface HandedNotesPart extends ProjectedNotesHeadline {
  readonly text: string;
  readonly count: number;
}

/**
 * What a batch of notes is about for the person, from the notes themselves (not their text): the first routine's
 * finding (its first line), else the first message from another person's Gooko.
 */
export function notesHeadline(notes: readonly Pick<NoteRow, "text" | "details">[]): ProjectedNotesHeadline {
  for (const note of notes) {
    if (note.details?.kind !== "routine") continue;
    const text =
      note.text
        .split("\n")
        .find((line) => line.trim())
        ?.trim() ?? "";
    if (text) return { finding: { title: note.details.routine, text } };
  }
  const member = notes.find((note) => note.details?.kind === "member")?.details;
  return member?.kind === "member" ? { member: { person: member.person, assistant: member.assistant } } : {};
}

/**
 * The notes to hand `row` (an assistant conversation, or a coding session its project notes), brought up to date. For a wake-up (`wake`) nothing is handed
 * over when no note is left to act on: the person took the session over meanwhile, and the notes wait for their next
 * message.
 */
export function takeNotes(
  store: Store,
  isRunning: (id: string) => boolean,
  row: ConversationRow,
  wake: boolean,
): { text: string; ids: number[]; cards?: RunResultCard[]; rest?: HandedNotesPart; suggestionIds?: string[] } & ProjectedNotesHeadline {
  const now = (subject: string, since: number): SessionNow | undefined => {
    const about = store.conversation(subject);
    if (about?.kind !== "session" || about.userId !== row.userId) return undefined;
    const latest = store.latestUserMessages(subject, 200, 0, since);
    return { title: about.title, running: isRunning(subject), ownerSince: ownerMessages(latest, 400, commandMessagesFor(store, latest)) };
  };
  store.reconcileNotes(row.id);
  const rawNotes = store.claimNotes(row.id, undefined, false); // what a claim takes, not claimed yet
  const notes = refreshNotes(rawNotes, now);
  if (wake && !notes.some((note) => note.priority === "action")) {
    // Persist owner-overtaken action->info demotions so BackgroundPump does not re-poke until new action notes arrive.
    const demoted = rawNotes.filter((n, i) => n.priority === "action" && notes[i]?.priority !== "action").map((n) => n.id);
    if (demoted.length > 0) store.demoteNotesToInfo(demoted);
    return { text: "", ids: [] };
  }
  const claimed = store.claimNotes(row.id);
  const text = formatNotes(notes);
  const ids = claimed.map((note) => note.id);
  // The runs the person reads as cards, one per conversation (its newest run); the other notes stay one line for them.
  const cards = new Map<string, RunResultCard>();
  const rest: NoteRow[] = [];
  const suggestionIds: string[] = [];
  for (const note of coalesceNotes(notes)) {
    if (note.details?.kind === "routine") {
      const suggestionId = note.details.suggestionId;
      if (suggestionId && !suggestionIds.includes(suggestionId)) suggestionIds.push(suggestionId);
      rest.push(note);
      continue;
    }
    const card = note.details && note.details.kind !== "member" ? runResultCard(store, note.details, note.createdAt) : undefined;
    if (!card) rest.push(note);
    else {
      cards.delete(card.conversationId);
      cards.set(card.conversationId, card);
    }
  }
  const extraSuggestions = suggestionIds.length ? { suggestionIds } : {};
  if (cards.size === 0) return { text, ids, ...notesHeadline(coalesceNotes(notes)), ...extraSuggestions };
  return {
    text,
    ids,
    cards: [...cards.values()],
    ...(rest.length ? { rest: { text: formatNotes(rest), count: rest.length, ...notesHeadline(rest) } } : {}),
    ...extraSuggestions,
  };
}

/**
 * send_to_session's hold: when the person has talked to the session since `reader` last wrote to it or was shown it,
 * the message is not sent this once and the reply shows what they said (sent again, it goes through). The first
 * message to a session the person started is not held: they likely just asked for it.
 */
export function holdForOwner(store: Store, isRunning: (id: string) => boolean, sessionId: string, reader: string) {
  const unseen = unseenOwnerMessages(store, sessionId, reader);
  if (unseen.messages.length === 0 || unseen.firstLook) return undefined;
  unseen.markSeen();
  return {
    sent: false,
    error:
      "Not sent: your person has talked to this session directly since your last message to it. Read what they said first; if your message still fits, send it again and it goes through.",
    running: isRunning(sessionId),
    your_person_said: ownerMessagesView(unseen.messages),
  };
}

/**
 * stop_session's guard: refuses to abort a running session when the owner is actively driving the current turn or has
 * unseen messages in the session (without marking them seen, unless `force=true` is passed after explicit approval).
 */
export function holdStopForOwner(
  store: Store,
  isRunning: (id: string) => boolean,
  sessionId: string,
  reader: string,
  isOwnerDriving?: (id: string) => boolean,
) {
  if (isOwnerDriving?.(sessionId)) {
    return {
      stopped: false,
      running: true,
      error:
        "Not stopped: your person is actively driving the current turn in this session. Confirm with them first, or call stop_session with force=true if they explicitly asked to stop it.",
    };
  }
  const unseen = unseenOwnerMessages(store, sessionId, reader);
  if (unseen.messages.length > 0 && !unseen.firstLook) {
    return {
      stopped: false,
      running: isRunning(sessionId),
      error:
        "Not stopped: your person has talked to this session directly since your last message to it. Read what they said first, or call stop_session with force=true if they explicitly asked to stop it.",
      your_person_said: ownerMessagesView(unseen.messages),
    };
  }
  // Fallback only when live actor tracking is unavailable: scan recent entries skipping system-origin wakes.
  if (!isOwnerDriving) {
    const recent = store.entries(sessionId, 50);
    for (let i = recent.length - 1; i >= 0; i -= 1) {
      const row = recent[i]!;
      const entry = row.entry as { type?: string; message?: { role?: string; content?: unknown } };
      if (entry?.type !== "message" || entry.message?.role !== "user") continue;
      if (row.origin === "system" || row.intent === "handover") continue;
      if (!row.origin || row.origin === "owner") {
        return {
          stopped: false,
          running: true,
          error:
            "Not stopped: your person is actively driving the current turn in this session. Confirm with them first, or call stop_session with force=true if they explicitly asked to stop it.",
        };
      }
      break;
    }
  }
  return undefined;
}

/** For session_digest: what the person said to the session that this assistant has not seen yet (then seen). */
export function yourPersonSaid(store: Store, row: ConversationRow, sessionId: string): { your_person_said_since_you?: ReturnType<typeof ownerMessagesView> } {
  if (row.kind !== "main" && row.kind !== "assistant") return {};
  const unseen = unseenOwnerMessages(store, sessionId, row.id);
  if (unseen.messages.length === 0) return {};
  unseen.markSeen();
  return { your_person_said_since_you: ownerMessagesView(unseen.messages) };
}

/**
 * The note for a session reply that names the assistant which opened the session with @, on a turn that assistant took
 * no part in (the person's, or Gooko's own PR follow-up); undefined for any other reply.
 */
export function addressedReply(
  row: ConversationRow,
  reason: string,
  actors: readonly CommandActor[],
  reply: string | undefined,
  openerName: () => string,
): string | undefined {
  if (row.origin !== "gooko" || !reply || (reason !== "owner_turn" && reason !== "owner_ask_user" && reason !== "no_delegation")) return undefined;
  if (actors.some((actor) => actor.kind === "assistant" && actor.conversationId === row.ownerConversation)) return undefined;
  const name = openerName();
  return addressesName(reply, name) ? addressedNote(row.title, row.id, name, reply) : undefined;
}
