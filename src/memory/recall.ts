// What a long-term conversation can look up of its own past word for word (recall_history / read_history), and which
// of them, left alone, are big enough to compact before their person comes back (`/gooko-tidy`, docs/memory.md).

import { join } from "node:path";
import { clientError } from "../client-errors.ts";
import { projectUserText } from "../files/user-entry.ts";
import type { GookoDialogContext } from "../gooko/dialog.ts";
import { parseCommandKeyMarker } from "../gooko/input-format.ts";
import type { GookoHome } from "../home.ts";
import { loadSettings } from "../settings.ts";
import type { ConversationRow, Store } from "../store.ts";
import { cleanMessageForRecall, formatAutoRecall } from "./related.ts";
import type { MemoryScope } from "./search-index.ts";

/** A conversation left alone this long is compacted when big (its one-hour prompt cache has run out by then). */
export const TIDY_AFTER_MS = 60 * 60_000;
/** The least size worth asking about; the bridge decides by the model's window (extensions/long-term-memory.ts thresholds). */
export const TIDY_FLOOR_TOKENS = 100_000;

interface UsageLike {
  readonly totalTokens?: number;
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}
interface EntryLike {
  readonly type?: string;
  readonly timestamp?: string;
  readonly display?: boolean;
  readonly content?: unknown;
  readonly usage?: UsageLike;
  readonly message?: { readonly role?: string; readonly content?: unknown; readonly usage?: UsageLike; readonly toolName?: string };
}

const tokensOf = (u: UsageLike | undefined) => (u ? u.totalTokens || (u.input ?? 0) + (u.output ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0) : 0);

/** Tokens in the context after the latest model call, as Pi counts them; undefined right after a compaction. */
export function contextTokens(entries: readonly { readonly entry: unknown }[]): number | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!.entry as EntryLike;
    if (e?.type === "compaction") return undefined;
    const tokens = e?.type === "usage" ? tokensOf(e.usage) : e?.message?.role === "assistant" ? tokensOf(e.message.usage) : 0;
    if (tokens > 0) return tokens;
  }
  return undefined;
}

/** A person's Gooko and assistants that were left alone long enough and are big enough to compact now. */
export function tidyDue(store: Store, isRunning: (id: string) => boolean, now = Date.now()): string[] {
  return store
    .listConversations()
    .filter(
      (row) =>
        (row.kind === "main" || row.kind === "assistant") &&
        row.status !== "archived" &&
        !isRunning(row.id) &&
        typeof row.lastActivityAt === "number" &&
        now - row.lastActivityAt >= TIDY_AFTER_MS &&
        (contextTokens(store.entries(row.id, 40)) ?? 0) >= TIDY_FLOOR_TOKENS,
    )
    .map((row) => row.id);
}

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((block: { type?: string; text?: string; name?: string }) =>
            block?.type === "text" ? (block.text ?? "") : block?.type === "toolCall" ? `[${block.name ?? "tool"}]` : "",
          )
          .filter(Boolean)
          .join("\n")
      : "";

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** Total character budget returned by one `read_history` call so a single span cannot flood context. */
export const MAX_READ_HISTORY_CHARS = 24_000;

