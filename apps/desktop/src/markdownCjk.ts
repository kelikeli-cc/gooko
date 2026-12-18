// Chinese next to Markdown marks, read as written (iOS: ChatMarkdownCJK.swift).
//
// A single `~` is text. Models write one for ranges and home paths (`25~30`, `~500ms`, `~/Code`), and GFM's
// strikethrough took two of them as one strike (vercel/streamdown#545); `~~` still strikes. Both strikethroughs parse
// `~`: remark-gfm's (Streamdown's defaults) and the CJK plugin's, so both get `singleTilde: false`.
import { cjk } from "@streamdown/cjk";
import { defaultRemarkPlugins, type PluginConfig } from "streamdown";
import { fenceReader } from "../../../src/shared/markdown-fences.ts";

type Pluggable = (typeof defaultRemarkPlugins)[string];

const NO_SINGLE_TILDE = { singleTilde: false };

/** Streamdown's default remark plugins, remark-gfm without single-tilde strikethrough. */
export const remarkDefaults: Pluggable[] = Object.entries(defaultRemarkPlugins).map(([name, plugin]) =>
  name === "gfm" && Array.isArray(plugin) ? [plugin[0], { ...(plugin[1] as object), ...NO_SINGLE_TILDE }] : plugin,
);

/** Streamdown's CJK plugin, its strikethrough without single tildes. */
export const cjkPlugin: NonNullable<PluginConfig["cjk"]> = {
  ...cjk,
  remarkPluginsAfter: cjk.remarkPluginsAfter.map((plugin) =>
    typeof plugin === "function" && plugin.name === "remarkGfmStrikethroughCjkFriendly" ? [plugin, NO_SINGLE_TILDE] : plugin,
  ),
};

// CommonMark takes `**` as bold only beside a space or between letters, so `读**《算法之美》**里` (a mark between a
// Chinese letter and a book title mark) is not bold to it. The CJK plugin loosens that for parsing, but Streamdown's
// streaming completion (remend) still follows the strict rule: it took such a closing `**` for an open one and added
// `**` at the end, shown as text. A stand-in space (U+2006, whitespace to both, never written by models) beside such a
// mark makes it plain to each; `remarkStripCjkSpacing` takes it out of the text again. Same rule as iOS
// (ChatMarkdownCJK.swift): `*`, `**`, `***` and `~~`, only where the punctuation or the letter beside it is CJK.

const SPACING = "\u2006";
const CJK =
  /[\u1100-\u11ff\u2e80-\u2fff\u3000-\u303f\u3040-\u30ff\u3100-\u31ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\u2018-\u201f\u2026\u2014\u00b7]|[\u{20000}-\u{3ffff}]/u;
const PUNCT = /[\p{P}\p{S}]/u;
const isSpace = (c: string | undefined) => c === undefined || /\s/u.test(c);
const isPunct = (c: string | undefined) => c !== undefined && PUNCT.test(c);
const isLetter = (c: string | undefined) => !isSpace(c) && !isPunct(c);
const isCjk = (c: string | undefined) => c !== undefined && CJK.test(c);

function runLength(chars: readonly string[], at: number, mark: string): number {
  let end = at;
  while (end < chars.length && chars[end] === mark) end += 1;
  return end - at;
}

/** One line: emphasis runs outside code spans, opening and closing in turn per kind of run. */
function spaceLine(line: string): string {
  const chars = Array.from(line);
  const open = new Map<string, boolean>();
  let out = "";
  let i = 0;
  while (i < chars.length) {
    const c = chars[i]!;
    if (c === "\\" && i + 1 < chars.length) {
      out += c + chars[i + 1];
      i += 2;
      continue;
    }
    if (c === "`") {
      // A code span runs to the next run of as many backticks; without one the backticks are text.
      const ticks = runLength(chars, i, "`");
      let end = i + ticks;
      for (let j = end; j < chars.length; ) {
        if (chars[j] !== "`") {
          j += 1;
          continue;
        }
        const other = runLength(chars, j, "`");
        if (other === ticks) {
          end = j + other;
          break;
        }
        j += other;
      }
      out += chars.slice(i, end).join("");
      i = end;
      continue;
    }
    if (c !== "*" && c !== "~") {
      out += c;
      i += 1;
      continue;
    }
    const count = runLength(chars, i, c);
    const run = c.repeat(count);
    if ((c === "*" && count > 3) || (c === "~" && count !== 2)) {
      out += run;
      i += count;
      continue;
    }
    const before = chars[i - 1];
    const after = chars[i + count];
    const cjkSide = isCjk(before) || isCjk(after);
    if (!open.get(run)) {
      // Not before a space. Without a closing run yet (still streaming) it is spaced too, so the completion closes it.
      if (!isSpace(after)) {
        out += isPunct(after) && isLetter(before) && cjkSide ? SPACING + run : run;
        open.set(run, true);
      } else {
        out += run;
      }
    } else {
      out += isPunct(before) && isLetter(after) && cjkSide ? run + SPACING : run;
      open.set(run, false);
    }
    i += count;
  }
  return out;
}

/** Text for the renderer: a stand-in space beside each emphasis mark CommonMark would not take in Chinese; code as written. */
export function cjkEmphasisSpacing(markdown: string): string {
  if (!/[*~]/.test(markdown) || !CJK.test(markdown)) return markdown;
  const inFence = fenceReader();
  return markdown
    .split("\n")
    .map((line) => (!inFence(line) && /[*~]/.test(line) ? spaceLine(line) : line))
    .join("\n");
}

interface TextNode {
  type: string;
  value?: string;
  children?: TextNode[];
}

/** Remark plugin: the stand-in spaces of `cjkEmphasisSpacing` out of the text again. */
export function remarkStripCjkSpacing() {
  const strip = (node: TextNode): void => {
    if (node.type === "text" && node.value?.includes(SPACING)) node.value = node.value.replaceAll(SPACING, "");
    for (const child of node.children ?? []) strip(child);
  };
  return strip;
}
