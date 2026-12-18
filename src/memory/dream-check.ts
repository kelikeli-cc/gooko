// The server's checks of a memory tidy-up pass (src/memory/dream.ts, docs/memory.md) before anything is applied: no
// file deleted, no topic file cut by more than a quarter, nothing that looks like a key, and notes only deleted from
// the notes file (a note the pass rewrote is traced back to the one it came from, or the pass is refused).

import { join } from "node:path";
import type { LocalText } from "../client-errors.ts";
import { NOTES_FILE, noteBlocks, noteKey, noteLines, SECRET_LIKE, splitSourceMark } from "../shared/memory-notes.ts";

const NOTES_REL = join("memory", NOTES_FILE);
const MAX_LOSS = 0.25;
/** A rewritten note is traced back to the line it came from when this share of its character pairs is in that line… */
const REWRITE_SHARE = 0.6;
/** …no other note comes this close to it… */
const REWRITE_MARGIN = 0.2;
/** …it still is this much of that line (a few words shared with a long note do not make it that note)… */
const REWRITE_KEPT = 0.3;
/** …and what it has besides is not out of another note (two notes merged into one line): fewer pairs than this. */
const REWRITE_FOREIGN_PAIRS = 4;
/** Too short to trace: a line with fewer pairs than this, its dates aside. */
const REWRITE_MIN_PAIRS = 8;
/** A file this small may lose more: merging three lines of a duplicate into one is a third of it. */
const LOSS_MIN_LINES = 8;

const factLines = (text: string) => text.split("\n").filter((line) => line.trim() && !/^#{1,6}\s/.test(line.trim())).length;

/** What is wrong with a pass's result, or undefined: deleted files, topic files cut short, lines that look like keys. */
export function checkDream(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): LocalText | undefined {
  let totalBefore = 0;
  let totalAfter = 0;
  for (const [path, old] of before) {
    const now = after.get(path);
    if (now === undefined) return { en: `deleted ${path}`, zh: `删掉了 ${path}` };
    if (path === NOTES_REL) continue;
    const was = factLines(old);
    const is = factLines(now);
    totalBefore += was;
    totalAfter += is;
    if (was >= LOSS_MIN_LINES && is < was * (1 - MAX_LOSS)) return { en: `cut ${path} from ${was} to ${is} lines`, zh: `${path} 从 ${was} 行删到了 ${is} 行` };
  }
  // Over all topic files, also small ones: merging one duplicate line is fine, emptying them is not.
  if (totalBefore - totalAfter > 1 && totalAfter < totalBefore * (1 - MAX_LOSS)) {
    return { en: `cut the topic files from ${totalBefore} to ${totalAfter} lines`, zh: `主题文件从 ${totalBefore} 行删到了 ${totalAfter} 行` };
  }
  for (const [path, now] of after) {
    if (path === NOTES_REL) continue;
    const old = new Set((before.get(path) ?? "").split("\n"));
    const added = now.split("\n").filter((line) => !old.has(line));
    if (added.some((line) => SECRET_LIKE.some((pattern) => pattern.test(line))))
      return { en: `wrote something that looks like a key into ${path}`, zh: `${path} 里写进了像密钥的内容` };
  }
  return undefined;
}

/**
 * The pairs of neighbouring characters of a note's text, without its list marks, its spacing and its dates (every
 * note of a day has the same ones, and a converted date is the same in any note that mentions that day).
 */
function charPairs(text: string): Set<string> {
  const pairs = new Set<string>();
  for (const line of text.split("\n")) {
    const bare = splitSourceMark(line)
      .text.replace(/^\s*-\s*/, "")
      .replace(/\d{4}-\d{2}-\d{2}/g, "")
      .replace(/\s+/g, "");
    for (let i = 0; i + 1 < bare.length; i++) pairs.add(bare.slice(i, i + 2));
  }
  return pairs;
}

const sharedPairs = (mine: ReadonlySet<string>, theirs: ReadonlySet<string>) => [...mine].filter((pair) => theirs.has(pair)).length;

/**
 * The note a line the pass rewrote (a date converted, an end cut off) came from, or undefined when that is not clear:
 * most of the line is in one line of that note and is a good part of it, no other note comes close, and what the
 * line has besides is not out of another note (the pass merged two: taking it for one would lose the other).
 */
function rewrittenFrom(line: string, original: readonly string[]): string | undefined {
  const mine = charPairs(line);
  if (mine.size < REWRITE_MIN_PAIRS) return undefined;
  const notes = [...new Set(original)];
  let best: string | undefined;
  let bestShare = 0;
  let nextShare = 0;
  for (const note of notes) {
    let share = 0;
    for (const theirLine of note.split("\n")) {
      const theirs = charPairs(theirLine);
      const shared = sharedPairs(mine, theirs);
      if (shared >= REWRITE_KEPT * theirs.size) share = Math.max(share, shared / mine.size);
    }
    if (share > bestShare) {
      nextShare = bestShare;
      bestShare = share;
      best = note;
    } else if (share > nextShare) nextShare = share;
  }
  if (best === undefined || bestShare < REWRITE_SHARE || bestShare - nextShare < REWRITE_MARGIN) return undefined;
  const own = charPairs(best);
  const besides = new Set([...mine].filter((pair) => !own.has(pair)));
  if (notes.some((note) => note !== best && sharedPairs(besides, charPairs(note)) >= REWRITE_FOREIGN_PAIRS)) return undefined;
  return best;
}

/**
 * The notes a pass took out of the notes file (it may only delete lines), and how many it left; or what is wrong. A note
 * it kept a part of (some of its indented lines) is left whole, and so is one it rewrote that can still be told apart
 * from the others: the note stays as it was written, the pass's wording is not used. A line that came from nowhere
 * is what is wrong.
 */
export function takenNotes(before: string | undefined, after: string | undefined): { taken: Set<string>; left: number } | LocalText {
  const original = noteLines(before ?? "");
  const left = new Set<string>();
  for (const line of noteLines(after ?? "").flatMap((note) => note.split("\n"))) {
    const whole = original.find((note) => note.split("\n").includes(line)) ?? rewrittenFrom(line, original);
    if (!whole) return { en: `rewrote notes in ${NOTES_FILE}; it may only delete them`, zh: `${NOTES_FILE} 里的笔记被改写了，只能删` };
    left.add(noteKey(whole));
  }
  return { taken: new Set(original.map(noteKey).filter((key) => !left.has(key))), left: left.size };
}

/** The notes file without the notes in `taken` (with their indented lines), and without the date headings left empty. */
export function removeNotes(text: string, taken: ReadonlySet<string>): string {
  const lines = text.split("\n");
  const gone = new Set(noteBlocks(lines).flatMap((note) => (taken.has(noteKey(note.text)) ? note.lines : [])));
  const kept = lines.filter((_, index) => !gone.has(index));
  const out: string[] = [];
  for (let i = 0; i < kept.length; i++) {
    const line = kept[i]!;
    if (/^##\s/.test(line)) {
      let next = i + 1;
      while (next < kept.length && !kept[next]!.trim()) next++;
      if (next >= kept.length || /^#{1,2}\s/.test(kept[next]!)) continue;
    }
    if (!line.trim() && !out.at(-1)?.trim()) continue;
    out.push(line);
  }
  while (out.length && !out.at(-1)!.trim()) out.pop();
  return `${out.join("\n")}\n`;
}
