// `@Name` in message text, where Name is a known assistant's name: shown as a small avatar + name chip. An id is never
// written with @: it says nothing about who is meant.
// Pure (no React, no DOM): the matching rules live here and are mirrored by the iOS `MentionMatcher`.
import { fenceReader } from "../../../src/shared/markdown-fences.ts";
import type { AvatarSpec } from "./client.ts";

export interface MentionTarget {
  readonly id: string;
  readonly name: string;
  readonly conversationId: string;
  readonly avatar?: AvatarSpec;
}

export interface MentionMatch {
  /** Index of the `@`. */
  readonly start: number;
  readonly end: number;
  readonly target: MentionTarget;
}

/** A person's own Gooko is not in the assistant list; it answers to `@` and its name (Gooko until they give it another). */
export const GOOKO_MENTION: MentionTarget = { id: "main", name: "Gooko", conversationId: "" };

/** Custom element the remark plugin emits; Markdown.tsx renders it as the chip. */
export const MENTION_TAG = "gooko-mention";

/** `@Gooko` opens this person's own Gooko (`homeId`, `main_<user>`). */
export function mentionTargets(assistants: readonly MentionTarget[], homeId: string, homeName = GOOKO_MENTION.name): readonly MentionTarget[] {
  return [
    { ...GOOKO_MENTION, name: homeName, conversationId: homeId },
    ...assistants.map(({ id, name, conversationId, avatar }) => ({ id, name, conversationId, ...(avatar ? { avatar } : {}) })),
  ];
}

// Scripts written without spaces: a name may touch them on either side ("交给@Gooko", "@饼干在做周报").
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const WORD = /[\p{L}\p{N}_]/u;

function isWord(char: string | undefined): boolean {
  return char !== undefined && WORD.test(char) && !UNSPACED.test(char);
}

function charBefore(text: string, index: number): string | undefined {
  if (index <= 0) return undefined;
  const low = text.charCodeAt(index - 1);
  return low >= 0xdc00 && low <= 0xdfff && index >= 2 ? text.slice(index - 2, index) : text[index - 1];
}

function charAt(text: string, index: number): string | undefined {
  const point = text.codePointAt(index);
  return point === undefined ? undefined : String.fromCodePoint(point);
}

function keysOf(targets: readonly MentionTarget[]): readonly { key: string; target: MentionTarget }[] {
  const seen = new Set<string>();
  const keys: { key: string; target: MentionTarget }[] = [];
  for (const target of targets) {
    const key = target.name.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push({ key, target });
  }
  // Longest first, so "@Starlight" is never read as "@Star".
  return keys.sort((a, b) => b.key.length - a.key.length);
}

/**
 * Mentions in one run of plain text (no Markdown awareness: the caller leaves out code and links).
 * `streaming`: a mention ending exactly at the end of the text waits, since the name may still be growing.
 */
export function findMentions(text: string, targets: readonly MentionTarget[], options: { streaming?: boolean } = {}): MentionMatch[] {
  if (!text.includes("@") || targets.length === 0) return [];
  const keys = keysOf(targets);
  const lower = text.toLowerCase();
  // A case fold that changes the length would shift every index; such text is rare enough to leave plain.
  if (lower.length !== text.length) return [];
  const out: MentionMatch[] = [];
  let at = text.indexOf("@");
  while (at !== -1) {
    let next = at + 1;
    const before = charBefore(text, at);
    // Not inside a word, an address or a path ("a@b", "x/@y", "@@name").
    if (!(isWord(before) || (before !== undefined && "@./+-\\".includes(before)))) {
      for (const { key, target } of keys) {
        if (!lower.startsWith(key, at + 1)) continue;
        const end = at + 1 + key.length;
        const after = charAt(text, end);
        if (isWord(charAt(key, key.length - 1)) || isWord(charBefore(key, key.length))) {
          // The whole word: "@Gookoo" is someone else, and so are "@gooko.com" and "@gooko-2".
          if (isWord(after)) continue;
          if (after !== undefined && ".-".includes(after) && isWord(charAt(text, end + 1))) continue;
        }
        if (options.streaming && end === text.length) continue;
        out.push({ start: at, end, target });
        next = end;
        break;
      }
    }
    at = text.indexOf("@", next);
  }
  return out;
}

