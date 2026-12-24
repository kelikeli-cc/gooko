// The one-line preview of a Markdown text, for every place that shows a message as a line: a conversation's newest one
// (`ConversationInfo.preview`) and a run's reply on its card (`RunResultCard.preview`). The server sends the line; the
// apps only cut it to the room they have.

import { stripGookoComments } from "./gooko-comments.ts";
import { cut } from "./message-format.ts";

/** The row under a table's head (`|---|:--:|`), also where a stored preview already joined the lines. */
const TABLE_RULE = /\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?/g;

/** A table's cells with " · " between them, as the search index has them (src/search.ts). A `|` in a text without one stays. */
function cellsInline(text: string): string {
  const withoutRules = text.replace(TABLE_RULE, "\n");
  if (withoutRules === text) return text;
  return withoutRules.replace(/^[ \t]*\||\|[ \t]*$/gm, "").replace(/(?:[ \t]*\|)+[ \t]*/g, " · ");
}

const strip = (text: string): string =>
  cellsInline(stripGookoComments(text, { unclosed: true }).replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/g, " "))
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/!\[([^[\]\n]*)\]\((?:[^()\s\n]|\([^()\s\n]*\))*\)/g, "$1")
    .replace(/\[([^[\]\n]*)\]\((?:[^()\s\n]|\([^()\s\n]*\))*\)/g, "$1")
    .replace(/!\[([^[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*(?:\([^()\n]*)?$/g, "$1")
    .replace(/\[([^[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*(?:\([^()\n]*)?$/g, "$1")
    .replace(/(?:^|\n)[ \t]*(?:#{1,6}\s+|>\s*|[-*+]\s+)/g, " ")
    .replace(/(^|\s)#{1,6}\s+/g, "$1")
    .replace(/(\*\*|~~)([^\n]*?)\1/g, "$2")
    .replace(/(^|[^\w`])__([^\n`]+?)__(?=[^\w`]|$)/g, "$1$2")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

/**
 * A Markdown text on one line, without its syntax or Gooko's comments. Its code is left out, unless there is nothing
 * else to show.
 */
export const plainPreview = (text: string): string => {
  // Bounded before the regex passes, so a pathological message never stalls a transaction.
  const start = text.slice(0, 4096);
  return strip(start) || strip(start.replace(/^[ \t]*(?:`{3,}|~{3,}).*$/gm, ""));
};

/** The first sentence of a text on one line, for the line the whole of it opens under. */
export const firstSentence = (text: string): string => {
  const line = plainPreview(text.split(/[。；\n]/).find((part) => part.trim()) ?? "") || plainPreview(text);
  return cut(line, 64);
};
