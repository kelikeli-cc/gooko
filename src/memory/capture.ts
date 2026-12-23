// Background memory capture after quiet conversation stretches (docs/memory.md):
// After the person sends new messages, once the conversation has been quiet for 3 minutes (or after 10 new person
// messages between turns), a tool-less headless Pi run reads the transcript since `capture:seq:<id>`, oldest first
// (what does not fit is read by another run right after, and the watermark never passes a message the model was not
// shown), with what memory/ already says about the things it touches, extracts durable corrections, preferences, decisions, dated plans
// and changes to what memory holds, each ending with the `[#seq]` of the messages it rests on, appends them to
// `memory/conversation-notes.md`, and commits only that file. Runs silently; failures leave the watermark unchanged and
// post a note after 3 in a row.

import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { commitHomePaths, commitsSettled, memoryIndex } from "../assistant.ts";
import { errorText } from "../client-errors.ts";
import type { ConversationHost, Launch, SettledRun } from "../conversations.ts";
import { runHeadlessPi } from "../gooko/headless-run.ts";
import { clip } from "../gooko/helpers.ts";
import { readIdentity } from "../gooko/identity.ts";
import type { GookoHome } from "../home.ts";
import { replyLanguageOf } from "../reply-language.ts";
import { loadSettings } from "../settings.ts";
import { localDate, looksSecret, MEMORY_WORTH, NOTE_MAX_CHARS, NOTES_FILE, noteLine, saveRemembered } from "../shared/memory-notes.ts";
import { safeSlice } from "../shared/message-format.ts";
import type { ConversationRow, Store } from "../store.ts";
import { pendingNotes } from "./dream.ts";
import { cleanMessageForRecall, type RelatedMemoryHit } from "./related.ts";
import type { MemoryIndex, MemoryScope } from "./search-index.ts";

const NOTES_REL = join("memory", NOTES_FILE);
export const CAPTURE_QUIET_MS = 3 * 60_000;
export const CAPTURE_BATCH_MESSAGES = 10;
export const CAPTURE_COOLDOWN_MS = 10 * 60_000;
export const CAPTURE_RUN_TIMEOUT_MS = 3 * 60_000;
export const CAPTURE_INITIAL_LOOKBACK_MS = 24 * 60 * 60_000;
const QUIET_WAIT_MS = 10 * 60_000;
export const CAPTURE_MAX_MESSAGES = 40;
export const CAPTURE_MAX_CHARS = 16_000;
const MAX_SINGLE_MESSAGE_CHARS = 2_000;
export const CAPTURE_MAX_LINES = 6;
export const CAPTURE_MAX_LINE_CHARS = NOTE_MAX_CHARS;
/** What a capture run is shown of memory/ that the stretch touches. */
export const CAPTURE_RELATED_CHARS = 4_000;
const RELATED_PASSAGE_CHARS = 600;
const FAILURE_NOTE_AFTER = 3;
const MAX_SCAN_ENTRIES = 2_000;

export interface CaptureDialogueItem {
  readonly seq: number;
  readonly role: "person" | "peer" | "assistant";
  readonly senderName?: string;
  readonly date?: string;
  readonly text: string;
}

export interface CaptureTranscript {
  readonly messages: readonly CaptureDialogueItem[];
  readonly personCount: number;
  /** The newest entry read: every entry up to it was looked at. */
  readonly maxSeq: number;
  /** Whether entries after `maxSeq` were left for the next capture (`maxMessages`, or the scan's bound). */
  readonly more: boolean;
}

interface EntryLike {
  readonly type?: string;
  readonly timestamp?: string;
  readonly message?: {
    readonly role?: string;
    readonly content?: unknown;
    readonly stopReason?: string;
  };
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: { type?: string; text?: string }) => (block?.type === "text" ? (block.text ?? "") : ""))
    .filter(Boolean)
    .join("\n");
}

function hasToolCall(content: unknown): boolean {
  return Array.isArray(content) && content.some((block: { type?: string }) => block?.type === "toolCall");
}

function entryLocalDate(timestamp: string | undefined): string | undefined {
  if (!timestamp) return undefined;
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return localDate(parsed);
}

