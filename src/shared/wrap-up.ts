// The wrap-up line under a turn's last reply: what the person has to do next
// (`todo`) and one or two quick replies, given by the `wrap_up` tool right before the turn's closing message. The bridge
// checks a call with `wrapUpCheck`; the server reads the same arguments back from the stored messages for the to-do line
// and the dock's buttons (`Dock.next`). An older reply's hidden to-do comment still counts where no call gives one.

import { ownerTodo } from "./owner-todo.ts";

export const WRAP_UP_TOOL = "wrap_up";
/**
 * Display columns (`wrapUpColumns`): a line to take in at a glance, on a phone too. A wide character (CJK, full-width,
 * an emoji) takes two, so about 24 in Chinese and 48 in English or German. Never lower: stored calls are read back
 * with the same check, and 48 keeps every call the old limit (24 characters) took.
 */
export const WRAP_UP_MAX_COLUMNS = 48;
export const WRAP_UP_MAX_REPLIES = 2;

export interface WrapUp {
  readonly todo?: string;
  readonly replies: readonly string[];
}

const clean = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
// East Asian Wide and Fullwidth (Hangul Jamo, CJK punctuation and ideographs, kana, Hangul syllables, compatibility
// and full-width forms, the supplementary ideograph planes) and emoji drawn as emoji.
const WIDE =
  /[\p{Emoji_Presentation}\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6\u{1B000}-\u{1B2FF}\u{20000}-\u{3FFFD}]/u;
// Combining marks, zero-width spaces and joiners, variation selectors: drawn on the character before them.
const ZERO_WIDTH = /^(?:\p{Mn}|\p{Me}|[\u200B-\u200F]|\p{Variation_Selector})$/u;

/** How many columns `text` takes: a wide character 2, a combining or zero-width one 0, any other 1. */
export function wrapUpColumns(text: string): number {
  let columns = 0;
  for (const char of text) columns += ZERO_WIDTH.test(char) ? 0 : WIDE.test(char) ? 2 : 1;
  return columns;
}

const tooLong = (what: string, text: string) =>
  `${what} is ${wrapUpColumns(text)} columns wide; keep it to ${WRAP_UP_MAX_COLUMNS} (a Chinese, Japanese or Korean character or an emoji counts as 2).`;

/** A call's arguments as a wrap-up, or what is wrong with them (said to the model, which calls again). */
export function parseWrapUp(args: unknown): { readonly ok: true; readonly value: WrapUp } | { readonly ok: false; readonly error: string } {
  const raw = (args && typeof args === "object" ? args : {}) as { todo?: unknown; replies?: unknown };
  const todo = clean(raw.todo);
  if (raw.todo !== undefined && !todo) return { ok: false, error: "`todo` is empty: leave it out, or say what your person has to do." };
  if (wrapUpColumns(todo) > WRAP_UP_MAX_COLUMNS) return { ok: false, error: tooLong("`todo`", todo) };
  const list = raw.replies === undefined ? [] : Array.isArray(raw.replies) ? raw.replies : undefined;
  if (!list) return { ok: false, error: "`replies` must be a list of { label }." };
  if (list.length > WRAP_UP_MAX_REPLIES) return { ok: false, error: `At most ${WRAP_UP_MAX_REPLIES} replies; you gave ${list.length}.` };
  const replies = list.map((reply) => clean((reply as { label?: unknown } | null)?.label));
  if (replies.some((label) => !label)) return { ok: false, error: "Every reply needs a non-empty `label`." };
  const long = replies.find((label) => wrapUpColumns(label) > WRAP_UP_MAX_COLUMNS);
  if (long) return { ok: false, error: tooLong(`The reply "${long}"`, long) };
  if (new Set(replies).size !== replies.length) return { ok: false, error: "The two replies say the same thing." };
  if (!todo && replies.length === 0) return { ok: false, error: "Give `todo`, `replies` or both." };
  return { ok: true, value: { ...(todo ? { todo } : {}), replies } };
}

type Block = { readonly type?: unknown; readonly id?: unknown; readonly name?: unknown; readonly arguments?: unknown; readonly text?: unknown };
const blocksOf = (content: unknown): readonly Block[] => (Array.isArray(content) ? (content as Block[]) : []);
const hasText = (blocks: readonly Block[]) => blocks.some((block) => block?.type === "text" && typeof block.text === "string" && block.text.trim());
const hasCalls = (blocks: readonly Block[]) => blocks.some((block) => block?.type === "toolCall");

/** A `wrap_up` call that stands, and whether its message's own text is the reply it closes (`closes`). */
export interface WrapUpCall {
  readonly callId: string;
  readonly value: WrapUp;
  readonly closes: boolean;
}

