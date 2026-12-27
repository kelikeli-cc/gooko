import type { DraftRecord } from "../../../src/protocol.ts";
import { parseQuote } from "../../../src/shared/message-quote.ts";

/** A draft as it arrives (a `draft` message, or the answer to `conversations.draft.save`): nothing of it is taken on trust. */
interface DraftUpdate {
  readonly text?: unknown;
  readonly updatedAt?: unknown;
  readonly files?: unknown;
  readonly quote?: unknown;
}

/** Updates the draft snapshot used when a renderer opens after the server connection. */
export function applyDraftUpdate(
  drafts: Readonly<Record<string, DraftRecord>>,
  conversation: unknown,
  { text, updatedAt, files, quote }: DraftUpdate,
): Readonly<Record<string, DraftRecord>> {
  if (typeof conversation !== "string" || !conversation || typeof updatedAt !== "number") return drafts;
  const known = drafts[conversation]?.updatedAt;
  if (known !== undefined && known > updatedAt) return drafts;
  const refs = Array.isArray(files) && files.length > 0 ? files : undefined;
  const replies = parseQuote(quote);
  if ((typeof text === "string" && text.trim()) || refs || replies) {
    const words = typeof text === "string" ? text : "";
    return { ...drafts, [conversation]: { text: words, updatedAt, ...(refs ? { files: refs } : {}), ...(replies ? { quote: replies } : {}) } };
  }
  if (!Object.hasOwn(drafts, conversation)) return drafts;
  const next = { ...drafts };
  delete next[conversation];
  return next;
}
