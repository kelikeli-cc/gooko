// Math is on with single `$` (`$x^2$`), so a reply about money (`基数 $94、比例 20% → $18.80`) rendered the text
// between two prices as math: a serif, larger KaTeX run, with `%` eating the rest as a TeX comment. Read `$` the way
// Pandoc does instead: an opening `$` has a non-space right after it, a closing one has a non-space right before it and
// no digit right after it. A `$` with no such partner on its line is escaped, so it stays a dollar sign. `$$`, `\$`,
// code spans and fenced code are left as written. Pure, no dependencies.

import { fenceReader } from "../../../src/shared/markdown-fences.ts";

const CODE_SPAN = /(`+)[\s\S]*?\1/g;

/** One line outside code: each single `$` without a Pandoc-style partner becomes `\$`. */
function escapeLine(text: string): string {
  if (!text.includes("$")) return text;
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\") {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch !== "$") {
      out += ch;
      i += 1;
      continue;
    }
    if (text[i + 1] === "$") {
      // `$$` (or longer): display math or a run the parser reads on its own.
      let end = i;
      while (text[end] === "$") end += 1;
      out += text.slice(i, end);
      i = end;
      continue;
    }
    const close = closingDollar(text, i);
    if (close === -1) {
      out += "\\$";
      i += 1;
      continue;
    }
    out += text.slice(i, close + 1);
    i = close + 1;
  }
  return out;
}

/** The index of the `$` closing the one at `open`, or -1 when it opens nothing. */
function closingDollar(text: string, open: number): number {
  const next = text[open + 1];
  if (next === undefined || /\s/.test(next)) return -1;
  for (let j = open + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === "\\") {
      j += 1;
      continue;
    }
    if (ch !== "$") continue;
    if (text[j + 1] === "$") return -1;
    if (!/\s/.test(text[j - 1]!) && !/\d/.test(text[j + 1] ?? "")) return j;
  }
  return -1;
}

/** Text for the renderer: a `$` that opens or closes no math (a price) is escaped; math and code are left as written. */
export function escapeCurrencyDollars(markdown: string): string {
  if (!markdown.includes("$")) return markdown;
  const out: string[] = [];
  const inFence = fenceReader();
  for (const line of markdown.split("\n")) {
    if (inFence(line) || !line.includes("$")) {
      out.push(line);
      continue;
    }
    let last = 0;
    let rewritten = "";
    for (const span of line.matchAll(CODE_SPAN)) {
      rewritten += escapeLine(line.slice(last, span.index)) + span[0];
      last = span.index + span[0].length;
    }
    out.push(rewritten + escapeLine(line.slice(last)));
  }
  return out.join("\n");
}