/** Formats a timestamp in local time (`YYYY-MM-DD HH:MM`) so recalled history matches the host Mac's clock. */
export function formatLocalTimestamp(input: string | number | undefined): string {
  if (input === undefined) return "";
  const date = new Date(input);
  if (Number.isNaN(date.getTime())) return typeof input === "string" ? input.slice(0, 16).replace("T", " ") : "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Coordinates periodic `/gooko-tidy` sweeps: skips conversations already tidied at their latest activity timestamp,
 * avoids overlapping runs for the same conversation, and only commits completion after `runTidy` ran and succeeded
 * (false: skipped, e.g. while Gooko restarts, so a later sweep tries again).
 */
export function createTidyRunner(
  store: Store,
  isRunning: (id: string) => boolean,
  runTidy: (id: string) => Promise<boolean>,
  onError: (id: string, error: unknown) => void = (id, error) => console.error(`tidying ${id} failed:`, error),
) {
  const tidied = new Map<string, number>();
  const inFlight = new Set<string>();
  return (now = Date.now()): Promise<void>[] => {
    const started: Promise<void>[] = [];
    for (const id of tidyDue(store, isRunning, now)) {
      const at = store.conversation(id)?.lastActivityAt ?? 0;
      if (tidied.get(id) === at || inFlight.has(id)) continue;
      inFlight.add(id);
      const job = runTidy(id)
        .then((ran) => {
          if (ran) tidied.set(id, at);
        })
        .catch((error) => onError(id, error))
        .finally(() => {
          inFlight.delete(id);
        });
      started.push(job);
    }
    return started;
  };
}

/** One stored entry as a line of plain text, or undefined for what is not part of the conversation. */
function entryLine(seq: number, raw: unknown, commandMessage?: string, meta?: { readonly commandKey?: string | null }): string | undefined {
  const e = raw as EntryLike;
  const formatted = formatLocalTimestamp(e?.timestamp);
  const when = formatted ? `${formatted} ` : "";
  if (e?.type === "compaction") return `#${seq} ${when}(compacted here)`;
  if (e?.type === "custom_message" && e.display) return `#${seq} ${when}note: ${clip(textOf(e.content), 1500)}`;
  const m = e?.type === "message" ? e.message : undefined;
  if (!m) return undefined;
  if (m.role === "user") {
    const clean = projectUserText(textOf(m.content), commandMessage, {
      stripCommandKey: Boolean(meta?.commandKey),
    });
    return `#${seq} ${when}person: ${clip(clean, 4000)}`;
  }
  if (m.role === "assistant") {
    const text = textOf(m.content);
    return text ? `#${seq} ${when}you: ${clip(text, 4000)}` : undefined;
  }
  if (m.role === "toolResult") return `#${seq} ${when}${m.toolName ?? "tool"} result: ${clip(textOf(m.content), 600)}`;
  return undefined;
}

/** Whose memory a recall looks in: this conversation's home, or with `everywhere` all of its person's Gooko and assistants. */
function memoryScopes(store: Store, anchor: ConversationRow, everywhere: boolean): MemoryScope[] {
  const own = anchor.kind === "main" || anchor.kind === "assistant" ? [{ conversationId: anchor.id, home: anchor.cwd }] : [];
  if (!everywhere) return own;
  const others = store
    .listConversations()
    .filter((c) => c.id !== anchor.id && c.userId === anchor.userId && (c.kind === "main" || c.kind === "assistant") && c.status !== "archived")
    .map((c) => ({ conversationId: c.id, home: c.cwd }));
  return [...own, ...others];
}

export function recallHistory(store: Store, row: ConversationRow, input: { query?: unknown; everywhere?: unknown }) {
  const query = typeof input.query === "string" ? input.query.trim() : "";
  if (!query) throw new Error("query is required");
  const anchor = row;
  const everywhere = input.everywhere === true;
  const scopes = memoryScopes(store, anchor, everywhere);
  const homes = new Map(scopes.map((s) => [s.conversationId, s.home]));
  const memories = store.memory.search(query, scopes).map((hit) => ({
    ...(hit.conversationId === anchor.id ? {} : { conversation: hit.conversationId, title: store.conversation(hit.conversationId)?.title }),
    // Another home's file by its full path: this one's are relative to the working directory.
    path: hit.conversationId === anchor.id ? hit.path : join(homes.get(hit.conversationId) ?? "", hit.path),
    lines: hit.lines,
    ...(hit.heading ? { heading: hit.heading } : {}),
    ...(hit.history ? { superseded: true } : {}),
    ...(hit.partial ? { partial: true } : {}),
    text: hit.snippet,
  }));
  const found = store.search({
    query,
    userId: anchor.userId,
    includeArchived: true,
    limit: 12,
    ...(everywhere ? { scope: "all" as const } : { scope: "conversation" as const, conversationId: anchor.id }),
  });
  return {
    memories,
    matches: found.messages.map((hit) => ({
      ...(hit.conversationId === anchor.id ? {} : { conversation: hit.conversationId, title: hit.conversationTitle }),
      seq: hit.seq,
      when: formatLocalTimestamp(hit.timestampMs),
      from: hit.role === "user" ? "person" : hit.role === "assistant" ? "you" : hit.role,
      text: hit.snippet,
    })),
  };
}

export function readHistory(
  store: Store,
  row: ConversationRow,
  input: { seq?: unknown; conversation?: unknown; before?: unknown; after?: unknown },
  maxChars = MAX_READ_HISTORY_CHARS,
) {
  const id = typeof input.conversation === "string" && input.conversation.trim() ? input.conversation.trim() : row.id;
  // Someone else's conversation is not there for this one.
  if (store.conversation(id)?.userId !== row.userId) throw clientError(`No such conversation: ${id}`, `没有这个对话：${id}`, "not_found");
  const seq = Number(input.seq);
  if (!Number.isFinite(seq)) throw new Error("seq is required");
  const span = (raw: unknown) => Math.max(0, Math.min(30, Number.isFinite(Number(raw)) ? Number(raw) : 6));
  const around = store.entriesAround(id, seq, span(input.before), span(input.after));
  const cmdMeta = store.commandMetaBatch(around.entries.map((e) => e.commandKey ?? ""));
  const rendered = around.entries.flatMap((e) => {
    const cmdMessage = e.commandKey ? cmdMeta.get(e.commandKey)?.commandMessage : undefined;
    const line = entryLine(e.seq, e.entry, cmdMessage, { commandKey: e.commandKey });
    return line ? [{ seq: e.seq, line }] : [];
  });
  if (rendered.length === 0) {
    return { conversation: id, messages: [], more: { before: around.hasOlder, after: around.hasNewer } };
  }
  // Anchor on the requested `seq` (or closest entry) and expand outward within the char budget so the match is never dropped.
  let anchor = rendered.findIndex((item) => item.seq >= seq);
  if (anchor < 0) anchor = rendered.length - 1;
  let start = anchor;
  let end = anchor;
  let used = rendered[anchor]!.line.length;
  let left = anchor - 1;
  let right = anchor + 1;
  let takeLeft = true;
  while (left >= 0 || right < rendered.length) {
    const canLeft = left >= 0 && used + 1 + rendered[left]!.line.length <= maxChars;
    const canRight = right < rendered.length && used + 1 + rendered[right]!.line.length <= maxChars;
    if (!canLeft && !canRight) break;
    if ((takeLeft && canLeft) || !canRight) {
      used += 1 + rendered[left]!.line.length;
      start = left;
      left -= 1;
      takeLeft = false;
    } else {
      used += 1 + rendered[right]!.line.length;
      end = right;
      right += 1;
      takeLeft = true;
    }
  }
  return {
    conversation: id,
    messages: rendered.slice(start, end + 1).map((item) => item.line),
    more: { before: around.hasOlder || start > 0, after: around.hasNewer || end < rendered.length - 1 },
  };
}

/** Automatic per-turn recall from the conversation's own memory/ (main & assistants only). */
export function autoRecall(
  home: Pick<GookoHome, "root">,
  store: Store,
  row: ConversationRow,
  input: { text?: unknown; exclude?: unknown },
): { readonly text?: string; readonly keys: string[] } {
  if (row.kind !== "main" && row.kind !== "assistant") return { keys: [] };
  if (!loadSettings(home).memoryRecall.enabled || store.accounts.user(row.userId)?.status !== "active") return { keys: [] };
  const text = typeof input.text === "string" ? input.text : "";
  if (!text.trim()) return { keys: [] };
  const cmdKey = parseCommandKeyMarker(text);
  const cmdMessage = cmdKey ? store.commandMessageForConversation(row.id, cmdKey) : undefined;
  const cleanText = cleanMessageForRecall(text, cmdMessage);
  if (!cleanText) return { keys: [] };
  const exclude = Array.isArray(input.exclude) ? input.exclude.filter((k): k is string => typeof k === "string") : [];
  const hits = store.memory.related(cleanText, [{ conversationId: row.id, home: row.cwd }], { exclude });
  const formatted = formatAutoRecall(hits);
  if (!formatted.text) return { keys: [] };
  console.log(`auto-recall ${row.id} got ${formatted.count} passage(s), ${formatted.text.length} chars`);
  return { text: formatted.text, keys: formatted.keys };
}

export function handleMemoryDialog(
  ctx: Pick<GookoDialogContext, "home" | "store" | "dreams">,
  row: ConversationRow,
  method: string,
  input: Record<string, unknown>,
): unknown {
  switch (method) {
    case "recall_history":
      return recallHistory(ctx.store, row, input);
    case "read_history":
      return readHistory(ctx.store, row, input);
    case "memory_recall":
      return autoRecall(ctx.home, ctx.store, row, input);
    case "dream":
      return { text: ctx.dreams.start(row) };
    case "dream_report":
      return { reports: ctx.dreams.takeReports(row.id) };
    default:
      throw new Error(`unknown memory method: ${method}`);
  }
}
