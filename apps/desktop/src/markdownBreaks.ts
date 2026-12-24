// Models write `<br>` for a line break in Markdown, most often inside a table cell (where a real newline would end
// the row) and now and then as a stray line of its own. CommonMark keeps it as raw HTML, which this app never renders
// (safety), so it showed as the literal text "<br>". Turn it into what it means instead: a line break inline, nothing
// when it stands alone. Pure, no dependencies (the mdast tree is walked by hand).

import { fenceReader } from "../../../src/shared/markdown-fences.ts";

const BREAK_TAG = /^<br\s*\/?>$/i;

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

function rewrite(node: MdNode): void {
  if (!node.children) return;
  const next: MdNode[] = [];
  for (const child of node.children) {
    if (child.type === "html" && typeof child.value === "string" && BREAK_TAG.test(child.value.trim())) {
      // Inline (paragraph, table cell, heading): a line break. A block of its own: nothing to show.
      if (node.type !== "root" && node.type !== "blockquote" && node.type !== "listItem") next.push({ type: "break" });
      continue;
    }
    rewrite(child);
    next.push(child);
  }
  node.children = next;
}

/** Remark plugin: `<br>` → line break (inline) or removed (standalone). */
export function remarkBreakTags() {
  return (tree: MdNode) => rewrite(tree);
}

/**
 * Remark plugin: a single newline in a paragraph → line break. CommonMark makes it a space, for text wrapped by hand;
 * what is written in a chat has a line end only where one is meant (`• ` lines in a drafted message, an address), and
 * those ran together. Not for files, which are wrapped by hand. A newline beside a `<br>` adds nothing to it. Runs
 * after `remarkBreakTags`.
 */
export function remarkLineBreaks() {
  const walk = (node: MdNode) => {
    if (!node.children) return;
    const { children } = node;
    node.children = children.flatMap((child, i): MdNode[] => {
      if (child.type !== "text" || !child.value?.includes("\n")) {
        walk(child);
        return [child];
      }
      let value = child.value;
      if (children[i - 1]?.type === "break") value = value.replace(/^\n/, "");
      if (children[i + 1]?.type === "break") value = value.replace(/\n$/, "");
      return value.split("\n").flatMap((line, at): MdNode[] => [...(at > 0 ? [{ type: "break" }] : []), ...(line ? [{ type: "text", value: line }] : [])]);
    });
  };
  return walk;
}

const BREAK_LINE = /^\s*<br\s*\/?>\s*$/i;
// A code span (any run of backticks, closed by the same run) or a `<br>` tag, matched left to right.
const SPAN_OR_BREAK = /(`+)[\s\S]*?\1|<br\s*\/?>/gi;

/** Text for the clipboard: `<br>` as a newline, lines of only `<br>` removed, code spans and fences as written. */
export function copyableMarkdown(markdown: string): string {
  if (!/<br/i.test(markdown)) return markdown;
  const out: string[] = [];
  const inFence = fenceReader();
  for (const line of markdown.split("\n")) {
    if (inFence(line)) {
      out.push(line);
      continue;
    }
    if (BREAK_LINE.test(line)) continue;
    out.push(line.replace(SPAN_OR_BREAK, (match) => (match.startsWith("`") ? match : "\n")));
  }
  return out.join("\n").replace(/^\n+|\n+$/g, "");
}

// A bare URL wrapped in emphasis right before Chinese text (`**http://host:4401/**，刷新`): GFM's autolink runs on past
// the closing `**` (the URL only ends at a space), the CJK plugin then cuts it at the `，`, and the link keeps the `**`
// while the bold never closes. An angle-bracket autolink ends at its `>`, so the emphasis around it closes as written.
// Only a URL with the same mark on both sides (`**URL**`, `_URL_`): a lone `_` or `*` after a URL is left to the URL.
const BARE_URL_BEFORE_MARK = /(^|[^\w*_~])(\*{1,3}|_{1,3}|~{1,2})(https?:\/\/[^\s<>`*_~（）]+)\2(?=[\s\p{P}\p{Script=Han}]|$)/gu;
const CODE_SPAN = /(`+)[\s\S]*?\1/g;

/** Text for the renderer: a bare URL directly followed by an emphasis mark becomes `<URL>`; code is left as written. */
export function closeAutolinkEmphasis(markdown: string): string {
  if (!/https?:\/\/[^\s]*[*_~]/.test(markdown)) return markdown;
  const out: string[] = [];
  const inFence = fenceReader();
  for (const line of markdown.split("\n")) {
    if (inFence(line)) {
      out.push(line);
      continue;
    }
    // Outside code spans only: split around them, rewrite the rest.
    let last = 0;
    let rewritten = "";
    for (const span of line.matchAll(CODE_SPAN)) {
      rewritten += line.slice(last, span.index).replace(BARE_URL_BEFORE_MARK, "$1$2<$3>$2") + span[0];
      last = span.index + span[0].length;
    }
    out.push(rewritten + line.slice(last).replace(BARE_URL_BEFORE_MARK, "$1$2<$3>$2"));
  }
  return out.join("\n");
}

// Models often put a numbered list right under a line of text with no blank line between, and keep counting from an
// earlier list (`**第二档**` then `5. …`). CommonMark lets only a list starting at 1 interrupt a paragraph, so `5. …`
// joined the line above as plain text. A blank line before it makes it the list the model meant. Only under a
// top-level line of text: list items, indented lines, tables, quotes, headings and code are left as written.
const NUMBERED_ITEM = /^ {0,3}(\d{1,9})[.)][ \t]+\S/;
const NOT_TEXT = /^(\s|[-*+][ \t]|\d{1,9}[.)](\s|$)|[|>#])/;

/** Text for the renderer: a blank line before a numbered list that starts past 1 right under a line of text. */
export function separateNumberedLists(markdown: string): string {
  if (!/\n {0,3}\d{1,9}[.)][ \t]/.test(markdown)) return markdown;
  const lines = markdown.split("\n");
  const out: string[] = [];
  const inFence = fenceReader();
  for (const [i, line] of lines.entries()) {
    if (!inFence(line)) {
      const prev = lines[i - 1];
      const start = NUMBERED_ITEM.exec(line)?.[1];
      if (start && Number(start) !== 1 && prev?.trim() && !NOT_TEXT.test(prev)) out.push("");
    }
    out.push(line);
  }
  return out.join("\n");
}
