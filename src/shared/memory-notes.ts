// The notes a long-term conversation's compactions leave in memory/conversation-notes.md (extensions/long-term-memory.ts), and the
// ledger of the ones the memory tidy-up (src/memory/dream.ts) has already taken: a summary of Pi's own carries the old
// `## To remember` lines over from the one before it, and a line taken out of the notes must not come back.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { safeSlice } from "./message-format.ts";

/**
 * What belongs in long-term memory, the same for the reminder before a compaction, the summary's `## To remember` and the
 * tidy-up (docs/memory.md): what changes later behavior, not the record of a task.
 */
export const MEMORY_WORTH =
  "Keep only what will make the assistant act better later or spare the person repeating themselves: preferences and corrections (with why), lasting decisions, stable facts about people and systems, pitfalls and how to avoid them, and where to find things (e.g. which ticket or doc holds a design). " +
  "Leave out how far a task has got and choices made for a single ticket or PR (that lives in the ticket, PR or session), snapshots that will change (prices, statuses, episode counts, what is not out yet), what can be looked up again, ideas nobody adopted, and unverified hearsay. " +
  "Saving nothing is a normal outcome.";

/**
 * What a key or token looks like: nothing matching goes into a memory file (the tidy-up, the capture, a compaction's
 * notes, project notes).
 */
export const SECRET_LIKE = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(sk|rk)-[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
];

/** Whether `text` holds anything shaped like a key or token (`SECRET_LIKE`). */
export const looksSecret = (text: string) => SECRET_LIKE.some((pattern) => pattern.test(text));

/** The longest a note in the notes file is, its source mark included. */
export const NOTE_MAX_CHARS = 300;

export const NOTES_FILE = "conversation-notes.md";
export const NOTES_TITLE = "# Noted in conversations";
/** A dot file: left out of the memory index and the memory search, versioned and moved with the home. */
const SEEN_FILE = ".notes-seen";

export const notesPath = (home: string) => join(home, "memory", NOTES_FILE);
export const seenPath = (home: string) => join(home, "memory", SEEN_FILE);

/** A note's key: its words, whatever the spacing and whatever messages it cites (its source marks). */
export function noteKey(line: string): string {
  const words = line
    .split("\n")
    .map((part) => splitSourceMark(part).text)
    .join("\n");
  return createHash("sha256").update(words.trim().replace(/\s+/g, " ")).digest("hex").slice(0, 16);
}

/** The keys of the notes the tidy-up has taken (merged, dropped or looked at and left). */
export function readSeen(home: string): Set<string> {
  try {
    return new Set(
      readFileSync(seenPath(home), "utf8")
        .split("\n")
        .filter((line) => /^[0-9a-f]{16}$/.test(line)),
    );
  } catch {
    return new Set();
  }
}

/**
 * The notes of the notes file with the lines each takes up: a `- …` line and the indented lines under it (a follow-up
 * written below a note belongs to it); an indented line with no note above it in its section is a note of its own.
 */
export function noteBlocks(lines: readonly string[]): { readonly text: string; readonly lines: number[] }[] {
  const notes: { text: string; lines: number[] }[] = [];
  let open: { text: string; lines: number[] } | undefined;
  lines.forEach((raw, index) => {
    const line = raw.trimEnd();
    if (/^- \S/.test(line) || (!open && /^\s+\S/.test(line))) {
      open = { text: line, lines: [index] };
      notes.push(open);
    } else if (open && /^\s+\S/.test(line)) {
      open.text += `\n${line}`;
      open.lines.push(index);
    } else if (line) open = undefined; // a heading or other text ends a note; a blank line does not
  });
  return notes;
}

/** The notes of the notes file, each with its indented lines. */
export function noteLines(text: string): string[] {
  return noteBlocks(text.split("\n")).map((note) => note.text);
}

/**
 * A note's sources: the `#seq` numbers of the messages it came from, written at the end of its line as `[#812]` or
 * `[#812, #815]` by the capture and kept by the tidy-up where the fact lands, so the original can be read again
 * (`read_history`). Square brackets, because `(#812)` is how a pull request or issue is referred to.
 */