/** Counts person-authored messages (user messages originated by the owner) strictly after `afterSeq` (and `afterMs` when set). */
export function countPersonMessagesSince(store: Store, conversationId: string, afterSeq: number, limit = CAPTURE_BATCH_MESSAGES + 5, afterMs = 0): number {
  let count = 0;
  const rows = store.latestUserMessages(conversationId, limit * 2, afterSeq, afterMs);
  const cmdMeta = store.commandMetaBatch(rows.map((r) => r.commandKey ?? ""));
  for (const row of rows) {
    if ((row.origin && row.origin !== "owner") || row.intent === "handover") continue;
    const entry = row.entry as EntryLike;
    const raw = contentText(entry.message?.content);
    const cmdMessage = row.commandKey ? cmdMeta.get(row.commandKey)?.commandMessage : undefined;
    if (!cleanMessageForRecall(raw, cmdMessage)) continue;
    count += 1;
    if (count >= limit) break;
  }
  return count;
}

/**
 * Extracts the first `maxMessages` dialogue turns strictly after `afterSeq` (and `afterMs` when set), oldest first:
 * person messages (cleaned), peer assistant messages (tagged with sender), and final assistant replies only (excluding
 * intermediate tool calls and tool results). Oldest first, so that what does not fit is what the next capture reads:
 * `maxSeq` is the newest entry read (everything up to it was looked at), and `more` says entries are left after it.
 */
export function extractCaptureTranscript(
  store: Pick<Store, "entriesAfter" | "latestUserMessages" | "commandMetaBatch" | "conversation">,
  conversationId: string,
  afterSeq: number,
  options: { readonly maxMessages?: number; readonly afterMs?: number } = {},
): CaptureTranscript {
  const maxMessages = options.maxMessages ?? CAPTURE_MAX_MESSAGES;
  const afterMs = options.afterMs ?? 0;
  const collected: CaptureDialogueItem[] = [];
  let cursor = afterSeq;
  if (afterMs > 0) {
    // No watermark yet: start at the first person message of the lookback, not at the start of the conversation.
    const first = store.latestUserMessages(conversationId, MAX_SCAN_ENTRIES, afterSeq, afterMs)[0];
    if (!first) return { messages: [], personCount: 0, maxSeq: afterSeq, more: false };
    cursor = Math.max(cursor, first.seq - 1);
  }
  let maxSeq = afterSeq;
  let scanned = 0;
  let more = false;

  scan: while (scanned < MAX_SCAN_ENTRIES) {
    const batch = store.entriesAfter(conversationId, cursor, 200);
    if (batch.length === 0) break;
    const cmdMeta = store.commandMetaBatch(batch.map((r) => r.commandKey ?? ""));
    for (const row of batch) {
      if (collected.length >= maxMessages || scanned >= MAX_SCAN_ENTRIES) {
        more = true;
        break scan;
      }
      scanned += 1;
      cursor = row.seq;
      maxSeq = row.seq;
      const entry = row.entry as EntryLike;
      if (afterMs > 0) {
        const ts = entry.timestamp ? Date.parse(entry.timestamp) : Number.NaN;
        if (Number.isNaN(ts) || ts <= afterMs) continue;
      }
      if (entry.type !== "message" || !entry.message) continue;
      const msg = entry.message;
      const date = entryLocalDate(entry.timestamp);
      if (msg.role === "user") {
        if (row.origin === "system" || row.intent === "handover") continue;
        const raw = contentText(msg.content);
        const cmdMessage = row.commandKey ? cmdMeta.get(row.commandKey)?.commandMessage : undefined;
        const text = cleanMessageForRecall(raw, cmdMessage);
        if (!text) continue;
        if (row.origin?.startsWith("assistant:")) {
          const peerConv = row.origin.slice("assistant:".length);
          const peerName = store.conversation(peerConv)?.title || peerConv;
          collected.push({ seq: row.seq, role: "peer", senderName: peerName, date, text });
        } else {
          collected.push({ seq: row.seq, role: "person", date, text });
        }
      } else if (msg.role === "assistant") {
        // Final replies only: skip tool-calling turns, errors, and aborted fragments.
        if (msg.stopReason === "toolUse" || msg.stopReason === "error" || msg.stopReason === "aborted") continue;
        if (hasToolCall(msg.content)) continue;
        const text = contentText(msg.content).trim();
        if (!text) continue;
        collected.push({ seq: row.seq, role: "assistant", date, text });
      }
    }
    if (batch.length < 200) break;
  }

  const personCount = collected.filter((m) => m.role === "person").length;
  return { messages: collected, personCount, maxSeq, more };
}

