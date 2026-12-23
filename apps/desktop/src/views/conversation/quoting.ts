// Quoting a passage of the conversation to reply to it: what a selection quotes, which entry it came from, and what
// the message list can do about it. How a quote reads to the model is the server's (src/shared/message-quote.ts).
import { createContext } from "react";
import type { MessageQuote, ProjectedEntry } from "../../../../../src/protocol.ts";
import { FINAL_ANSWER_ATTR } from "./settleAnchor.ts";

export interface QuoteActions {
  /** Puts it in the composer. None where nothing can be sent, or while the composer edits a queued message. */
  readonly quote?: (quote: MessageQuote) => void;
  /** Goes to the entry a quote came from. */
  readonly jumpTo?: (seq: number) => void;
}

export const QuoteActionsContext = createContext<QuoteActions>({});

/** A message as the list draws it: a person's own, or an assistant's turn. */
export type DrawnMessage = { readonly entry: ProjectedEntry } | { readonly entries: readonly ProjectedEntry[] };

/** The entry a jump back to a message should aim at: of a turn its last words, since a jump to a tool call would open its steps. */
export function quotedSeq(message: DrawnMessage): number | undefined {
  if ("entry" in message) return message.entry.seq;
  const words = message.entries.findLast((entry) => entry.kind === "assistant" && entry.parts.some((part) => part.type === "text" && part.text.trim()));
  return (words ?? message.entries[0])?.seq;
}

export interface QuotedSelection {
  readonly text: string;
  readonly range: Range;
  /** The message it lies in (`data-item-id`). */
  readonly item: HTMLElement;
  readonly itemId: string;
}

const itemOf = (node: Node): HTMLElement | null => (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>("[data-item-id]") ?? null;

/** The selection as a quote: its words, when they are all from one message in `root`. */
export function quotedSelection(root: HTMLElement): QuotedSelection | undefined {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  if (!range.intersectsNode(root)) return undefined;
  const words = range.toString().trim();
  if (!words) return undefined;
  for (const item of new Set([itemOf(range.startContainer), itemOf(range.endContainer)])) {
    if (!item || !root.contains(item)) continue;
    // A triple click ends the selection at the start of whatever comes next: what counts is whose words are in it.
    const inside = range.cloneRange();
    if (!item.contains(range.startContainer)) inside.setStart(item, 0);
    if (!item.contains(range.endContainer)) inside.setEnd(item, item.childNodes.length);
    if (inside.toString().trim() !== words) continue;
    const text = selection.toString().trim();
    if (text) return { text, range: inside, item, itemId: item.dataset.itemId! };
  }
  return undefined;
}

/** A whole message's words as they are read, for the button under it (`inItem`); `source` when they are not drawn as text. */
export function wholeMessage(inItem: HTMLElement, source: string): string {
  const answer = itemOf(inItem)?.querySelector<HTMLElement>(`[${FINAL_ANSWER_ATTR}]`);
  // A formula is drawn twice (once for screen readers), so its source reads better.
  // biome-ignore lint/performance/useDomNodeTextContent: line breaks between paragraphs, rows and list items come from the layout
  const drawn = answer && !answer.querySelector(".katex") ? answer.innerText.trim() : "";
  return drawn || source;
}
