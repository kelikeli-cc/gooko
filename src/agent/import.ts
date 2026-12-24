// Conversations from before pi-durable are JSONL files that Pi wrote. The first time one goes on, it is copied into a
// store of its own beside the file, every entry with its id and time; the file itself stays as it was.
import { existsSync, renameSync, rmSync } from "node:fs";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { type SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import { createRegistry, type EntryDraft, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { type AgentMessage, compactionDrafts, entryDraft, messageDraft, sessionDraft, Transcript } from "./transcript.ts";

const DURABLE_ROLES = new Set(["user", "assistant", "system", "toolResult"]);

function draftsOf(entry: SessionEntry, transcript: Transcript): EntryDraft[] {
  const { id, timestamp } = entry;
  if (entry.type === "message" && DURABLE_ROLES.has(entry.message.role)) {
    // An answer that failed before it began was once written without content.
    const message = (entry.message as { content?: unknown }).content ? entry.message : ({ ...entry.message, content: [] } as AgentMessage);
    return [messageDraft(message, { original: { id, timestamp } })];
  }
  return entry.type === "compaction" ? compactionDrafts(entry, transcript) : [entryDraft(entry, transcript)];
}

/** Whether an entry names an earlier one, which must be stored by then. */
const pointsBack = (entry: SessionEntry) => entry.type === "compaction" || entry.type === "context_edit";

/**
 * The store of a conversation kept in `file`: that file, or for an old one a copy beside it. The server names the old
 * file until it has heard of the copy, so one that is there already is not taken: it is from before a roll-back, after
 * which the old file went on, or from a start that never got to answer.
 */
export async function storeOf(file: string): Promise<string> {
  if (!file.endsWith(".jsonl")) return file;
  const name = file.replace(/\.jsonl$/, "");
  let store = `${name}.sqlite`;
  for (let copy = 2; existsSync(store); copy += 1) store = `${name}-${copy}.sqlite`;
  const unfinished = `${store}.new`;
  dropStore(unfinished);
  await copy(SessionManager.open(file), unfinished);
  renameSync(unfinished, store);
  return store;
}

/** Removes a store and what SQLite keeps beside it. */
export function dropStore(file: string): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${file}${suffix}`, { force: true });
}

async function copy(old: SessionManager, file: string): Promise<void> {
  const harness = await Harness.open(await openNodeSqliteStorage(file), { models: createModels(), registry: createRegistry() }, ctx);
  try {
    const root = await harness.root(ctx);
    const transcript = new Transcript(file);
    harness.observeCommits({
      advance: ({ changes }) => {
        for (const change of changes) if (change.type === "entry") transcript.add(change.value);
      },
      end: () => {},
    });
    const store = (entries: readonly SessionEntry[], first: readonly EntryDraft[] = []) => {
      const drafts = [...first, ...entries.flatMap((entry) => draftsOf(entry, transcript))];
      return root.commit(async (tx) => {
        for (const draft of drafts) await tx.appendEntry(root.id, draft);
      }, ctx);
    };
    const { type: _type, ...header } = old.getHeader()!;
    await store([], [sessionDraft(header)]);
    let waiting: SessionEntry[] = [];
    for (const entry of old.getBranch()) {
      if (pointsBack(entry)) {
        await store(waiting);
        await store([entry]);
        waiting = [];
      } else waiting.push(entry);
    }
    await store(waiting);
  } finally {
    await harness.close(ctx);
  }
}
