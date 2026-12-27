// The memory tidy-up ("Dream"; docs/memory.md): compactions leave notes in memory/conversation-notes.md, and
// this folds them into the topic files beside it, so memory does not only grow. A background Pi run edits a copy of
// the home's memory/ in its session directory, with read/edit/write/ls held to that copy (extensions/dream-guard.ts),
// no MCP, skills or browser. The server then checks what it did (no file deleted, no topic file cut by more than a
// quarter of its lines, notes only deleted, nothing that looks like a key), applies it only when nobody changed those
// files meanwhile, takes the notes it handled out of the notes file (lines added since stay), records them as seen
// (`.notes-seen`, so a compaction that repeats one does not bring it back) and commits just those files. Anything
// wrong: nothing is applied (or it is put back), the notes stay.
//
// A note ends with the `[#seq]` of the messages it came from (src/memory/capture.ts): a pass is shown those messages,
// checks the note against them, and keeps the mark where the fact lands.
//
// A topic file has a budget. Folding alone only adds, and the conversation writes to memory/ itself, so a pass is
// also given a file over its budget to prune sentence by sentence, in turns when there are several (`pruneFocus`), and
// runs at night even when there are no new notes.
//
// When: at night (from 04:00, after the 03:00 server updates), or when 30 new notes piled up and the last pass is 12
// hours old; only for a conversation idle for 10 minutes. `/gooko-dream` starts one now.

import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { commitHomePaths, commitsSettled, memoryFiles, memoryIndex, readUserContext } from "../assistant.ts";
import { type ClientLanguage, clientError, errorText, isLocalText, type LocalText, localizer, pick } from "../client-errors.ts";
import type { ConversationHost, Launch, SettledRun } from "../conversations.ts";
import { runHeadlessPi } from "../gooko/headless-run.ts";
import { clip } from "../gooko/helpers.ts";
import { readIdentity } from "../gooko/identity.ts";
import { conversationSessionDir, type GookoHome } from "../home.ts";
import { personLanguage } from "../reply-language.ts";
import { loadSettings } from "../settings.ts";
import { MAX_SOURCE_MARKS, MEMORY_WORTH, NOTES_FILE, noteKey, noteLines, notesPath, readSeen, seenPath, sourceSeqs } from "../shared/memory-notes.ts";
import { safeSlice } from "../shared/message-format.ts";
import type { ConversationRow, Store } from "../store.ts";
import { checkDream, removeNotes, takenNotes } from "./dream-check.ts";
import { cleanMessageForRecall } from "./related.ts";

export { checkDream, removeNotes, takenNotes };

const NOTES_REL = join("memory", NOTES_FILE);
const SEEN_REL = relative("/", seenPath("/"));
const IDLE_MS = 10 * 60_000;
const NIGHT_HOUR = 4;
const BACKLOG_NOTES = 30;
const BACKLOG_GAP_MS = 12 * 3600_000;
const RUN_TIMEOUT_MS = 15 * 60_000;
/** A pass that also prunes a file thinks harder: one with 49 notes to fold took ten minutes in a replay. */
const PRUNE_TIMEOUT_MS = 30 * 60_000;
const QUIET_WAIT_MS = 10 * 60_000;
/** What a pass is told it may take out, in whole lines: below what checkDream accepts (a quarter), to stay within it. */
const PRUNE_SHARE = "a fifth";
/**
 * Up to this much, a pass sees the topic files whole, so it can find a fact wherever it already is. Past it the pass
 * has to read the files itself, which costs about as much and finds fewer repeats.
 */
const WHOLE_MEMORY_CHARS = 100_000;
/**
 * What a topic file should stay under; over it a pass is asked to prune it. A file gets past this by collecting the
 * record of work, or by domain knowledge, most of which stays (docs/memory.md). Not a budget for all files together:
 * that put small files of lasting personal facts up for pruning, where there is little to gain and more to lose.
 */
const FILE_BUDGET_CHARS = 12_000;
/** A file a pass found nothing to take out of rests this long, even when notes are folded into it meanwhile. */
const SETTLED_REST_MS = 7 * 24 * 3600_000;
/** Files are pruned in the early hours: a pass takes minutes, and by day the conversation writes to those very files. */
const PRUNE_UNTIL_HOUR = 9;
const FAILURE_NOTE_AFTER = 3;
/** What a pass is shown of the messages the new notes cite, and of each one. */
const SOURCES_CHARS = 24_000;
const SOURCE_CHARS = 1_500;

/** The notes of a home: all of them, and the new ones (not seen by an earlier pass). */
export function pendingNotes(home: string): { readonly all: string[]; readonly fresh: string[] } {
  let text = "";
  try {
    text = readFileSync(notesPath(home), "utf8");
  } catch {}
  const all = [...new Set(noteLines(text))];
  const seen = readSeen(home);
  return { all, fresh: all.filter((line) => !seen.has(noteKey(line))) };
}

/**
 * Whether an automatic pass is due: the first one after 04:00 local time (with new notes, or a file to prune), or a
 * backlog of notes.
 */
