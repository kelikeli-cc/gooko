// The one Shiki highlighter of the window (Streamdown's code plugin): Markdown code blocks use it, and so does the
// file preview through `useHighlightedLines`, so both color a language the same way and share its loaded grammars.
import { createCodePlugin, type HighlightOptions, type HighlightResult } from "@streamdown/code";
import type { CSSProperties } from "react";
import { useEffect, useState } from "react";

export const codePlugin = createCodePlugin({ themes: ["github-light", "github-dark"] });

/** One colored run of a line. */
export type CodeSpan = { content: string; style?: CSSProperties };

/** Past this size a file is shown in plain text: Shiki runs on the window's thread. */
const MAX_HIGHLIGHT_CHARS = 128 * 1024;

/** A minified file is one line of tens of thousands of colored runs, which takes seconds to lay out. */
const MAX_HIGHLIGHT_LINE = 5000;

/** Whether a file is colored, or shown in plain text. */
export function isHighlightable(code: string): boolean {
  return code.length <= MAX_HIGHLIGHT_CHARS && code.split("\n").every((line) => line.length <= MAX_HIGHLIGHT_LINE);
}

function spanStyle(htmlStyle: unknown): CSSProperties | undefined {
  if (!htmlStyle || typeof htmlStyle !== "object") return undefined;
  const style = htmlStyle as Record<string, string>;
  const light = style.color;
  const dark = style["--shiki-dark"];
  // light-dark() follows the color-scheme tokens.css sets for each theme.
  const color = light && dark ? `light-dark(${light}, ${dark})` : (light ?? dark);
  return {
    ...(color ? { color } : {}),
    ...(style["font-style"] ? { fontStyle: style["font-style"] } : {}),
    ...(style["font-weight"] ? { fontWeight: style["font-weight"] } : {}),
  };
}

const toLines = (result: HighlightResult): CodeSpan[][] =>
  result.tokens.map((line) => line.map((token) => ({ content: token.content, style: spanStyle(token.htmlStyle) })));

/** `code` colored by Shiki, once its grammar has loaded; undefined meanwhile, for a language it lacks, or a big file. */
export function useHighlightedLines(code: string, language: string | undefined): CodeSpan[][] | undefined {
  const key = `${language ?? ""}\0${code}`;
  const [result, setResult] = useState<{ key: string; lines: CodeSpan[][] }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: key is code and language together
  useEffect(() => {
    const lang = language?.toLowerCase() as HighlightOptions["language"] | undefined;
    if (!lang || !isHighlightable(code) || !codePlugin.supportsLanguage(lang)) return;
    let live = true;
    const show = (highlighted: HighlightResult) => {
      if (live) setResult({ key, lines: toLines(highlighted) });
    };
    const text = code.replace(/\r\n?/g, "\n");
    const ready = codePlugin.highlight({ code: text, language: lang, themes: codePlugin.getThemes() }, show);
    if (ready) show(ready);
    return () => {
      live = false;
    };
  }, [key]);
  return result?.key === key ? result.lines : undefined;
}
