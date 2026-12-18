// Notes a routine could not send because it had reached its limit for the day (`ScheduleInfo.notifyLimit`). They are
// kept in one small file per person, which every routine run can read (`$GOOKO_HELD_NOTES`): the morning brief takes
// them from there, so a busy afternoon's third finding is in tomorrow's brief instead of lost. A file, not a queue:
// nothing else needs to know about them.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { GookoHome } from "../home.ts";
import { personDataDir } from "../people.ts";

/** A held note that no brief picked up is dropped after this long. */
const KEEP_MS = 48 * 3600_000;
const MAX_NOTES = 20;
const MAX_BODY_CHARS = 600;

export const heldNotesPath = (home: Pick<GookoHome, "root">, userId: string): string => join(personDataDir(home, userId), "routines", "held-notes.md");

const stamp = (at: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short" }).format(at);
/** One note a line: `- 2026-12-11 15:10 [Daytime check] Title: what it said`. */
const LINE = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) /;

function fresh(path: string, now: number): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => {
      const at = LINE.exec(line)?.[1];
      return at !== undefined && now - new Date(at.replace(" ", "T")).getTime() < KEEP_MS;
    });
}

/** Drops what has waited too long. Called as a routine run starts, so what it reads is current. */
export function pruneHeldNotes(home: Pick<GookoHome, "root">, userId: string, now = Date.now()): void {
  const path = heldNotesPath(home, userId);
  if (!existsSync(path)) return;
  const kept = fresh(path, now);
  writeFileSync(path, kept.length ? `${kept.join("\n")}\n` : "");
}

/**
 * Hands the held notes to the brief starting now, as its own copy in `dir`, and leaves an empty list behind: a note
 * held while it runs waits for the next brief instead of being lost to a brief that empties the shared file.
 */
export function takeHeldNotes(home: Pick<GookoHome, "root">, userId: string, dir: string): string {
  const taken = join(dir, "held-notes.md");
  const path = heldNotesPath(home, userId);
  // Taken once a run: a brief whose agent restarts keeps the notes it was given.
  if (!existsSync(taken) && existsSync(path)) {
    mkdirSync(dir, { recursive: true });
    renameSync(path, taken);
  }
  return taken;
}

/** Keeps a note that was not sent, for the next brief. */
export function holdNote(home: Pick<GookoHome, "root">, userId: string, note: { routine: string; title: string; body: string }, now = Date.now()): void {
  const path = heldNotesPath(home, userId);
  mkdirSync(dirname(path), { recursive: true });
  const oneLine = (text: string, max: number) => {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max)}…` : flat;
  };
  const line = `- ${stamp(now)} [${oneLine(note.routine, 80)}] ${oneLine(note.title, 120)}: ${oneLine(note.body, MAX_BODY_CHARS)}`;
  writeFileSync(path, `${[...fresh(path, now), line].slice(-MAX_NOTES).join("\n")}\n`);
}