export function dreamDue(fresh: number, lastAt: number | undefined, now = Date.now(), prunable: () => boolean = () => false): boolean {
  if (nightPass(lastAt, now)) return fresh > 0 || prunable();
  return fresh >= BACKLOG_NOTES && now - (lastAt ?? 0) >= BACKLOG_GAP_MS;
}

/** Whether a pass now is the day's first: after 04:00 local time, none since. */
function nightPass(lastAt: number | undefined, now: number): boolean {
  const night = new Date(now);
  night.setHours(NIGHT_HOUR, 0, 0, 0);
  return now >= night.getTime() && (lastAt ?? 0) < night.getTime();
}

/** Whether an automatic pass now may prune a file: the day's first, while it is still early. */
const pruneTime = (lastAt: number | undefined, now: number) => nightPass(lastAt, now) && new Date(now).getHours() < PRUNE_UNTIL_HOUR;

/** The file a pass is asked to prune. */
export interface PruneFocus {
  readonly path: string;
  readonly chars: number;
}

/** The files a pass has pruned, by path: when, and what the file was afterwards. */
export type PruneLedger = Readonly<Record<string, { readonly at: number; readonly hash: string }>>;

const contentHash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * The topic file to prune in this pass: one over the file budget. A file a pass went through and left as it was is
 * settled (the ledger has its hash): it is up again once it has changed and has rested a week, so a file of lasting
 * facts that stays over the budget is not gone through every night notes are folded into it. Among the rest, the one
 * pruned longest ago, the largest first.
 */
export function pruneFocus(files: ReadonlyMap<string, string>, ledger: PruneLedger, now = Date.now()): PruneFocus | undefined {
  const up = (path: string, text: string) => {
    const last = ledger[path];
    return !last?.hash || (last.hash !== contentHash(text) && now - last.at >= SETTLED_REST_MS);
  };
  const [path, text] =
    [...files]
      .filter(([path, text]) => path !== NOTES_REL && text.length > FILE_BUDGET_CHARS && up(path, text))
      .sort(([a, x], [b, y]) => (ledger[a]?.at ?? 0) - (ledger[b]?.at ?? 0) || y.length - x.length)[0] ?? [];
  return path === undefined || text === undefined ? undefined : { path, chars: text.length };
}

function parseLedger(raw: string | undefined): PruneLedger {
  try {
    const parsed: unknown = JSON.parse(raw ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([, entry]) =>
          entry && typeof entry === "object" && typeof (entry as { at?: unknown }).at === "number" && typeof (entry as { hash?: unknown }).hash === "string",
      ),
    ) as PruneLedger;
  } catch {
    return {};
  }
}

/** A home's memory files by path relative to it (`memory/…`). */
export function snapshotMemory(home: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const file of memoryFiles(home)) {
    try {
      files.set(relative(home, file), readFileSync(file, "utf8"));
    } catch {}
  }
  return files;
}

interface SourceEntry {
  readonly type?: string;
  readonly timestamp?: string;
  readonly message?: { readonly role?: string; readonly content?: unknown };
}

/**
 * One message as a pass reads it: `#seq date person|another assistant|assistant: text`, cut to `SOURCE_CHARS`; none
 * for what the system sent (a routine's prompt is nobody's word).
 */
function sourceLine(seq: number, raw: unknown, origin?: string | null, commandMessage?: string): string | undefined {
  const entry = raw as SourceEntry;
  const message = entry?.type === "message" ? entry.message : undefined;
  if (!message || (message.role !== "user" && message.role !== "assistant")) return undefined;
  if (message.role === "user" && origin === "system") return undefined;
  const speaker = message.role === "assistant" ? "assistant" : origin?.startsWith("assistant:") ? "another assistant" : "person";
  const content = message.content;
  const said =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((block: { type?: string; text?: string }) => (block?.type === "text" ? (block.text ?? "") : "")).join("\n")
        : "";
  const text = (message.role === "user" ? cleanMessageForRecall(said, commandMessage) : said).replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  const at = entry.timestamp ? new Date(entry.timestamp) : undefined;
  const date = at && !Number.isNaN(at.getTime()) ? `${at.toLocaleDateString("en-CA")} ` : "";
  const body = text.length > SOURCE_CHARS ? `${safeSlice(text, 0, SOURCE_CHARS - 1).trimEnd()}…` : text;
  return `#${seq} ${date}${speaker}: ${body}`;
}

/**
 * The messages the notes cite (their `[#seq]` marks) for a pass to check them against: the newest that fit in
 * `maxChars`, shown in order. Empty when no note has a mark (a compaction's notes have none).
 */
export function noteSources(
  notes: readonly string[],
  entryAt: (seq: number) => { readonly seq: number; readonly entry: unknown; readonly origin?: string | null; readonly commandMessage?: string } | undefined,
  maxChars = SOURCES_CHARS,
): string {
  const seqs = [...new Set(notes.flatMap(sourceSeqs))].sort((a, b) => b - a);
  const kept: { seq: number; line: string }[] = [];
  let used = 0;
  for (const seq of seqs) {
    const found = entryAt(seq);
    const line = found ? sourceLine(seq, found.entry, found.origin, found.commandMessage) : undefined;
    if (!line) continue;
    if (used + line.length + 1 > maxChars) continue;
    kept.push({ seq, line });
    used += line.length + 1;
  }
  return kept
    .sort((a, b) => a.seq - b.seq)
    .map((item) => item.line)
    .join("\n");
}

