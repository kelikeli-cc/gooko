// The one-line preview of a Markdown text, for every place that shows a message as a line: a conversation's newest one
// (`ConversationInfo.preview`) and a run's reply on its card (`RunResultCard.preview`). The server sends the line; the
// apps only cut it to the room they have.

import { stripGookoComments } from "./gooko-comments.ts";

/** Strips Gooko metadata comments and inline markdown syntax (links, images, `**`, `` ` ``, `#`) for clean single-line previews. */
export const plainPreview = (text: string) =>
  stripGookoComments(text.slice(0, 4096), { unclosed: true })
    .replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/g, " ")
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
