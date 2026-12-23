// The words looked for in the history panel, highlighted in the messages on screen. The CSS Custom Highlight API paints text ranges
// without changing what React renders, so rows an older page adds later and a reply still streaming get them
// too: the ranges are found again whenever the messages change.
import { type RefObject, useEffect } from "react";
import type { SearchMessageHit } from "../../client.ts";

const NAME = "gooko-search";
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;

/** Full-width letters and digits as ASCII, one UTF-16 unit for one (as the server's search folds them). */
const foldWidth = (text: string) => text.replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

/**
 * What to highlight: the query's words, the ones with CJK in pieces as the server checks them (`修复OAuth登录` ->
 * 修复, OAuth, 登录), and what the server marked in the snippets it found.
 */
export function searchTerms(query: string, hits: readonly Pick<SearchMessageHit, "snippet" | "highlights">[]): string[] {
  const terms: string[] = [];
  const piece = (text: string) => text.replace(/^[^\p{L}\p{N}#]+|[^\p{L}\p{N}]+$/gu, "");
  for (const word of foldWidth(query).trim().split(/\s+/).filter(Boolean)) {
    if (!word.match(CJK_RUN)) {
      terms.push(word);
      continue;
    }
    let cursor = 0;
    for (const m of word.matchAll(CJK_RUN)) {
      terms.push(piece(word.slice(cursor, m.index)), m[0]);
      cursor = m.index + m[0].length;
    }
    terms.push(piece(word.slice(cursor)));
  }
  for (const hit of hits) for (const [start, end] of hit.highlights) terms.push(hit.snippet.slice(start, end));
  const words = terms.map((term) => foldWidth(term).trim().toLowerCase()).filter(Boolean);
  return [...new Set(words)].sort((a, b) => b.length - a.length);
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Highlights `terms` in the messages (`[data-item-id]`) of the chat column in `page`, until they change or the caller goes. */
export function useSearchHighlights(page: RefObject<HTMLElement | null>, terms: readonly string[]): void {
  useEffect(() => {
    const root = page.current?.querySelector("[data-chat-column]");
    if (!root || typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight !== "function") return;
    if (terms.length === 0) {
      CSS.highlights.delete(NAME);
      return;
    }
    const pattern = new RegExp(terms.map(escapeRegExp).join("|"), "gi");
    const itemCache = new WeakMap<Element, Range[]>();
    const dirtyItems = new Set<Element>();
    let fullRescan = true;
    const scanItem = (item: Element): Range[] => {
      const ranges: Range[] = [];
      const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const raw = node.nodeValue;
        if (!raw) continue;
        const text = foldWidth(raw);
        pattern.lastIndex = 0;
        for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
          const range = new Range();
          range.setStart(node, m.index);
          range.setEnd(node, m.index + m[0].length);
          ranges.push(range);
        }
      }
      itemCache.set(item, ranges);
      return ranges;
    };
    let timer = 0;
    const paint = () => {
      timer = 0;
      const items = root.querySelectorAll("[data-item-id]");
      const allRanges: Range[] = [];
      for (const item of items) {
        const cached = !fullRescan && !dirtyItems.has(item) ? itemCache.get(item) : undefined;
        const ranges = cached ?? scanItem(item);
        for (const r of ranges) allRanges.push(r);
      }
      fullRescan = false;
      dirtyItems.clear();
      CSS.highlights.set(NAME, new Highlight(...allRanges));
    };
    // Streaming changes the text many times a second: paint at most every 150 ms, rescanning only mutated items.
    const schedule = (records: MutationRecord[]) => {
      let touched = false;
      for (const rec of records) {
        const el = rec.target instanceof Element ? rec.target : rec.target.parentElement;
        const item = el?.closest("[data-item-id]");
        if (item) {
          dirtyItems.add(item);
          touched = true;
        } else if (rec.type === "childList") {
          for (const added of rec.addedNodes) {
            if (added instanceof Element) {
              const found = added.matches("[data-item-id]") ? added : added.querySelector("[data-item-id]");
              if (found) {
                dirtyItems.add(found);
                touched = true;
              }
            }
          }
          if (rec.removedNodes.length > 0) touched = true;
        }
      }
      if (touched && !timer) timer = window.setTimeout(paint, 150);
    };
    paint();
    const observer = new MutationObserver(schedule);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      CSS.highlights.delete(NAME);
    };
  }, [page, terms]);
}