const SOURCE_MARK = /\s*[[［](#\d+(?:\s*[,，]\s*#\d+)*)[\]］]\s*[.。]?\s*$/;
const SOURCE_MARKS = /\s*[[［]#\d+(?:\s*[,，]\s*#\d+)*[\]］]/g;
/** At most this many marks on one fact: the newest. */
export const MAX_SOURCE_MARKS = 3;

const markSeqs = (mark: string) => [...mark.matchAll(/#(\d+)/g)].map((m) => Number(m[1])).filter((seq) => Number.isSafeInteger(seq) && seq > 0);

/** A line without the source mark at its end, and the numbers in that mark. */
export function splitSourceMark(line: string): { readonly text: string; readonly seqs: number[] } {
  const match = SOURCE_MARK.exec(line);
  return match ? { text: line.slice(0, match.index).trimEnd(), seqs: markSeqs(match[1]!) } : { text: line, seqs: [] };
}

/** The numbers of the source marks at the ends of a note's lines. */
export function sourceSeqs(note: string): number[] {
  return note.split("\n").flatMap((line) => splitSourceMark(line).seqs);
}

/** Text without its source marks (what is searched: a seq is not a word of the fact). */
export const withoutSourceMarks = (text: string) => text.replace(SOURCE_MARKS, "");

/** ` [#812, #815]` for the newest `MAX_SOURCE_MARKS` numbers, in order; empty for none. */
export function formatSourceMark(seqs: readonly number[]): string {
  const kept = [...new Set(seqs)].sort((a, b) => a - b).slice(-MAX_SOURCE_MARKS);
  return kept.length ? ` [${kept.map((seq) => `#${seq}`).join(", ")}]` : "";
}

/** Local calendar date (`YYYY-MM-DD`) so summaries and memory notes match the host Mac's timezone, not UTC. */
export function localDate(at = new Date()): string {
  return at.toLocaleDateString("en-CA");
}

export function isCalendarDate(date: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

/**
 * A line in the shape of a note, or undefined when it is none: `- YYYY-MM-DD <words>`, the date a real one no later
 * than `today`, on one line, at most `NOTE_MAX_CHARS` long with its source mark (a longer one is clipped before the
 * mark). With `sources`, only the marks that point into them are kept. "- (none)", "- 暂无" or "- N/A" carry no date,
 * so they are no notes, whatever the language.
 */
export function noteLine(raw: string, today: string, sources?: ReadonlySet<number>): string | undefined {
  const match = /^-\s+(\d{4}-\d{2}-\d{2})\s+(.+)$/.exec(raw.replace(/\s+/g, " ").trim());
  if (!match) return undefined;
  const date = match[1]!;
  if (!isCalendarDate(date) || date > today) return undefined;
  const marked = splitSourceMark(match[2]!);
  if (marked.text.length < 2) return undefined;
  const mark = formatSourceMark(sources ? marked.seqs.filter((seq) => sources.has(seq)) : marked.seqs);
  const full = `- ${date} ${marked.text}`;
  const room = NOTE_MAX_CHARS - mark.length;
  return `${full.length > room ? `${safeSlice(full, 0, room - 1).trimEnd()}…` : full}${mark}`;
}

/**
 * Adds `lines` to memory/conversation-notes.md under today's local date, leaving out ones already there and ones the
 * memory tidy-up has already taken out of it. Every writer of the file comes through here (the capture, a
 * compaction's `## To remember`), so here is where a line is checked: one shaped like a secret or not shaped like a
 * note (`noteLine`) is dropped, and `log` is told how many, never what they said.
 */
export function saveRemembered(home: string, lines: readonly string[], today = localDate(), log: (line: string) => void = console.warn): number {
  const notes: string[] = [];
  let secret = 0;
  let unshaped = 0;
  for (const line of lines) {
    if (looksSecret(line)) {
      secret += 1;
      continue;
    }
    const note = noteLine(line, today);
    if (note) notes.push(note);
    else unshaped += 1;
  }
  if (secret || unshaped) log(`memory-notes dropped ${secret} line(s) shaped like a secret and ${unshaped} not shaped like a dated note`);
  const file = notesPath(home);
  const existing = existsSync(file) ? readFileSync(file, "utf8") : "";
  const seen = readSeen(home);
  // Already there: the same words, whatever messages they cite.
  for (const note of noteLines(existing)) seen.add(noteKey(note));
  const fresh = notes.filter((line) => {
    const key = noteKey(line);
    if (existing.includes(line) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (fresh.length === 0) return 0;
  mkdirSync(dirname(file), { recursive: true });
  if (!existing) writeFileSync(file, `${NOTES_TITLE}\n`);
  appendFileSync(file, `\n## ${today}\n\n${fresh.join("\n")}\n`);
  return fresh.length;
}
