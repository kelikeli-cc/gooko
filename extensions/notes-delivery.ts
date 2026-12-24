// Notes handed to a conversation on the turn its person starts. An assistant also wakes up to action notes
// (`gooko-wake`); a coding session only reads them here, so a project note added while it ran (dialog-projects.ts)
// reaches it with the person's next message.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { formatLocalNow } from "./client-context.ts";

type HostCall = <T>(ctx: ExtensionContext, method: string, payload: unknown) => Promise<T | undefined>;

/** Notes from the server (`takeNotes`, src/sessions/news.ts). */
// The note ids ride along in details: the server marks the notes delivered once this message is stored.
// The cards (`details.cards`, src/sessions/result-cards.ts) show the person each run's reply and screenshots: the model is
// told so, and the details never reach it.
// `finding` / `member` (also on `rest`): what the person reads as the notes' headline, from the notes themselves.
export interface HandedNotes {
  text: string;
  ids: number[];
  cards?: unknown[];
  rest?: { text: string; count: number; finding?: unknown; member?: unknown };
  suggestionIds?: string[];
  finding?: unknown;
  member?: unknown;
}

const CARDS_SHOWN =
  "Your person sees each session or assistant result above as a card with its reply as written and its screenshots. Do not repeat or summarize it. " +
  "Write only what the card does not say: whether it did what was asked, problems you notice, what several results mean together, the next step. " +
  "With nothing to add, one short line is enough.";

/** Wraps notes from the server as the custom message the model sees. */
export const idleNotesMessage = (notes: HandedNotes) => {
  const now = formatLocalNow();
  const header = `[Gooko notes] Background updates while you were idle (current time: ${now}). Each item carries its own past timestamp—do not mistake old note timestamps for the current time. Prioritize answering your person's actual message; only mention these updates briefly if relevant or urgent, but do what a session sent you to act on:`;
  const cards = notes.cards?.length ? notes.cards : undefined;
  return {
    customType: "gooko-notes",
    content: `${header}\n\n${notes.text}${cards ? `\n\n${CARDS_SHOWN}` : ""}`,
    display: true,
    details: {
      noteIds: notes.ids,
      mode: "idle" as const,
      ...(cards ? { cards, ...(notes.rest ? { rest: notes.rest } : {}) } : {}),
      ...(notes.suggestionIds?.length ? { suggestionIds: notes.suggestionIds } : {}),
      ...(notes.finding ? { finding: notes.finding } : {}),
      ...(notes.member ? { member: notes.member } : {}),
    },
  };
};

/** Hands a coding session its notes along with the next message its person sends. */
export function readNotesOnOwnerTurns(pi: ExtensionAPI, host: HostCall): void {
  pi.on("before_agent_start", async (event, ctx) => {
    if (ctx.mode !== "rpc" || event.messageType !== "user") return undefined;
    const notes = await host<HandedNotes>(ctx, "notes", {});
    return notes?.text ? { message: idleNotesMessage(notes) } : undefined;
  });
}
