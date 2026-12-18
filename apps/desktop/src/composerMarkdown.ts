// The composer's text and its editor document (ComposerEditor): one paragraph per line, and Markdown lists (`- `,
// `1. `) as list nodes, the way Codex's composer shows them. Everything else is kept as typed, so a draft reads back
// the same; lists come back with `-` bullets and numbers counted from the first.

export interface DocNode {
  readonly type: string;
  readonly attrs?: Readonly<Record<string, unknown>>;
  readonly content?: readonly DocNode[];
  readonly text?: string;
}

const ITEM = /^( *)(?:([-*+])|(\d{1,9})[.)]) (.*)$/;
const FENCE = /^ {0,3}(```|~~~)/;

const paragraph = (text: string): DocNode => (text ? { type: "paragraph", content: [{ type: "text", text }] } : { type: "paragraph" });

interface OpenList {
  readonly indent: number;
  /** Column of the item's text: deeper lines belong to it. */
  readonly content: number;
  readonly ordered: boolean;
  readonly node: { type: string; attrs?: Record<string, unknown>; content: { type: string; content: DocNode[] }[] };
}

/** The editor document for `text`. */
export function textToDoc(text: string): DocNode {
  const top: DocNode[] = [];
  const open: OpenList[] = [];
  let fenced = false;
  const lastItem = (list: OpenList) => list.node.content.at(-1)!;
  for (const line of text.split("\n")) {
    if (FENCE.test(line)) fenced = !fenced;
    const item = fenced || FENCE.test(line) ? null : ITEM.exec(line);
    if (!item) {
      // A line indented to an open item's text continues it; anything else ends the lists.
      while (open.length && !(line.trim() && line.length - line.trimStart().length >= open.at(-1)!.content)) open.pop();
      const list = open.at(-1);
      if (list) lastItem(list).content.push(paragraph(line.slice(list.content)));
      else top.push(paragraph(line));
      continue;
    }
    const indent = item[1]!.length;
    const ordered = item[3] !== undefined;
    // Deeper than the open item's text: a list inside it. At its depth: the next item, or (another kind) a new list
    // beside it. Shallower: that list is done.
    let list: OpenList | undefined;
    while (open.length) {
      const last = open.at(-1)!;
      if (indent >= last.content) break;
      if (indent >= last.indent) {
        if (last.ordered === ordered) list = last;
        else open.pop();
        break;
      }
      open.pop();
    }
    if (!list) {
      const node: OpenList["node"] = ordered ? { type: "orderedList", attrs: { start: Number(item[3]) }, content: [] } : { type: "bulletList", content: [] };
      const parent = open.at(-1);
      if (parent) lastItem(parent).content.push(node);
      else top.push(node);
      list = { indent, content: indent + (ordered ? item[3]!.length + 2 : 2), ordered, node };
      open.push(list);
    }
    list.node.content.push({ type: "listItem", content: [paragraph(item[4]!)] });
  }
  return { type: "doc", content: top.length ? top : [paragraph("")] };
}

const textOf = (node: DocNode): string => (node.content ?? []).map((child) => child.text ?? textOf(child)).join("");

/** The text the composer sends for an editor document. */
export function docToText(doc: DocNode): string {
  const lines: string[] = [];
  const block = (node: DocNode, indent: string) => {
    if (node.type === "bulletList" || node.type === "orderedList") {
      const start = typeof node.attrs?.start === "number" ? node.attrs.start : 1;
      (node.content ?? []).forEach((item, i) => {
        const marker = node.type === "orderedList" ? `${start + i}. ` : "- ";
        const inner = indent + " ".repeat(marker.length);
        (item.content ?? []).forEach((child, j) => {
          if (j === 0 && child.type === "paragraph") lines.push(`${indent}${marker}${textOf(child)}`);
          else if (child.type === "paragraph") lines.push(`${inner}${textOf(child)}`);
          else block(child, inner);
        });
      });
      return;
    }
    lines.push(`${indent}${textOf(node)}`);
  };
  for (const node of doc.content ?? []) block(node, "");
  return lines.join("\n");
}

/** The text to send: without empty list items left at the end (a Shift+Enter too many before sending). */
export const textToSend = (text: string): string => text.replace(/(?:(?:^|\n)[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]*)+$/, "").trim();