/**
 * Renders `messages` into a bounded transcript: the oldest turns that fit in `maxChars` (the newer ones are left for
 * the next capture, `captureWatermark`). A message longer than 2,000 characters is clipped to its start, and the
 * capture does not come back for the rest: an accepted limit.
 */
export function formatCaptureTranscript(
  messages: readonly CaptureDialogueItem[],
  actor: string,
  options: { readonly maxChars?: number; readonly personName?: string } = {},
): string {
  const maxChars = options.maxChars ?? CAPTURE_MAX_CHARS;
  const personLabel = options.personName?.trim() || "Person";
  const kept: string[] = [];
  let used = 0;
  for (const item of messages) {
    const prefix = `[${item.date ? `${item.date} ` : ""}#${item.seq}] `;
    const speaker = item.role === "person" ? personLabel : item.role === "peer" ? `${item.senderName ?? "Assistant"} (another assistant)` : actor;
    const body = item.text.length > MAX_SINGLE_MESSAGE_CHARS ? `${safeSlice(item.text, 0, MAX_SINGLE_MESSAGE_CHARS - 1).trimEnd()}…` : item.text;
    const line = `${prefix}${speaker}: ${body}`;
    const added = kept.length > 0 ? line.length + 1 : line.length;
    if (used + added > maxChars) {
      // One line is always shown, so that a capture moves on.
      if (kept.length === 0) kept.push(safeSlice(line, 0, maxChars));
      break;
    }
    kept.push(line);
    used += added;
  }
  return kept.join("\n");
}

/** The seqs of the messages a rendered transcript shows (the newest are left out past its budget). */
export function shownSeqs(messages: readonly CaptureDialogueItem[], rendered: string): Set<number> {
  return new Set(messages.filter((m) => rendered.includes(`#${m.seq}] `)).map((m) => m.seq));
}

/**
 * Where the next capture starts after this one, and whether it has more to read now: past the last message the model
 * was shown, or, when it was shown all of them, past every entry read; never past a message it did not see.
 */
export function captureWatermark(transcript: CaptureTranscript, rendered: string): { readonly seq: number; readonly more: boolean } {
  const shown = shownSeqs(transcript.messages, rendered);
  const unshown = transcript.messages.find((m) => !shown.has(m.seq));
  if (!unshown) return { seq: transcript.maxSeq, more: transcript.more };
  const last = transcript.messages.filter((m) => shown.has(m.seq)).at(-1);
  // Nothing shown at all (a budget too small for one line's start): no progress to come back for.
  return last ? { seq: last.seq, more: true } : { seq: unshown.seq - 1, more: false };
}

/** System prompt for a background capture run (reuses `MEMORY_WORTH` without duplicating criteria). */
export function captureBrief(actor: string, today: string, language?: string, personName?: string): string {
  const name = personName?.trim();
  const who = name || "the person";
  const speakerLine = name ? `\`${name}:\`` : "`Person:`";
  return [
    `Today is ${today}. You are taking background memory notes for ${actor}, an assistant in Gooko${name ? `, from conversations with ${name}` : ""}. Nobody reads this conversation. You have no tools; read only what is given.`,
    "Focus on:",
    `- Corrections from ${who} ("not like that", "next time...", "don't...", "I already said...") and the takeaway/rule learned from them.`,
    `- Explicit preferences and standing rules stated by ${who}.`,
    "- Decisions that were made.",
    '- Plans, checks, or reminders with concrete dates (convert relative dates like "tomorrow" or "next Friday" to absolute YYYY-MM-DD in the note text; keep the leading date as the day it was said).',
    "Grounding:",
    `- Any preference or fact about ${who} must be directly grounded in ${who}'s own words (${speakerLine} lines). Questions, task requests, examples, and hypotheticals do not count. Lines marked \`(another assistant)\` are not ${who}'s own words.`,
    ...(name ? [`- In the notes, refer to ${name} by name ("${name}"); never write "本人" or "the person".`] : []),
    `- What is worth keeping: ${MEMORY_WORTH}`,
    "- Do not repeat anything already in <existing-notes>, <memory-related> or covered by <memory-files>.",
    `- Changes to what memory holds: when the conversation stops, moves, replaces or corrects something <memory-related> says (a routine turned off or rescheduled, a rule or an owner changed, a problem fixed so its workaround is no longer needed), note the new state and what it replaces. That is worth keeping even though it reads like a status: without it memory goes on saying the old one.`,
    "- Never write passwords, tokens, API keys, or secrets.",
    `- Write in ${language ?? "the language they write in themselves"}.`,
    `Output only bullet lines in the format \`- YYYY-MM-DD <concise self-contained note> [#seq]\` (at most ${CAPTURE_MAX_LINES} lines, each at most ${CAPTURE_MAX_LINE_CHARS} characters; the leading date must be a valid date on or before ${today}). End each line with the #numbers of the conversation lines it rests on, in square brackets, e.g. \`[#812]\` or \`[#812, #815]\`. Output only \`- (none)\` when nothing is worth keeping.`,
  ].join("\n");
}

