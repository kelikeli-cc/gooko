// Reads the file of a conversation without taking it over: its agent may have it open.
import { DatabaseSync } from "node:sqlite";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { Transcript } from "./transcript.ts";

/** What is said and done in the conversation kept in `file`, oldest first. The table is pi-durable's own, whose version is pinned. */
export function readSession(file: string): SessionEntry[] {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const transcript = new Transcript(file);
    for (const { record } of db.prepare("SELECT record FROM entries ORDER BY id").iterate()) transcript.add(JSON.parse(record as string) as EntryRecord);
    return transcript.getEntries();
  } finally {
    db.close();
  }
}