/**
 * Whether the `wrap_up` call `callId` in an assistant message's blocks stands: the message's only tool call (a batch
 * with other calls goes on to another request), with valid arguments. The bridge refuses a call that does not; the
 * server reads only one that does.
 *
 * Two forms stand. The call comes first and the closing message after it, in a message of its own that makes no tool
 * call (`closes: false`): what the turn's last reply has to be, since a model may hand back the text it writes before a
 * tool call only as a summary in a thinking block (Claude Opus 5.5's progress updates), which the person never reads in
 * full. Or the message's own text came first and the call closes it (`closes: true`): what replies stored before that
 * change do, and still a reply the person read in full, since its text is a text block.
 */
export function wrapUpCheck(
  content: unknown,
  callId: string,
): { readonly ok: true; readonly value: WrapUp; readonly closes: boolean } | { readonly ok: false; readonly error: string } {
  const blocks = blocksOf(content);
  const call = blocks.find((block) => block?.type === "toolCall" && block.id === callId);
  if (!call) return { ok: false, error: "This call is not in your last message." };
  if (blocks.some((block) => block?.type === "toolCall" && block !== call)) {
    return { ok: false, error: "Call wrap_up alone, as the only tool call of its message." };
  }
  const parsed = parseWrapUp(call.arguments);
  return parsed.ok ? { ...parsed, closes: Boolean(hasText(blocks)) } : parsed;
}

/** The standing `wrap_up` call of an assistant message (`wrapUpCheck`), in either form. */
export function wrapUpCallOf(content: unknown): WrapUpCall | undefined {
  const call = blocksOf(content).find((block) => block?.type === "toolCall" && block.name === WRAP_UP_TOOL && typeof block.id === "string");
  if (!call) return undefined;
  const checked = wrapUpCheck(content, call.id as string);
  return checked.ok ? { callId: call.id as string, value: checked.value, closes: checked.closes } : undefined;
}

type Message = { readonly role?: string; readonly content?: unknown; readonly stopReason?: string; readonly toolCallId?: string; readonly isError?: boolean };
const messageOf = (entry: unknown): Message | undefined => {
  const raw = entry as { type?: string; message?: Message } | undefined;
  return raw?.type === "message" ? raw.message : undefined;
};

/**
 * The wrap-up the assistant message at `index` of a run of stored entries carries as its turn's reply: its own call
 * when its text came first (`closes`), else the call of the assistant message right before it, when it makes no tool
 * call itself and only that call's result lies between them. `entries` are raw Pi entries, oldest first.
 */
export function replyWrapUp(entries: readonly unknown[], index: number): { readonly callId: string; readonly value: WrapUp } | undefined {
  const reply = messageOf(entries[index]);
  if (reply?.role !== "assistant") return undefined;
  const own = wrapUpCallOf(reply.content);
  if (own?.closes) return own;
  if (hasCalls(blocksOf(reply.content))) return undefined;
  const result = messageOf(entries[index - 1]);
  const before = messageOf(entries[index - 2]);
  if (result?.role !== "toolResult" || result.isError === true || before?.role !== "assistant") return undefined;
  if (before.stopReason === "aborted" || before.stopReason === "error") return undefined;
  const call = wrapUpCallOf(before.content);
  return call && !call.closes && call.callId === result.toolCallId ? call : undefined;
}

/**
 * For each of a run of stored entries (oldest first), the wrap-up it carries from the message before it
 * (`replyWrapUp`, not a reply's own closing call). `before` gives the two entries before the run, asked for only when a
 * reply at its start needs them.
 */
export function carriedWrapUps(entries: readonly unknown[], before: () => readonly unknown[]): (WrapUp | undefined)[] {
  let earlier: readonly unknown[] | undefined;
  return entries.map((entry, index) => {
    const reply = messageOf(entry);
    if (reply?.role !== "assistant" || hasCalls(blocksOf(reply.content))) return undefined;
    if (index >= 2) return replyWrapUp(entries.slice(index - 2, index + 1), 2)?.value;
    earlier ??= before();
    const run = [...earlier, ...entries.slice(0, index + 1)].slice(-3);
    return replyWrapUp(run, run.length - 1)?.value;
  });
}

/** Whether every tool call the message made is a `wrap_up`: then it ended the turn as a plain reply does. */
export function onlyWrapUpCalls(content: unknown): boolean {
  const calls = blocksOf(content).filter((block) => block?.type === "toolCall");
  return calls.length > 0 && calls.every((block) => block.name === WRAP_UP_TOOL);
}

/**
 * What an assistant message says its person has to do next: the `todo` of the wrap-up it carries (`carried`, from
 * `replyWrapUp`; else its own closing call), else the hidden comment its text ends on.
 */
export function messageTodo(content: unknown, carried?: WrapUp): string | undefined {
  const own = wrapUpCallOf(content);
  const called = carried ?? (own?.closes ? own.value : undefined);
  if (called?.todo) return called.todo;
  const texts =
    typeof content === "string"
      ? [content]
      : blocksOf(content).flatMap((block) => (block?.type === "text" && typeof block.text === "string" ? [block.text] : []));
  let todo: string | undefined;
  for (const text of texts) todo = ownerTodo(text) ?? todo;
  return todo ?? (texts.length > 1 ? ownerTodo(texts.join("\n")) : undefined);
}