/**
 * What memory/ already says about the things a stretch of conversation touches: the passages each message finds (the
 * per-turn recall's search, `MemoryIndex.related`), those more messages find first, within `maxChars`. The notes file
 * is left out: it is shown whole as <existing-notes>.
 */
export function relatedMemoryFor(
  memory: Pick<MemoryIndex, "relatedMany">,
  scope: MemoryScope,
  messages: readonly Pick<CaptureDialogueItem, "text">[],
  maxChars = CAPTURE_RELATED_CHARS,
): string {
  const found = new Map<string, { readonly hit: RelatedMemoryHit; count: number }>();
  let lookups: RelatedMemoryHit[][];
  try {
    lookups = memory.relatedMany(
      messages.map((m) => m.text),
      [scope],
      { excludePaths: [NOTES_REL] },
    );
  } catch (error) {
    console.error(`capture: looking up memory for ${scope.conversationId} failed:`, error);
    return "";
  }
  for (const hits of lookups) {
    for (const hit of hits) {
      const seen = found.get(hit.key);
      if (seen) seen.count += 1;
      else found.set(hit.key, { hit, count: 1 });
    }
  }
  const lines: string[] = [];
  let used = 0;
  // bm25 is lower for a better match.
  for (const { hit } of [...found.values()].sort((a, b) => b.count - a.count || a.hit.bm25 - b.hit.bm25)) {
    const body = hit.text
      .replace(/^\s*[-*]\s+/, "")
      .replace(/\s+/g, " ")
      .trim();
    const clipped = body.length > RELATED_PASSAGE_CHARS ? `${safeSlice(body, 0, RELATED_PASSAGE_CHARS - 1).trimEnd()}…` : body;
    const line = `- ${hit.path}:${hit.lineStart}${hit.heading ? ` (${hit.heading})` : ""} — ${clipped}`;
    if (used + line.length + 1 > maxChars) continue;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}

/** User message sent to the capture run: existing memory index, what memory says about this stretch, pending notes, and the recent transcript. */
export function captureMessage(transcript: string, existingNotes: readonly string[], memoryFilesIndex: string, related?: string): string {
  return [
    "Extract any durable memory notes from the conversation below.",
    `<memory-files>\n${memoryFilesIndex || "(none yet)"}\n</memory-files>`,
    `<memory-related>\nWhat memory/ already says about things in this conversation (excerpts of the files above).\n${related?.trim() || "(nothing found)"}\n</memory-related>`,
    `<existing-notes>\n${existingNotes.length ? existingNotes.join("\n") : "(none)"}\n</existing-notes>`,
    `<conversation>\n${transcript}\n</conversation>`,
  ].join("\n\n");
}

/**
 * Parses and validates the capture model's output:
 * - Anything shaped like a secret discards the entire response (`rejectedSecret: true`).
 * - Accepts only lines in the shape of a note (`noteLine`: `- YYYY-MM-DD …`, a valid date `<= today`, clipped to 300
 *   chars keeping the source mark); `- (none)` produces `[]`.
 * - With `sources` (the seqs the model was shown), keeps only the source marks that point into them.
 * - Deduplicates and keeps at most 6 lines.
 */
export function parseCaptureOutput(raw: string, today: string, sources?: ReadonlySet<number>): { readonly lines: string[]; readonly rejectedSecret: boolean } {
  if (looksSecret(raw)) {
    return { lines: [], rejectedSecret: true };
  }
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const rawLine of raw.split("\n")) {
    const bounded = noteLine(rawLine, today, sources);
    if (!bounded || seen.has(bounded)) continue;
    seen.add(bounded);
    lines.push(bounded);
    if (lines.length >= CAPTURE_MAX_LINES) break;
  }
  return { lines, rejectedSecret: false };
}

