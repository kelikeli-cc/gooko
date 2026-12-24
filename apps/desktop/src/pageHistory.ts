// The pages a person went through (⌘[ and ⌘]), and the one Settings goes back to. No React: App.tsx shows what it says.
import type { Page } from "./navigation.ts";

/** How many pages back it remembers. */
const KEPT = 40;

const samePage = (a: Page, b: Page): boolean => {
  if (a.kind === "conversation" && b.kind === "conversation") return a.id === b.id && (a.jumpSeq ?? 0) === (b.jumpSeq ?? 0);
  if (a.kind === "settings" && b.kind === "settings") return a.section === b.section;
  return a.kind === b.kind;
};

export class PageHistory {
  #pages: Page[];
  #at = 0;
  #beforeSettings: Page;

  constructor(first: Exclude<Page, { kind: "settings" }>) {
    this.#pages = [first];
    this.#beforeSettings = first;
  }

  /** A page was opened: what lay ahead of the one shown before is forgotten. */
  visit(page: Page): void {
    if (page.kind !== "settings") this.#beforeSettings = page;
    if (samePage(this.#pages[this.#at]!, page)) return;
    this.#pages = [...this.#pages.slice(0, this.#at + 1), page].slice(-KEPT);
    this.#at = this.#pages.length - 1;
  }

  /** One page back or forward; undefined at either end. */
  step(delta: -1 | 1): Page | undefined {
    const page = this.#pages[this.#at + delta];
    if (!page) return undefined;
    this.#at += delta;
    if (page.kind !== "settings") this.#beforeSettings = page;
    return page;
  }

  /** Settings was closed: the page it was opened from, which is now the one shown. */
  leaveSettings(): Page {
    this.visit(this.#beforeSettings);
    return this.#beforeSettings;
  }

  /** A conversation was deleted: Settings goes back to `home` instead of to it. */
  forget(conversationId: string, home: string): void {
    const page = this.#beforeSettings;
    if (page.kind === "conversation" && page.id === conversationId) this.#beforeSettings = { kind: "conversation", id: home };
  }
}
