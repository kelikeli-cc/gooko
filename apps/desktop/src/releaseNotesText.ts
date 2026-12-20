// A release's notes, read for display: the Markdown subset scripts/release-notes.mjs allows a release (paragraphs,
// `### ` group headings, flat `- ` lists, `**bold**` and `` `code` ``). Anything else is shown as the text it is, so a
// note from an older or a local build still reads. No HTML: components/ReleaseNotes.tsx renders these blocks as React
// elements.

export type ReleaseInline = { kind: "text" | "strong" | "code"; text: string };
export type ReleaseBlock =
  { kind: "heading"; inline: ReleaseInline[] } | { kind: "paragraph"; inline: ReleaseInline[] } | { kind: "list"; items: ReleaseInline[][] };

/** `**bold**` and `` `code` `` in a line; code first, so `**` inside code is code. Unclosed marks stay text. */
export function parseReleaseInline(text: string): ReleaseInline[] {
  const out: ReleaseInline[] = [];
  const push = (kind: ReleaseInline["kind"], value: string) => {
    if (!value) return;
    const last = out.at(-1);
    if (kind === "text" && last?.kind === "text") last.text += value;
    else out.push({ kind, text: value });
  };
  // An empty pair (`****`, ``` `` ```) is text, and what follows it is read on.
  const bold = (segment: string) => {
    let rest = segment;
    for (;;) {
      const open = rest.indexOf("**");
      const close = open === -1 ? -1 : rest.indexOf("**", open + 2);
      if (close === -1) return push("text", rest);
      push("text", rest.slice(0, open));
      if (close === open + 2) push("text", "****");
      else push("strong", rest.slice(open + 2, close));
      rest = rest.slice(close + 2);
    }
  };
  let rest = text;
  for (;;) {
    const open = rest.indexOf("`");
    const close = open === -1 ? -1 : rest.indexOf("`", open + 1);
    if (close === -1) {
      bold(rest);
      return out;
    }
    bold(rest.slice(0, open));
    if (close === open + 1) push("text", "``");
    else push("code", rest.slice(open + 1, close));
    rest = rest.slice(close + 1);
  }
}

/** The notes as blocks: a blank line ends a paragraph or a list; an item's next lines are part of it until one. */
export function parseReleaseNotes(notes: string): ReleaseBlock[] {
  const blocks: ReleaseBlock[] = [];
  let paragraph: string[] = [];
  let items: string[] | undefined;
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: "paragraph", inline: parseReleaseInline(paragraph.join(" ")) });
    if (items) blocks.push({ kind: "list", items: items.map(parseReleaseInline) });
    paragraph = [];
    items = undefined;
  };
  for (const raw of notes.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    // A closing run of # needs a space before it (CommonMark): `### C#` is the heading "C#".
    const heading = /^###\s+(.+?)(?:\s+#+)?$/.exec(line);
    const item = /^[-*]\s+(.*)$/.exec(line);
    if (!line) flush();
    else if (heading) {
      flush();
      blocks.push({ kind: "heading", inline: parseReleaseInline(heading[1]!) });
    } else if (item) {
      if (paragraph.length) flush();
      items ??= [];
      items.push(item[1]!);
    } else if (items) items[items.length - 1] += ` ${line}`;
    else {
      if (items) flush();
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
}

const plainInline = (inline: ReleaseInline[]) =>
  inline
    .map((part) => part.text)
    .join("")
    .trim();

/**
 * One line to say what a release brings, as plain text (the sidebar's update card): the opening paragraph when the
 * notes have one, else the first item of the first list.
 */
export function plainReleaseSummary(notes: string): string {
  const blocks = parseReleaseNotes(notes);
  const first = blocks.find((block) => block.kind !== "heading");
  if (!first) return "";
  if (first.kind === "paragraph") return plainInline(first.inline);
  return first.kind === "list" && first.items[0] ? plainInline(first.items[0]) : "";
}

/** How many lines the notes take shown whole: a heading, a paragraph and each item count one. */
export function releaseNotesLength(blocks: ReleaseBlock[]): number {
  return blocks.reduce((sum, block) => sum + (block.kind === "list" ? block.items.length : 1), 0);
}

/** The first `lines` of the notes (as `releaseNotesLength` counts them), for a folded view. */
export function foldReleaseNotes(blocks: ReleaseBlock[], lines: number): ReleaseBlock[] {
  const out: ReleaseBlock[] = [];
  let left = lines;
  for (const block of blocks) {
    if (left <= 0) break;
    if (block.kind === "list") {
      out.push({ kind: "list", items: block.items.slice(0, left) });
      left -= block.items.length;
    } else {
      out.push(block);
      left -= 1;
    }
  }
  // A heading with nothing of its group after it reads as a cut: leave it for the whole view.
  while (out.at(-1)?.kind === "heading") out.pop();
  return out;
}