// A code span, a Markdown link or image, an autolink, or a bare URL: whatever they hold stays as written.
const OPAQUE = /(`+)[\s\S]*?\1|!?\[[^\]\n]*\]\([^)\n]*\)|<[^<>\s]+>|https?:\/\/[^\s<>]+/g;

/** Ranges of `source` that are code or links. */
function opaqueRanges(source: string): [number, number][] {
  const ranges: [number, number][] = [];
  const inFence = fenceReader();
  let offset = 0;
  // Where the fenced lines being read began; consecutive blocks make one range.
  let fenceStart: number | undefined;
  let prose = 0;
  const flush = (end: number) => {
    const chunk = source.slice(prose, end);
    for (const match of chunk.matchAll(OPAQUE)) ranges.push([prose + match.index, prose + match.index + match[0].length]);
  };
  for (const line of source.split("\n")) {
    if (inFence(line)) {
      if (fenceStart === undefined) {
        flush(offset);
        fenceStart = offset;
      }
    } else if (fenceStart !== undefined) {
      ranges.push([fenceStart, offset - 1]);
      fenceStart = undefined;
      prose = offset - 1;
    }
    offset += line.length + 1;
  }
  if (fenceStart !== undefined) ranges.push([fenceStart, source.length]);
  else flush(source.length);
  return ranges;
}

/** Mentions in text shown as written (a user message): code spans, fenced code and links are skipped. */
export function findMentionsInSource(source: string, targets: readonly MentionTarget[], options: { streaming?: boolean } = {}): MentionMatch[] {
  const matches = findMentions(source, targets, options);
  if (matches.length === 0) return matches;
  const ranges = opaqueRanges(source);
  return matches.filter((m) => !ranges.some(([start, end]) => m.start < end && m.end > start));
}

/** `text` cut at its mentions: strings and matches in order. */
export function splitMentions(text: string, matches: readonly MentionMatch[]): (string | MentionMatch)[] {
  const parts: (string | MentionMatch)[] = [];
  let last = 0;
  for (const match of matches) {
    if (match.start > last) parts.push(text.slice(last, match.start));
    parts.push(match);
    last = match.end;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/**
 * While a reply streams, a mention at the very end may still be growing ("@Star" → "@Starlight"). A word joiner after
 * its `@` keeps it plain text of the same width until the next character arrives, so nothing jumps.
 */
export function holdStreamingMention(markdown: string, targets: readonly MentionTarget[]): string {
  if (targets.length === 0 || markdown.length === 0) return markdown;
  let maxKeyLen = 0;
  for (const t of targets) if (t.name.length > maxKeyLen) maxKeyLen = t.name.length;
  const lastAt = markdown.lastIndexOf("@");
  if (lastAt === -1 || markdown.length - lastAt > maxKeyLen + 2) return markdown;
  const last = findMentions(markdown, targets).at(-1);
  if (!last || last.end !== markdown.length) return markdown;
  return `${markdown.slice(0, last.start + 1)}\u2060${markdown.slice(last.start + 1)}`;
}

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: { hName: string; hProperties: Record<string, string> };
}

const SKIPPED = new Set(["code", "inlineCode", "link", "linkReference", "definition", "image", "imageReference", "html", "math", "inlineMath", "yaml"]);

function mark(node: MdNode, targets: readonly MentionTarget[]): void {
  if (!node.children) return;
  const next: MdNode[] = [];
  for (const child of node.children) {
    if (SKIPPED.has(child.type)) {
      next.push(child);
      continue;
    }
    if (child.type !== "text" || typeof child.value !== "string") {
      mark(child, targets);
      next.push(child);
      continue;
    }
    const matches = findMentions(child.value, targets);
    if (matches.length === 0) {
      next.push(child);
      continue;
    }
    for (const part of splitMentions(child.value, matches)) {
      if (typeof part === "string") next.push({ type: "text", value: part });
      else
        next.push({
          type: "gookoMention",
          data: { hName: MENTION_TAG, hProperties: { target: part.target.id } },
          // The text as written: what a copy of the message gives back.
          children: [{ type: "text", value: child.value.slice(part.start, part.end) }],
        });
    }
  }
  node.children = next;
}

/** Remark plugin: known `@Name` in text (never in code or links) becomes a `gooko-mention` element. */
export function remarkMentions(targets: readonly MentionTarget[]) {
  return (tree: MdNode) => mark(tree, targets);
}