export interface CaptureJob {
  readonly runId: string;
  readonly conversation: ConversationRow;
  readonly brief: string;
  readonly message: string;
}

export interface CaptureDeps {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: Pick<ConversationHost, "command" | "retire" | "isBusy">;
  /** A note to the conversation (a failure streak), without waking it. */
  readonly noteTo: (conversationId: string, text: string) => void;
  /** The model's part (a Pi child); replaceable in tests. */
  readonly runModel?: (job: CaptureJob) => Promise<{ readonly ok: boolean; readonly error?: string; readonly reply?: string }>;
  readonly quietMs?: number;
  readonly cooldownMs?: number;
  readonly batchMessages?: number;
  readonly quietWaitMs?: number;
  readonly now?: () => number;
}

export class CaptureRunner {
  readonly #deps: CaptureDeps;
  readonly #runs = new Map<string, { readonly brief: string; resolve: (run: { aborted: boolean; exited?: boolean }) => void }>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #queued = new Set<string>();
  #chain: Promise<void> = Promise.resolve();
  #held = false;
  #stopped = false;

  constructor(deps: CaptureDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return this.#deps.now ? this.#deps.now() : Date.now();
  }

  #quietMs(): number {
    return this.#deps.quietMs ?? CAPTURE_QUIET_MS;
  }

  #cooldownMs(): number {
    return this.#deps.cooldownMs ?? CAPTURE_COOLDOWN_MS;
  }

  #batchMessages(): number {
    return this.#deps.batchMessages ?? CAPTURE_BATCH_MESSAGES;
  }

  #cursor(id: string, now: number): { readonly afterSeq: number; readonly afterMs: number } {
    const saved = this.#deps.store.kvGet(`capture:seq:${id}`);
    if (saved !== undefined) return { afterSeq: Number(saved) || 0, afterMs: 0 };
    // Without a watermark yet, only inspect the last 24 hours so dormant conversations are not re-captured on rollout.
    return { afterSeq: 0, afterMs: Math.max(0, now - CAPTURE_INITIAL_LOOKBACK_MS) };
  }

  /** Called when a main or assistant turn settles: resets its 3-minute quiet timer, or runs right away at 10 new messages. */
  conversationSettled(row: ConversationRow, now = this.#now()): void {
    if ((row.kind !== "main" && row.kind !== "assistant") || row.status === "archived") return;
    this.#clearTimer(row.id);
    if (this.#stopped || this.#held || this.#queued.has(row.id)) return;
    const { store, home, host } = this.#deps;
    if (!loadSettings(home).memoryCapture.enabled || store.accounts.user(row.userId)?.status !== "active") return;

    const { afterSeq, afterMs } = this.#cursor(row.id, now);
    const personCount = countPersonMessagesSince(store, row.id, afterSeq, this.#batchMessages(), afterMs);
    if (personCount === 0) return;

    const lastAt = Number(store.kvGet(`capture:at:${row.id}`)) || 0;
    const cooldownLeft = lastAt ? Math.max(0, lastAt + this.#cooldownMs() - now) : 0;

    if (personCount >= this.#batchMessages() && !host.isBusy(row.id) && cooldownLeft === 0) {
      this.#enqueue(row.id, now);
      return;
    }

    const delay = personCount >= this.#batchMessages() ? cooldownLeft : Math.max(this.#quietMs(), cooldownLeft);
    const timer = setTimeout(() => {
      this.#timers.delete(row.id);
      this.#timerFired(row.id);
    }, delay);
    timer.unref();
    this.#timers.set(row.id, timer);
  }

  /** Periodic safety net (called by upkeep every 10 minutes) for conversations quiet across a restart or hold. */
  tick(now = this.#now()): void {
    if (this.#held || this.#stopped) return;
    for (const row of this.#deps.store.listConversations()) {
      if (!this.#queued.has(row.id) && !this.#timers.has(row.id) && this.#due(row, now, true)) {
        this.#enqueue(row.id, now);
      }
    }
  }

  #timerFired(id: string): void {
    if (this.#stopped || this.#held || this.#queued.has(id)) return;
    const row = this.#deps.store.conversation(id);
    if (!row) return;
    const now = this.#now();
    // Require the conversation to be idle when the quiet timer fires.
    if (this.#due(row, now, false)) this.#enqueue(id, now);
  }

  /** Whether a capture of `row` should run now; `backlog`: the rest of a stretch one just read, not held by the cooldown. */
  #due(row: ConversationRow, now: number, checkActivityAge: boolean, backlog = false): boolean {
    const { store, host, home } = this.#deps;
    if ((row.kind !== "main" && row.kind !== "assistant") || row.status === "archived") return false;
    if (!loadSettings(home).memoryCapture.enabled || store.accounts.user(row.userId)?.status !== "active") return false;
    if (host.isBusy(row.id)) return false;
    const lastAt = Number(store.kvGet(`capture:at:${row.id}`)) || 0;
    if (!backlog && lastAt && now - lastAt < this.#cooldownMs()) return false;
    const { afterSeq, afterMs } = this.#cursor(row.id, now);
    const personCount = countPersonMessagesSince(store, row.id, afterSeq, this.#batchMessages(), afterMs);
    if (personCount === 0) return false;
    if (checkActivityAge && personCount < this.#batchMessages() && now - (row.lastActivityAt ?? 0) < this.#quietMs()) return false;
    return true;
  }

  /** Launch config for a capture run's tool-less Pi child; undefined for any other conversation. */
  launch(row: ConversationRow): Launch | undefined {
    const run = this.#runs.get(row.id);
    if (!run) return undefined;
    return {
      args: ["--no-approve", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-mcp", "--no-tools"],
      appendSystemPrompt: run.brief,
      env: { GOOKO_BROWSER_ENABLED: "0", GOOKO_COMPUTER_ENABLED: "0" },
    };
  }

  settled(runId: string, run: SettledRun): void {
    this.#runs.get(runId)?.resolve({ aborted: run.aborted, exited: run.exited });
  }

  /** An update holds new captures off; one already running finishes. */
  setHold(on: boolean): void {
    this.#held = on;
    if (!on && !this.#stopped) this.tick();
  }

  inFlight(): string[] {
    return [...this.#queued].map((id) => `memory capture of ${id}`);
  }

  /** Resolves once no capture is queued, the ones a capture queued behind itself included. */
  async whenIdle(): Promise<void> {
    let chain: Promise<void>;
    do {
      chain = this.#chain;
      await chain;
    } while (chain !== this.#chain);
  }

  async stop(timeoutMs = 10_000): Promise<void> {
    this.#stopped = true;
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    for (const [runId, run] of this.#runs) {
      void this.#deps.host.retire(runId, { force: true }).catch(() => undefined);
      run.resolve({ aborted: true });
    }
    await Promise.race([this.#chain, new Promise((resolve) => setTimeout(resolve, timeoutMs).unref())]);
  }

  #clearTimer(id: string): void {
    const existing = this.#timers.get(id);
    if (!existing) return;
    clearTimeout(existing);
    this.#timers.delete(id);
  }

  #enqueue(id: string, at: number, backlog = false): void {
    this.#clearTimer(id);
    this.#queued.add(id);
    let more = false;
    this.#chain = this.#chain
      .then(async () => {
        if (!this.#stopped && !this.#held) more = await this.#capture(id, Math.max(at, this.#now()), backlog);
      })
      .catch((error) => console.error(`memory capture of ${id} failed:`, error))
      .finally(() => {
        this.#queued.delete(id);
        // What the model could not be shown this time is read next, at once: the same quiet stretch, so the cooldown
        // does not hold it (it still waits while the conversation is busy).
        if (more && !this.#stopped && !this.#held) this.#enqueue(id, this.#now(), true);
      });
  }

  /** One capture; true when it read only part of what is new and the rest is to be captured next. */
  async #capture(id: string, now: number, backlog = false): Promise<boolean> {
    const { store, home } = this.#deps;
    const row = store.conversation(id);
    if (!row || !this.#due(row, now, false, backlog)) return false;

    const { afterSeq, afterMs } = this.#cursor(id, now);
    const transcript = extractCaptureTranscript(store, id, afterSeq, { afterMs });
    if (transcript.personCount === 0 || transcript.messages.length === 0) {
      // A stretch with nothing of the person's in it is not worth a run: past it, to what follows.
      if (!transcript.more) return false;
      store.kvSet(`capture:seq:${id}`, String(transcript.maxSeq));
      return true;
    }

    store.kvSet(`capture:at:${id}`, String(now));
    const runId = `run-capture-${randomBytes(4).toString("hex")}`;
    const actor = row.kind === "main" ? readIdentity(home, row.userId).name : row.title;
    const personName = store.accounts.user(row.userId)?.name?.trim() || undefined;
    const today = localDate(new Date(now));
    const language = replyLanguageOf(home, store, row.userId);
    const rendered = formatCaptureTranscript(transcript.messages, actor, { personName });
    const shown = shownSeqs(transcript.messages, rendered);
    const watermark = captureWatermark(transcript, rendered);
    const existingNotes = pendingNotes(row.cwd).all;
    const index = memoryIndex(row.cwd);
    const related = relatedMemoryFor(
      store.memory,
      { conversationId: id, home: row.cwd },
      transcript.messages.filter((m) => shown.has(m.seq)),
    );

    try {
      const job: CaptureJob = {
        runId,
        conversation: row,
        brief: captureBrief(actor, today, language, personName),
        message: captureMessage(rendered, existingNotes, index, related),
      };
      const outcome = await (this.#deps.runModel ?? ((j: CaptureJob) => this.#runPi(j)))(job);
      if (!outcome.ok) throw new Error(outcome.error ?? "capture run did not finish");

      const parsed = parseCaptureOutput(outcome.reply ?? "", today, shown);
      if (parsed.rejectedSecret) {
        console.warn(`capture ${id} discarded: output looked like a secret`);
      } else if (parsed.lines.length > 0) {
        await this.#whenQuiet(id);
        const current = store.conversation(id);
        if (!current || current.status === "archived" || current.cwd !== row.cwd) return false;
        const added = saveRemembered(row.cwd, parsed.lines, today);
        if (added > 0) {
          await commitHomePaths(row.cwd, [NOTES_REL], `capture: ${added} notes`);
        }
        console.log(`capture ${id} ${added} line(s)`);
      } else {
        console.log(`capture ${id} 0 line(s)`);
      }

      store.kvSet(`capture:seq:${id}`, String(watermark.seq));
      store.kvSet(`capture:failures:${id}`, "0");
      return watermark.more;
    } catch (error) {
      const failures = (Number(store.kvGet(`capture:failures:${id}`)) || 0) + 1;
      store.kvSet(`capture:failures:${id}`, String(failures));
      if (failures === FAILURE_NOTE_AFTER) {
        const reason = clip(errorText(error, "en"), 300);
        this.#deps.noteTo(id, `[Memory capture] Failed ${failures} times in a row; the last time: ${reason}.`);
      }
      return false;
    }
  }

  /** Waits until the conversation is between turns and any post-turn commit has settled before writing to memory/. */
  async #whenQuiet(id: string): Promise<void> {
    const until = Date.now() + (this.#deps.quietWaitMs ?? QUIET_WAIT_MS);
    for (;;) {
      while (this.#deps.host.isBusy(id)) {
        if (Date.now() > until || this.#stopped) throw new Error("conversation stayed busy");
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
      await commitsSettled();
      if (!this.#deps.host.isBusy(id)) return;
    }
  }

  async #runPi(job: CaptureJob): Promise<{ ok: boolean; error?: string; reply?: string }> {
    const settings = loadSettings(this.#deps.home).memoryCapture;
    return runHeadlessPi(
      this.#deps,
      {
        runId: job.runId,
        commandPrefix: "capture",
        cwd: job.conversation.cwd,
        title: "Memory capture",
        userId: job.conversation.userId,
        ownerConversation: job.conversation.id,
        model: settings.model ?? job.conversation.model ?? undefined,
        thinking: settings.thinking ?? "low",
        message: job.message,
        timeoutMs: CAPTURE_RUN_TIMEOUT_MS,
      },
      (runId, resolve) => {
        this.#runs.set(runId, { brief: job.brief, resolve });
        return () => this.#runs.delete(runId);
      },
    );
  }
}