/** The topic files over the budget, largest first: `memory/a.md (46,456)`. */
function overBudget(workDir: string): string[] {
  return [...snapshotMemory(workDir)]
    .filter(([path, text]) => path !== NOTES_REL && text.length > FILE_BUDGET_CHARS)
    .sort(([, a], [, b]) => b.length - a.length)
    .map(([path, text]) => `${path} (${text.length.toLocaleString("en-US")})`);
}

/** What the run is told (its system prompt); it sees the copy of memory/ as its working directory. */
export function dreamBrief(actor: string, today?: string): string {
  return [
    `${today ? `Today is ${today}. ` : ""}You are tidying up the long-term memory of ${actor}, an assistant in Gooko, in the background. Nobody reads this conversation.`,
    `Your working directory is a copy of its home: memory/ holds its topic files (one topic per Markdown file, the first line a \`# Title\`, subfolders allowed), and memory/conversation-notes.md the notes its conversation left behind (one \`- YYYY-MM-DD …\` line each; indented lines under a note belong to it). Only memory/ is kept from this copy.`,
    "Rules:",
    "- Fold each durable note (worth keeping for months) into the topic file it belongs to: add it where it fits, or update the fact it changes. Create a topic file only when none fits.",
    `- What is worth keeping: ${MEMORY_WORTH} Drop a note that is not.`,
    `- A note may end with source marks such as \`[#812]\` or \`[#812, #815]\`: the numbers of the messages it came from, shown in <sources> when there are any (\`(#812)\` in parentheses is a pull request or issue, not a source). Check a note against its sources before you fold it: fold the note as its sources bear it out, correcting in what you write into a topic file a name, number, date or term the note got wrong, and drop a note they do not bear out. Where you write a note into a topic file, keep its marks at the end of that fact (when facts merge, keep the newest ${MAX_SOURCE_MARKS}), so the original can be read again with read_history; marks already in the files stay where they are.`,
    `- A topic file over its budget of ${FILE_BUDGET_CHARS.toLocaleString("en-US")} characters (listed in <over-budget>) should not grow by folding: fold a note into it by updating the fact it changes or merging it into the line it belongs with, in no more words than needed, and drop a note that would only add detail that can be looked up again (in the ticket, the pull request, the doc, or the conversation itself with recall_history).`,
    "- One fact lives in one place: before adding a note, look for it in all the files, not only the one you would put it in. A note that repeats what a file or <user-profile> already says adds nothing: drop it. When one note confirms or resolves something another note marked as uncertain or pending confirmation, keep only the confirmed fact and drop the uncertain one. When a note corrects or replaces a fact in a file, change the fact in place (with the newer date) and delete the old wording; git keeps the history.",
    `- Prune as you go, anywhere in memory/: delete lines that fall short of the bar above or have run out (an event, deadline or reminder whose time has passed, a one-off task that is done, a status newer lines have overtaken, old wording under a \`## History\` heading), and merge lines that say the same thing, also across files, keeping the one in the file the topic belongs to. Also drop lines in memory/ that repeat or are superseded by <user-profile> (keep only narrower exceptions for a specific project, repo, or workflow). The record of work that is over has run out too: a dated line that only says something was merged, shipped, deployed, sent or handed to a session, a "current status" or "next steps" snapshot, the review notes of a pull request that is merged. When such a line also holds something that still counts (a decision, a rule for next time, a pitfall, where something is), cut it down to that, keeping its wording, and drop the rest. When unsure whether something still holds, keep it. Take out at most ${PRUNE_SHARE} of any file's lines, and of all files together, in one pass (more is refused and the whole pass is lost): start with the clearest cases; the rest can wait for the next pass.`,
    `- A plan, check or reminder whose date is still ahead (e.g. "review the first week around 2026-12-14") has not run out, however short-lived it looks: leave its line in memory/conversation-notes.md until the date has passed.`,
    "- Use only what the notes, their sources and the files say. Never add facts, guesses or advice of your own, and never write passwords, tokens or keys.",
    '- Keep dates (YYYY-MM-DD), names, numbers, links and exact wording; in what you write into a topic file, convert relative dates ("today", "tomorrow", "next week") to absolute YYYY-MM-DD using the note\'s date or today. Keep each file\'s title line unless it is wrong. Apart from folding, merging and pruning, leave a file as it is: do not reword, shorten or reorder it, and do not delete or rename files.',
    "- Write in the language the file is in.",
    "- When a note is in a file, or dropped, delete its line, with the indented lines under it, from memory/conversation-notes.md. Leave a line there only when it is a plan still ahead (above), or durable, fitting nowhere yet and still worth keeping. A line you leave there stays exactly as it was written, to the letter: do not convert its dates, shorten it or tidy its wording (a note is only ever deleted or left; a rewritten one is put back as it was). Drop passing or short-lived items: finished one-off tasks, reminders or events whose time has passed, temporary scratch paths (/tmp) or debugging chatter, transient progress (e.g. which episode is being watched), and small talk — earlier messages remain searchable verbatim via recall_history.",
    "- Change nothing outside memory/.",
    '- Finish with one plain line only (no bullet list or extra commentary), e.g. "folded 5, dropped 3, pruned 2, left 0 (preferences.md, google-cloud.md)".',
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The topic files for a pass: whole when they are small enough together, else their index and an ask to read them,
 * with the file to prune (`focusPath`) still whole.
 */
export function memoryFilesBlock(workDir: string, maxChars = WHOLE_MEMORY_CHARS, focusPath?: string): string {
  const files = new Map<string, string>();
  let size = 0;
  for (const file of memoryFiles(workDir)) {
    const path = relative(workDir, file);
    if (path === NOTES_REL) continue;
    let text: string;
    try {
      text = readFileSync(file, "utf8").trimEnd();
    } catch {
      continue;
    }
    size += text.length;
    files.set(path, `<file path="${path}">\n${text}\n</file>`);
  }
  if (size > maxChars) {
    const whole = focusPath ? files.get(focusPath) : undefined;
    // A file that is past the limit all by itself is read by the pass, like the others.
    const focus = whole && whole.length <= WHOLE_MEMORY_CHARS ? whole : undefined;
    return `<memory-files>\nToo many to show whole; read the files a note could belong to, or already be in, before you fold it.\n${memoryIndex(workDir)}${focus ? `\n${focus}` : ""}\n</memory-files>`;
  }
  return `<memory-files>\nThe topic files as they are now (edit them in memory/).\n${[...files.values()].join("\n") || "(none yet)"}\n</memory-files>`;
}

/**
 * The ask to prune one file in this pass (the rules for what goes are in the brief). It asks sentence by sentence: the
 * files over the budget are long lines of several facts each, and asked line by line a pass found something worth
 * keeping in nearly every line (replayed on a file of 35,000 characters, 2026-12-26, opus: 787 and 1,474 characters a
 * pass, whole lines with a decision among them, against 2,047 to 2,300 asked this way, mostly constants, field names
 * and steps that the ticket or the code holds). It does not press for many deletions: that made no difference once the
 * pass thought at `high` (replayed 2026-12-13).
 */
function pruneFocusBlock(focus: PruneFocus): string {
  const count = (chars: number) => chars.toLocaleString("en-US");
  return [
    "<prune-focus>",
    `${focus.path} has grown to ${count(focus.chars)} characters; a topic file should stay under ${count(FILE_BUDGET_CHARS)}. This pass, once the notes are folded, go through ${focus.path} from its first line to its last, section by section, and prune it by the rules above. This is the main task of this pass, not something to do only if you happen to notice.`,
    [
      "Its size is in long lines that hold several facts each, so judge sentence by sentence, not line by line. For each ask: months from now, would the assistant act worse, or have to ask its person again, without this sentence? These do not pass, however detailed:",
      "- What the ticket, pull request, document, thread, report or code that the line names holds itself, and one look there gives back: how something is implemented, field names and constants, the steps of an analysis that is finished, who said what along the way. Keep the conclusion, the figure it rests on, and the key, path or link that leads to the rest.",
      '- What a pull request or a session did, and that it was merged or shipped; who was waiting for what at the time; a status or a count as it stood then, once newer lines or time have overtaken it; open questions and plans of work since decided or dropped. Delete them, and with a line that settled something also the earlier lines that were still waiting for it (a line left saying "waiting for review" when the one saying it was merged is gone is now wrong).',
      "- What another line, here or in another file, says as well.",
      "These pass, and keep their wording: a decision or preference of a person that still binds later work, and why; a stable fact about a person or a system that is written down nowhere else; a rule for next time; a pitfall and how to avoid it; who is responsible for what; where something is kept.",
    ].join("\n"),
    `Taking sentences out of a line does not count towards ${PRUNE_SHARE} of its lines, whole lines do: stay within that (the clearest first; the rest waits for the next pass). Send the edits section by section, in several calls, not all at the end. Where everything passes, take nothing out: a file of lasting facts may stay over the budget, and leaving it as it is is the right result. When you cannot tell whether a fact is still true, keep it. Count the lines you took out or cut down as pruned in your last line.`,
    "</prune-focus>",
  ].join("\n");
}

export function dreamMessage(
  workDir: string,
  all: readonly string[],
  fresh: readonly string[],
  userProfile?: string,
  focus?: PruneFocus,
  sources?: string,
): string {
  const freshSet = new Set(fresh);
  const earlier = all.filter((line) => !freshSet.has(line));
  const profile = userProfile?.trim();
  const over = overBudget(workDir);
  return [
    "Tidy up memory/ now.",
    profile
      ? `<user-profile>\nRead-only (already in every prompt as USER.md; do not copy facts from here into memory/).\n${profile}\n</user-profile>`
      : undefined,
    memoryFilesBlock(workDir, WHOLE_MEMORY_CHARS, focus?.path),
    `<new-notes>\n${fresh.join("\n") || "(none this time)"}\n</new-notes>`,
    earlier.length
      ? `<earlier-notes>\nLeft by an earlier tidy-up: they fit nowhere then (fold them in now if they fit), or are plans whose date was still ahead (drop them once it has passed).\n${earlier.join("\n")}\n</earlier-notes>`
      : undefined,
    sources?.trim() ? `<sources>\nThe messages the new notes cite, as they were said (long ones cut short).\n${sources.trim()}\n</sources>` : undefined,
    over.length ? `<over-budget>\n${over.join("\n")}\n</over-budget>` : undefined,
    focus ? pruneFocusBlock(focus) : undefined,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export interface DreamJob {
  readonly runId: string;
  readonly conversation: ConversationRow;
  /** The copy of the home the run works in. */
  readonly workDir: string;
  readonly brief: string;
  readonly message: string;
  /** The file this pass is asked to prune, when memory is over budget. */
  readonly focus?: PruneFocus;
}

export interface DreamDeps {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: Pick<ConversationHost, "command" | "retire" | "isBusy">;
  /** A note to the conversation (a failure streak), without waking it. */
  readonly noteTo: (conversationId: string, text: string) => void;
  /** Asks the conversation to show what a pass it was asked for did (`/gooko-dream-report`). */
  readonly report: (conversationId: string) => void;
  /** The model's part (a Pi child); replaceable in tests. */
  readonly runModel?: (job: DreamJob) => Promise<{ readonly ok: boolean; readonly error?: string; readonly reply?: string }>;
  readonly quietWaitMs?: number;
}

/** A file of the home as it is now: undefined when there is none; anything but a plain file (a link, a folder) throws. */
function readTarget(home: string, path: string): string | undefined {
  const parts = path.split("/");
  for (let i = 1; i <= parts.length; i++) {
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(join(home, ...parts.slice(0, i)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    if (i < parts.length ? !stat.isDirectory() : !stat.isFile())
      throw clientError(`${parts.slice(0, i).join("/")} is not a regular file or folder`, `${parts.slice(0, i).join("/")} 不是普通的文件或文件夹`);
  }
  return readFileSync(join(home, path), "utf8");
}

/** Writes `files` into the home; when one fails, puts back the ones written. Returns how to undo all of them. */
function writeFiles(home: string, files: ReadonlyMap<string, string>, originals: ReadonlyMap<string, string | undefined>): () => void {
  const written: string[] = [];
  const undo = () => {
    for (const path of written) {
      try {
        // Only what still is ours: the conversation may have written since.
        if (readTarget(home, path) !== files.get(path)) continue;
        const old = originals.get(path);
        if (old === undefined) rmSync(join(home, path), { force: true });
        else writeFileSync(join(home, path), old);
      } catch (error) {
        console.error(`putting back ${path} in ${home} failed:`, error);
      }
    }
  };
  try {
    for (const [path, text] of files) {
      mkdirSync(dirname(join(home, path)), { recursive: true });
      written.push(path);
      writeFileSync(join(home, path), text);
    }
  } catch (error) {
    undo();
    throw error;
  }
  return undo;
}

export class DreamRunner {
  readonly #deps: DreamDeps;
  readonly #runs = new Map<string, { readonly brief: string; resolve: (run: { aborted: boolean; exited?: boolean }) => void }>();
  readonly #queued = new Set<string>();
  /** Queued passes someone asked about with `/gooko-dream`: they report back too. */
  readonly #wanted = new Set<string>();
  #chain: Promise<void> = Promise.resolve();
  #held = false;
  #stopped = false;

  constructor(deps: DreamDeps) {
    this.#deps = deps;
  }

  /** Starts the passes that are due (called every few minutes). */
  tick(now = Date.now()): void {
    if (this.#held || this.#stopped) return;
    this.redeliver();
    for (const row of this.#deps.store.listConversations()) {
      if (!this.#queued.has(row.id) && this.#due(row, now)) this.#enqueue(row.id, false, now);
    }
  }

  /** Whether an automatic pass of the conversation should run now (checked again when its turn in the queue comes). */
  #due(row: ConversationRow, now: number): boolean {
    const { store, host, home } = this.#deps;
    if ((row.kind !== "main" && row.kind !== "assistant") || row.status === "archived") return false;
    if (!loadSettings(home).memoryDream.enabled || store.accounts.user(row.userId)?.status !== "active") return false;
    if (host.isBusy(row.id) || now - (row.lastActivityAt ?? 0) < IDLE_MS) return false;
    const last = Number(store.kvGet(`dream:at:${row.id}`)) || undefined;
    return dreamDue(
      pendingNotes(row.cwd).fresh.length,
      last,
      now,
      () => pruneTime(last, now) && this.#focus(row.id, snapshotMemory(row.cwd), now) !== undefined,
    );
  }

  /** The file the next pass of the conversation would prune (kept per conversation: `dream:pruned:<id>`). */
  #focus(id: string, files: ReadonlyMap<string, string>, now: number): PruneFocus | undefined {
    return pruneFocus(files, parseLedger(this.#deps.store.kvGet(`dream:pruned:${id}`)), now);
  }

  /** Notes in the ledger that a pass was asked to prune `path`: settled as `text` when it left the file as it was. */
  #pruned(id: string, path: string, at: number, settledAs?: string): void {
    const ledger = {
      ...parseLedger(this.#deps.store.kvGet(`dream:pruned:${id}`)),
      [path]: { at, hash: settledAs === undefined ? "" : contentHash(settledAs) },
    };
    this.#deps.store.kvSet(`dream:pruned:${id}`, JSON.stringify(ledger));
  }

  /** `/gooko-dream`: a pass now, whatever the time; what it did comes back later as a report. */
  start(row: ConversationRow): string {
    if (row.kind !== "main" && row.kind !== "assistant") throw clientError("Only Gooko and assistants have memory", "只有 Gooko 和助手有记忆");
    const say = localizer(personLanguage(this.#deps.home, this.#deps.store, row.userId));
    if (this.#held || this.#stopped) {
      return say("Gooko is updating or stopping. Try organizing memory again in a moment.", "Gooko 正在更新或停止，请稍后再整理");
    }
    if (this.#queued.has(row.id)) {
      this.#wanted.add(row.id);
      return say("Memory is already being organized. You’ll see an update here when it’s done.", "已经在整理记忆了，完成后会在这里通知你");
    }
    if (pendingNotes(row.cwd).all.length === 0 && !this.#focus(row.id, snapshotMemory(row.cwd), Date.now()))
      return say("No new notes to organize", "没有需要整理的记忆笔记");
    this.#enqueue(row.id, true, Date.now());
    return say("Organizing memory now. You’ll see an update here when it’s done.", "开始整理记忆，完成后会在这里通知你");
  }

  /** What finished passes asked for by hand did, once (kept in the store until shown, across restarts). */
  takeReports(conversationId: string): string[] {
    const reports = this.#reports(conversationId);
    if (reports.length) this.#deps.store.kvSet(`dream:reports:${conversationId}`, "[]");
    return reports;
  }

  #reports(conversationId: string): string[] {
    try {
      const parsed: unknown = JSON.parse(this.#deps.store.kvGet(`dream:reports:${conversationId}`) ?? "[]");
      return Array.isArray(parsed) ? parsed.filter((r): r is string => typeof r === "string") : [];
    } catch {
      return [];
    }
  }

  /** Asks again to show reports not shown yet (an update's hold, a restart or a retiring child dropped the ask). */
  redeliver(): void {
    for (const row of this.#deps.store.listConversations()) {
      if ((row.kind === "main" || row.kind === "assistant") && row.status !== "archived" && this.#reports(row.id).length) this.#deps.report(row.id);
    }
  }

  /** The launch of a pass's Pi child; undefined for any other conversation. */
  launch(row: ConversationRow): Launch | undefined {
    const run = this.#runs.get(row.id);
    if (!run) return undefined;
    return {
      agent: { personal: false, mcp: false, tools: ["read", "edit", "write", "ls"] },
      appendSystemPrompt: run.brief,
      // GOOKO_DREAM: the bridge holds the file tools to the copy (extensions/dream-guard.ts).
      env: { GOOKO_DREAM: "1", GOOKO_BROWSER_ENABLED: "0", GOOKO_COMPUTER_ENABLED: "0" },
    };
  }

  settled(runId: string, run: SettledRun): void {
    this.#runs.get(runId)?.resolve({ aborted: run.aborted, exited: run.exited });
  }

  /** An update holds new passes off; one running finishes. */
  setHold(on: boolean): void {
    this.#held = on;
    if (!on && !this.#stopped) this.redeliver();
  }

  inFlight(): string[] {
    return [...this.#queued].map((id) => `memory tidy-up of ${id}`);
  }

  /** Resolves when the passes queued so far are done. */
  whenIdle(): Promise<void> {
    return this.#chain;
  }

  async stop(timeoutMs = 10_000): Promise<void> {
    this.#stopped = true;
    for (const [runId, run] of this.#runs) {
      void this.#deps.host.retire(runId, { force: true }).catch(() => undefined);
      run.resolve({ aborted: true });
    }
    await Promise.race([this.#chain, sleep(timeoutMs, undefined, { ref: false })]);
  }

  #enqueue(id: string, manual: boolean, at: number): void {
    this.#queued.add(id);
    if (manual) this.#wanted.add(id);
    // One pass at a time: they are background work, never in a hurry.
    this.#chain = this.#chain
      .then(() => {
        if (!this.#stopped && !this.#held) return this.#dream(id, manual, Math.max(at, Date.now()));
        if (this.#wanted.has(id) && !this.#stopped) {
          this.#tell(
            id,
            "Gooko is updating, so memory wasn’t organized this time. Your notes are still safe.",
            "Gooko 正在更新，本次未整理记忆，笔记均完好保留",
          );
        }
      })
      .catch((error) => console.error(`memory tidy-up of ${id} failed:`, error))
      .finally(() => {
        this.#queued.delete(id);
        this.#wanted.delete(id);
      });
  }

  async #dream(id: string, asked: boolean, now: number): Promise<void> {
    const { store } = this.#deps;
    // Someone asked with `/gooko-dream` while an automatic pass was queued: it runs as theirs.
    const manual = asked || this.#wanted.has(id);
    const row = store.conversation(id);
    if (!row || row.status === "archived") return;
    if (!manual && !this.#due(row, now)) return;
    const home = row.cwd;
    const { all, fresh } = pendingNotes(home);
    const before = snapshotMemory(home);
    // Pruning a file is for the early pass (and one asked for): it takes minutes, and by day the conversation is
    // likely to write to that very file meanwhile, which loses the pass.
    const focus = manual || pruneTime(Number(store.kvGet(`dream:at:${id}`)) || undefined, now) ? this.#focus(id, before, now) : undefined;
    if (!focus) {
      if (all.length === 0 && manual) this.#tell(id, "No new notes to organize", "没有需要整理的记忆笔记");
      if (all.length === 0 || (!manual && fresh.length === 0)) return;
    }
    store.kvSet(`dream:at:${id}`, String(now));
    const runId = `run-dream-${randomBytes(4).toString("hex")}`;
    const workDir = join(conversationSessionDir(this.#deps.home, runId), "work");
    try {
      for (const [path, text] of before) {
        mkdirSync(dirname(join(workDir, path)), { recursive: true });
        writeFileSync(join(workDir, path), text);
      }
      const actor = row.kind === "main" ? readIdentity(this.#deps.home, row.userId).name : row.title;
      const today = new Date(now).toLocaleDateString("en-CA");
      const userProfile = readUserContext(this.#deps.home, row.userId);
      const job: DreamJob = {
        runId,
        conversation: row,
        workDir,
        brief: dreamBrief(actor, today),
        message: dreamMessage(
          workDir,
          all,
          fresh,
          userProfile,
          focus,
          noteSources(fresh, (seq) => {
            const found = store.entriesAround(id, seq, 0, 0).entries.find((entry) => entry.seq === seq);
            if (!found) return undefined;
            const commandMessage = found.commandKey ? store.commandMetaBatch([found.commandKey]).get(found.commandKey)?.commandMessage : undefined;
            return { ...found, ...(commandMessage !== undefined ? { commandMessage } : {}) };
          }),
        ),
        ...(focus ? { focus } : {}),
      };
      const outcome = await (this.#deps.runModel ?? ((j: DreamJob) => this.#runPi(j)))(job);
      if (!outcome.ok) throw outcome.error ? new Error(outcome.error) : clientError("Did not finish", "没有完成");
      const after = snapshotMemory(workDir);
      const notes = takenNotes(before.get(NOTES_REL), after.get(NOTES_REL));
      const problem = checkDream(before, after) ?? (isLocalText(notes) ? notes : undefined);
      if (problem || isLocalText(notes)) {
        const why = problem ?? (notes as LocalText);
        throw clientError(`This tidy-up was not applied: ${why.en}`, `没有采用这次整理：${why.zh}`);
      }
      const { taken, left } = notes;
      const files = new Map([...after].filter(([path, text]) => path !== NOTES_REL && before.get(path) !== text));
      const topics = [...files.keys()].map((path) => path.replace(/^memory\//, ""));
      await this.#whenQuiet(id);
      // From here to the writes synchronous: no turn of the conversation can start (and write to memory/) in between.
      const current = store.conversation(id);
      if (!current || current.status === "archived" || current.cwd !== home) throw clientError("The conversation is gone", "对话已经不在了", "not_found");
      const originals = new Map<string, string | undefined>();
      for (const path of [...files.keys(), NOTES_REL, SEEN_REL]) originals.set(path, readTarget(home, path));
      for (const path of files.keys())
        if (originals.get(path) !== before.get(path))
          throw clientError(`${path} changed during the tidy-up; trying again next time`, `整理时 ${path} 被改过，下次再整理`);
      const notesBefore = before.get(NOTES_REL) ?? "";
      const notesNow = originals.get(NOTES_REL) ?? "";
      // Compactions only append to the notes; anything else changed them meanwhile.
      if (!notesNow.startsWith(notesBefore))
        throw clientError(`${NOTES_FILE} changed during the tidy-up; trying again next time`, `整理时 ${NOTES_FILE} 被改过，下次再整理`);
      if (taken.size > 0) files.set(NOTES_REL, removeNotes(notesBefore, taken) + notesNow.slice(notesBefore.length));
      if (all.length > 0) {
        const seen = readSeen(home);
        for (const line of all) seen.add(noteKey(line));
        files.set(SEEN_REL, `${[...seen].join("\n")}\n`);
      }
      for (const [path, text] of files) if (originals.get(path) === text) files.delete(path);
      if (files.size > 0) {
        const undo = writeFiles(home, files, originals);
        const summaryLine = outcome.reply
          ?.split("\n")
          .map((line) => line.trim())
          .find(Boolean);
        const message = `dream: ${taken.size} notes, ${topics.length} files${summaryLine ? ` — ${clip(summaryLine.replace(/\s+/g, " "), 160)}` : ""}`;
        try {
          await commitHomePaths(home, [...files.keys()], message);
        } catch (error) {
          undo();
          throw clientError(
            `Couldn’t save memory changes (${clip(error instanceof Error ? error.message : String(error), 120)})`,
            `保存记忆更改失败（${clip(error instanceof Error ? error.message : String(error), 120)}）`,
          );
        }
      }
      store.kvSet(`dream:failures:${id}`, "0");
      if (focus) {
        // A file the pass left as it was is settled; one it pruned is up again in its turn (a pass takes out a fifth
        // at most).
        const text = after.get(focus.path) ?? "";
        this.#pruned(id, focus.path, now, text === before.get(focus.path) ? text : undefined);
      }
      const notesEn = taken.size === 1 ? "1 note" : `${taken.size} notes`;
      const summaryZh = `处理了 ${taken.size} 条笔记${topics.length ? `，更新了 ${topics.join("、")}` : ""}${left ? `，保留 ${left} 条` : ""}`;
      const summaryEn = `reviewed ${notesEn}${topics.length ? `, updated ${topics.join(", ")}` : ""}${left ? `, kept ${left} for later` : ""}`;
      if (manual) this.#tell(id, `Memory organized: ${summaryEn}`, `记忆整理完成：${summaryZh}`);
    } catch (error) {
      const failures = (Number(store.kvGet(`dream:failures:${id}`)) || 0) + 1;
      store.kvSet(`dream:failures:${id}`, String(failures));
      const reason = (language: ClientLanguage) => clip(errorText(error, language), 300);
      // An automatic pass says nothing to the person until the third failure; the log has every one.
      console.error(`memory tidy-up of ${id} (${runId}) failed (${failures} in a row): ${reason("en")}`);
      // Another file over its budget comes first next time: what went wrong may be this one (cut too far, written to
      // meanwhile).
      if (focus) this.#pruned(id, focus.path, now);
      if (manual)
        this.#tell(
          id,
          `Couldn’t organize memory this time: ${reason("en")}. Your notes are still safe.`,
          `本次未能整理记忆：${reason("zh-CN")}，笔记均完好保留`,
        );
      else if (failures === FAILURE_NOTE_AFTER) {
        this.#deps.noteTo(
          id,
          `[Memory tidy-up] Failed ${failures} times in a row; the last time: ${reason("en")}. The notes are all still in memory/conversation-notes.md.`,
        );
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }

  /** A report for the person, in their language. */
  #tell(id: string, en: string, zh: string): void {
    const userId = this.#deps.store.conversation(id)?.userId;
    const text = pick({ en, zh }, userId ? personLanguage(this.#deps.home, this.#deps.store, userId) : undefined);
    this.#deps.store.kvSet(`dream:reports:${id}`, JSON.stringify([...this.#reports(id), text]));
    this.#deps.report(id);
  }

  /**
   * Waits until the conversation is between turns (it may be writing to memory/ itself) and the home's commit after
   * its last turn is done (its `git add -A` would take this pass's files into that commit).
   */
  async #whenQuiet(id: string): Promise<void> {
    const until = Date.now() + (this.#deps.quietWaitMs ?? QUIET_WAIT_MS);
    for (;;) {
      while (this.#deps.host.isBusy(id)) {
        if (Date.now() > until || this.#stopped) {
          throw clientError("The conversation is still busy, so memory will be organized next time", "对话仍在进行中，将在下次空闲时整理记忆");
        }
        await sleep(2_000);
      }
      await commitsSettled();
      if (!this.#deps.host.isBusy(id)) return;
    }
  }

  /** The model's part: a background Pi run in the copy, on the assistant's model (or the one set for this). */
  async #runPi(job: DreamJob): Promise<{ ok: boolean; error?: string; reply?: string }> {
    const settings = loadSettings(this.#deps.home).memoryDream;
    return runHeadlessPi(
      this.#deps,
      {
        runId: job.runId,
        commandPrefix: "dream",
        cwd: job.workDir,
        title: "Memory tidy-up",
        userId: job.conversation.userId,
        ownerConversation: job.conversation.id,
        model: settings.model ?? job.conversation.model ?? undefined,
        // Folding is quick work. Going through a file takes more thought: replayed on live homes
        // (2026-12-13), `high` took 72 lines out of a work log of 379 in one pass where `medium` took 28, and on a
        // file of lasting facts it cut lines down to what still counts where `medium` deleted them.
        thinking: settings.thinking ?? (job.focus ? "high" : "low"),
        message: job.message,
        timeoutMs: job.focus ? PRUNE_TIMEOUT_MS : RUN_TIMEOUT_MS,
      },
      (runId, resolve) => {
        this.#runs.set(runId, { brief: job.brief, resolve });
        return () => this.#runs.delete(runId);
      },
    );
  }
}
