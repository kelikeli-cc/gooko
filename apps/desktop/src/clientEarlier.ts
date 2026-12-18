// Older history for the desktop client: the one owner of every request for the page above what a conversation has
// loaded. The conversation asks as it mounts and again only when its history or `loadingHistory` changes (it may not
// fill the window, so no scroll asks for it), so a request is never dropped: it waits for what would answer it (the
// local cache, being followed, a connection, the snapshot on its way) and ends only when it is answered, when the
// history it was for changes underneath it, or when the host does not answer in time (which ends `loadingHistory`).

import type { ProjectedEntry } from "../../../src/protocol.ts";
import type { ConversationView } from "./clientTypes.ts";

const PAGE_LIMIT = 64;
const REPLY_MS = 15_000;

/**
 * The page before `beforeSeq` asked for. `cache`: being read from local SQLite; `host`: asked of the host; `waiting`:
 * for what would answer it (the local cache once more with another epoch, being followed, connected, the snapshot).
 */
interface Page {
  readonly beforeSeq: number;
  stage: "waiting" | "cache" | "host";
  /** The epoch the local cache was last read for (read again for another). */
  cacheEpoch?: number;
}

/** What the client lends: its views, and how to read its cache and ask its host. */
export interface EarlierPorts {
  view(id: string): ConversationView;
  update(id: string, change: (view: ConversationView) => ConversationView): void;
  /** Whether the host answers for this conversation now: followed (or archived), connected, no snapshot on its way. */
  canAskHost(id: string): boolean;
  readCache?: (id: string, epoch: number, beforeSeq: number, limit: number) => Promise<readonly ProjectedEntry[] | undefined>;
  askHost(id: string, beforeSeq: number, limit: number): Promise<boolean>;
}

export class EarlierPages {
  readonly #ports: EarlierPorts;
  readonly #pages = new Map<string, Page>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  #disposed = false;

  constructor(ports: EarlierPorts) {
    this.#ports = ports;
  }

  /** Asks for the page above what is loaded. Safe to ask again and at any time. */
  ask(id: string): void {
    const oldest = this.#ports.view(id).entries[0]?.seq;
    if (!oldest || oldest <= 1) return;
    if (this.#pages.get(id)?.beforeSeq !== oldest) {
      this.drop(id);
      this.#pages.set(id, { beforeSeq: oldest, stage: "waiting" });
    }
    this.advance(id);
  }

  /** Moves a request on as far as it can go now: called wherever what it waits for may have come. */
  advance(id: string): void {
    const page = this.#pages.get(id);
    if (!page || this.#disposed) return;
    const view = this.#ports.view(id);
    if (view.entries[0]?.seq !== page.beforeSeq) {
      this.drop(id);
      return;
    }
    if (page.stage !== "waiting") return;
    const epoch = view.epoch;
    const readCache = this.#ports.readCache;
    // Pages visited before come from local SQLite in about a millisecond, without a spinner, online or not.
    if (typeof epoch === "number" && page.cacheEpoch !== epoch && readCache) {
      page.stage = "cache";
      page.cacheEpoch = epoch;
      void readCache(id, epoch, page.beforeSeq, PAGE_LIMIT).then(
        (cached) => this.#cacheAnswered(id, page, epoch, cached ?? []),
        () => this.#cacheAnswered(id, page, epoch, []),
      );
      return;
    }
    // A snapshot on its way may replace what is loaded: the page above it is asked for once it is in.
    if (!this.#ports.canAskHost(id)) return;
    page.stage = "host";
    this.#clearTimer(id);
    // Set before asking: the answer can come back before the send resolves.
    this.#timers.set(
      id,
      setTimeout(() => this.#noAnswer(id, page), REPLY_MS),
    );
    this.#ports.update(id, (v) => (v.loadingHistory ? v : { ...v, loadingHistory: true }));
    void this.#ports.askHost(id, page.beforeSeq, PAGE_LIMIT).then(
      (sent) => !sent && this.#notSent(id, page),
      () => this.#notSent(id, page),
    );
  }

  advanceAll(): void {
    for (const id of [...this.#pages.keys()]) this.advance(id);
  }

  /** The host answered the request asked now (the client sets a late answer to an earlier one aside without this). */
  answered(id: string): void {
    if (this.#pages.get(id)?.stage !== "host") return;
    this.#pages.delete(id);
    this.#clearTimer(id);
  }

  /** The connection went: what was asked of the host over it waits to be asked again once connected and in sync. */
  disconnected(): void {
    for (const [id, page] of this.#pages) {
      if (page.stage !== "host") continue;
      page.stage = "waiting";
      this.#clearTimer(id);
      this.#ports.update(id, (v) => (v.loadingHistory ? { ...v, loadingHistory: false } : v));
    }
  }

  /** Whether the host is asked for the page above `entries` now: a snapshot keeping them shows it still loading. */
  askingHostAbove(id: string, entries: readonly { readonly seq: number }[]): boolean {
    const page = this.#pages.get(id);
    return page?.stage === "host" && page.beforeSeq === entries[0]?.seq;
  }

  /** Forgets a request; one asked of the host stops showing as loading. */
  drop(id: string): void {
    const page = this.#pages.get(id);
    if (!page) return;
    this.#pages.delete(id);
    if (page.stage !== "host") return;
    this.#clearTimer(id);
    this.#ports.update(id, (v) => (v.loadingHistory ? { ...v, loadingHistory: false } : v));
  }

  /** Forgets a request whose view is gone, without touching the view. */
  forget(id: string): void {
    this.#pages.delete(id);
    this.#clearTimer(id);
  }

  clear(): void {
    this.#pages.clear();
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }

  dispose(): void {
    this.#disposed = true;
    this.clear();
  }

  #cacheAnswered(id: string, page: Page, epoch: number, cached: readonly ProjectedEntry[]): void {
    if (this.#disposed || this.#pages.get(id) !== page || page.stage !== "cache") return;
    page.stage = "waiting";
    const view = this.#ports.view(id);
    if (view.entries[0]?.seq === page.beforeSeq && view.epoch === epoch) {
      const known = new Set(view.entries.map((e) => e.seq));
      const fresh = cached.filter((e) => !known.has(e.seq));
      if (fresh.length > 0) {
        this.#pages.delete(id);
        this.#ports.update(id, (v) => ({ ...v, entries: [...fresh, ...v.entries], loadingHistory: false }));
        return;
      }
    }
    this.advance(id);
  }

  /** No answer in time: ended, and the asker, which has seen it loading, sees it stop and asks again. */
  #noAnswer(id: string, page: Page): void {
    if (this.#pages.get(id) !== page || page.stage !== "host") return;
    this.drop(id);
  }

  /**
   * Not sent (the connection is going, before its status says so): kept, and asked again once connected and in sync.
   * Not ended: this can come before the asker saw it loading at all, and then nothing would ask again.
   */
  #notSent(id: string, page: Page): void {
    if (this.#pages.get(id) !== page || page.stage !== "host") return;
    page.stage = "waiting";
    this.#clearTimer(id);
    this.#ports.update(id, (v) => (v.loadingHistory ? { ...v, loadingHistory: false } : v));
  }

  #clearTimer(id: string): void {
    const timer = this.#timers.get(id);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.#timers.delete(id);
  }
}
