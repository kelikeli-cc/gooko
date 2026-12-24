// Fills the transcript of a conversation from its store, and keeps it up with what is stored from then on.
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Conversation, Harness } from "@earendil-works/pi-durable";
import { ctx } from "./core.ts";
import { sessionDraft, type Transcript } from "./transcript.ts";

const PAGE = 500;
type Changes = Parameters<Parameters<Harness["observeCommits"]>[0]["advance"]>[0]["changes"];

export async function readHistory(root: Conversation, transcript: Transcript): Promise<void> {
  let cursor: Parameters<Conversation["entries"]>[2];
  do {
    const page = await root.entries({ order: "ascending" }, PAGE, cursor, ctx);
    for (const record of page.items) transcript.add(record);
    cursor = page.next;
  } while (cursor !== undefined);
}

export interface Follower {
  readonly stored: (entries: readonly SessionEntry[]) => void;
  /** All of a commit; its entries were told before. */
  readonly committed: (changes: Changes) => void;
  /** The transcript no longer has what the store has, or the store takes nothing any more. */
  readonly broken: (error: unknown) => void;
}

export function followHistory(harness: Harness, transcript: Transcript, { stored, committed, broken }: Follower): void {
  harness.observeCommits({
    advance: ({ changes }) => {
      for (const change of changes) {
        if (change.type !== "entry") continue;
        // An observer that throws hears of nothing any more: the conversation would go on without what is stored.
        try {
          stored(transcript.add(change.value));
        } catch (error) {
          broken(error);
        }
      }
      committed(changes);
    },
    end: (end) => broken(end.kind === "failed" ? end.error : end.kind),
  });
}

/** The first entry of a conversation, unless it has one. */
export async function writeHeader(root: Conversation, transcript: Transcript, of: { readonly id: string; readonly cwd: string }): Promise<void> {
  if (transcript.getHeader()) return;
  const header = { version: 3, id: of.id, timestamp: new Date().toISOString(), cwd: of.cwd };
  await root.commit((tx) => tx.appendEntry(root.id, sessionDraft(header)), ctx);
}
