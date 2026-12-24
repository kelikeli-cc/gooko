// A conversation's file, opened: what it has is read once, and each entry stored from then on is told in order.
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { AgentDoc, type CommitChange, type Conversation, Harness, type HarnessOptions, type JsonObject } from "@earendil-works/pi-durable";
import { CodemodeStoreDoc } from "@earendil-works/pi-durable/codemode";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { ctx } from "./core.ts";
import { sessionDraft, Transcript } from "./transcript.ts";

export interface StoreOptions extends HarnessOptions {
  readonly file: string;
  readonly cwd: string;
  /** For a conversation that does not exist yet. */
  readonly id: string;
}

interface ScriptWrites {
  readonly set: JsonObject;
  readonly delete: readonly string[];
}

export interface OpenedStore {
  readonly harness: Harness;
  readonly root: Conversation;
  readonly transcript: Transcript;
  /** The tools a search loaded; undefined in a conversation from before Durable kept them. */
  readonly loaded: readonly string[] | undefined;
}

export async function openStore({ file, cwd, id, ...options }: StoreOptions): Promise<OpenedStore> {
  const transcript = new Transcript(file);
  const harness = await Harness.open(await openNodeSqliteStorage(file), { ...options, env: () => new NodeExecutionEnv({ cwd }) }, ctx);
  const root = await harness.root(ctx);
  if ((await root.entries({ order: "ascending" }, 1, undefined, ctx)).items.length === 0) {
    const header = { version: 3, id, timestamp: new Date().toISOString(), cwd };
    await root.commit((tx) => tx.appendEntry(root.id, sessionDraft(header)), ctx);
  }
  let cursor: Parameters<typeof root.entries>[2];
  do {
    const page = await root.entries({ order: "ascending" }, 500, cursor, ctx);
    for (const record of page.items) transcript.add(record);
    cursor = page.next;
  } while (cursor !== undefined);
  await keepScriptValues(harness, root, transcript);
  const tools = (await harness.snapshot(AgentDoc, root.id, ctx))?.modelTools;
  return { harness, root, transcript, loaded: tools && "add" in tools ? tools.add : undefined };
}

/** What scripts kept with `store()` before Durable ran them is in the conversation's entries: they can still `load()` it. */
async function keepScriptValues(harness: Harness, root: Conversation, transcript: Transcript): Promise<void> {
  const kept = transcript
    .getBranch()
    .flatMap((entry) => (entry.type === "custom" && entry.customType === "codemode-store" ? [entry.data as ScriptWrites] : []));
  if (kept.length === 0 || (await harness.snapshot(CodemodeStoreDoc, root.id, ctx)) !== undefined) return;
  const values = new Map<string, JsonObject[string]>();
  for (const { set, delete: gone } of kept) {
    for (const key of gone) values.delete(key);
    for (const [key, value] of Object.entries(set)) values.set(key, value);
  }
  await root.commit(async (tx) => void Object.assign((await tx.doc(CodemodeStoreDoc, root.id)).values, Object.fromEntries(values)), ctx);
}

export interface StoreObserver {
  /** New entries, in the order the conversation has them. */
  stored(entries: readonly SessionEntry[]): void;
  /** All that one commit changed, after its entries. */
  committed(changes: readonly CommitChange[]): void;
  /** It takes nothing any more, or what it has is not known here. */
  onBroken(error: unknown): void;
}

export function observe({ harness, transcript }: OpenedStore, on: StoreObserver): void {
  harness.observeCommits({
    advance: ({ changes }) => {
      for (const change of changes) {
        if (change.type !== "entry") continue;
        // An observer that throws hears of nothing any more: the conversation would go on without what is stored.
        try {
          on.stored(transcript.add(change.value));
        } catch (error) {
          on.onBroken(error);
        }
      }
      on.committed(changes);
    },
    end: (end) => on.onBroken(end.kind === "failed" ? end.error : end.kind),
  });
}
