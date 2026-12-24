// A conversation's file, opened: what it has is read once, and each entry stored from then on is told in order.
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { type Conversation, Harness, type HarnessOptions, type Registry } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { ctx, HARNESS } from "./core.ts";
import { sessionDraft, Transcript } from "./transcript.ts";

export interface StoreOptions {
  readonly file: string;
  readonly cwd: string;
  /** For a conversation that does not exist yet. */
  readonly id: string;
  readonly models: HarnessOptions["models"];
  readonly registry: Registry;
  readonly onProblem: (error: unknown) => void;
  /** New entries, in the order the conversation has them. */
  readonly stored: (entries: readonly SessionEntry[]) => void;
  /** It takes nothing any more, or what it has is not known here. */
  readonly onBroken: (error: unknown) => void;
}

export async function openStore(options: StoreOptions): Promise<{ harness: Harness; root: Conversation; transcript: Transcript }> {
  const { file, models, registry, onProblem } = options;
  const transcript = new Transcript(file);
  const harness = await Harness.open(
    await openNodeSqliteStorage(file),
    { models, registry, settings: HARNESS, onReport: ({ error }) => onProblem(error) },
    ctx,
  );
  const root = await harness.root(ctx);
  let cursor: Parameters<typeof root.entries>[2];
  do {
    const page = await root.entries({ order: "ascending" }, 500, cursor, ctx);
    for (const record of page.items) transcript.add(record);
    cursor = page.next;
  } while (cursor !== undefined);
  harness.observeCommits({
    advance: ({ changes }) => {
      for (const change of changes) {
        if (change.type !== "entry") continue;
        // An observer that throws hears of nothing any more: the conversation would go on without what is stored.
        try {
          options.stored(transcript.add(change.value));
        } catch (error) {
          options.onBroken(error);
        }
      }
    },
    end: (end) => options.onBroken(end.kind === "failed" ? end.error : end.kind),
  });
  if (!transcript.getHeader()) {
    const header = { version: 3, id: options.id, timestamp: new Date().toISOString(), cwd: options.cwd };
    await root.commit((tx) => tx.appendEntry(root.id, sessionDraft(header)), ctx);
  }
  return { harness, root, transcript };
}
