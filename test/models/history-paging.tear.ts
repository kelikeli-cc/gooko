// Tear model: older history in a conversation whose turns are longer than a page, across a real Store and
// ConversationHost and a real desktop GookoClient. The conversation is played as Conversation.tsx asks: once as it mounts
// (before the app shell follows it), then again only when its history, `loadingHistory` or whether there is more
// changes, or when the reader scrolls to the top. A reader at the top of a conversation that does not fill the window
// cannot scroll, so a request the client dropped while waiting (for a snapshot, a connection, being followed) left it
// stuck under a turn cut in half. Property: once connected and in sync, a reader at the top has the whole history.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, type Choice, choice, host, test } from "@anomaly/tear/mbt";
import type { ConnectionStatus, ConversationView } from "../../apps/desktop/src/client.ts";
import { ConversationHost } from "../../src/conversations.ts";
import { gookoHome, prepareHome } from "../../src/home.ts";
import type { ClientMessage, ProjectedEntry, ServerMessage } from "../../src/protocol.ts";
import { Store } from "../../src/store.ts";

/** Planted bug: the host's answer to the first request for older history never arrives. */
export const BUG = "history-reply-lost";
const CONV = "paging-conv";
/** Turns of the seeded history, in entries after the owner's message: one longer than the host reaches back. */
const TURNS = [4, 30, 250, 20, 90];

export type Act =
  | { op: "open"; atTop: boolean }
  | { op: "close" }
  | { op: "prefetch" }
  | { op: "reader_top" }
  | { op: "reader_bottom" }
  | { op: "hold" }
  | { op: "deliver" }
  | { op: "disconnect" }
  | { op: "reconnect" }
  | { op: "server_restart" }
  | { op: "append_turn" };

interface Snap {
  readonly connected: boolean;
  readonly mounted: boolean;
  readonly atTop: boolean;
  readonly holding: boolean;
  readonly held: number;
  readonly loaded: boolean;
  readonly loadingHistory: boolean;
  readonly seqs: readonly number[];
  readonly idsMatchHost: boolean;
}

const { GookoClient } = await (async () => {
  const g = globalThis as Record<string, unknown>;
  if (!g.document) g.document = { documentElement: {} };
  if (!g.localStorage) g.localStorage = { getItem: () => "en" };
  if (!g.window) g.window = { addEventListener() {} };
  return await import("../../apps/desktop/src/client.ts");
})();

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

class HistoryPagingHarness {
  readonly dir: string;
  readonly store: Store;
  readonly host: ConversationHost;
  readonly bug: string | undefined;
  readonly client: InstanceType<typeof GookoClient>;
  onStatus: (s: ConnectionStatus) => void = () => undefined;
  onMessage: (m: ServerMessage) => void = () => undefined;
  connected = false;
  /** Whether the host follows the conversation for this client (between its subscribe and unsubscribe). */
  following = false;
  holding = false;
  held: ServerMessage[] = [];
  epoch = 1;
  seq = 0;
  nextEntry = 0;
  lostReply = false;
  mounted = false;
  atTop = false;
  stop?: () => void;
  /** What Conversation.tsx's older-history effect last saw: it runs again only when one of these changed. */
  seen?: { readonly entries: ConversationView["entries"]; readonly canShowOlder: boolean; readonly loading: boolean };

  constructor(bug?: string) {
    this.bug = bug;
    this.dir = mkdtempSync(join(tmpdir(), "gooko-tear-paging-"));
    const home = gookoHome({ GOOKO_HOME: this.dir });
    prepareHome(home);
    this.store = new Store(join(this.dir, "app.sqlite"));
    this.host = new ConversationHost(home, this.store, { model: "gooko-scripted/default" });
    this.host.create(CONV, "session", this.dir, "Paging", this.store.accounts.owner().id);
    for (const steps of TURNS) this.store.appendEntries(CONV, [this.#raw("user"), ...Array.from({ length: steps }, () => this.#raw("assistant"))]);

    const win = (globalThis as Record<string, unknown>).window as Record<string, unknown>;
    win.gooko = {
      state: async () => undefined,
      onStatus: (listener: (s: ConnectionStatus) => void) => {
        this.onStatus = listener;
        return () => undefined;
      },
      onMessage: (listener: (m: ServerMessage) => void) => {
        this.onMessage = listener;
        return () => undefined;
      },
      send: async (message: ClientMessage) => {
        if (!this.connected) return false;
        this.#receive(message);
        return true;
      },
    };
    this.client = new GookoClient();
    this.connected = true;
    this.onStatus("connected");
  }

  #raw(role: "user" | "assistant"): { id: string } {
    const id = `e-${++this.nextEntry}`;
    return { id, type: "message", message: { role, content: [{ type: "text", text: `${role} ${id}` }] } } as { id: string };
  }

  #send(message: ServerMessage): void {
    if (!this.connected) return;
    if (this.holding) this.held.push(message);
    else this.onMessage(message);
  }

  #receive(message: ClientMessage): void {
    if (!("conversation" in message) || message.conversation !== CONV) return;
    if (message.t === "subscribe") {
      this.following = true;
      const raw = this.host.snapshot(CONV, message.since);
      this.#send(raw.t === "snapshot" ? { ...raw, epoch: this.epoch, seq: this.seq } : raw);
    } else if (message.t === "unsubscribe") {
      this.following = false;
    } else if (message.t === "history") {
      if (this.bug === BUG && !this.lostReply) {
        this.lostReply = true;
        return;
      }
      this.#send({ t: "history", conversation: CONV, entries: this.host.history(CONV, message.beforeSeq, message.limit) });
    }
  }

  /** Conversation.tsx's effect: asks for older history whenever what it depends on changed, at the top of the window. */
  async #effect(): Promise<void> {
    for (let i = 0; i < 100 && this.mounted; i++) {
      const view = this.client.view(CONV);
      const canShowOlder = view.loaded && view.entries.length < view.total && (view.entries[0]?.seq ?? 0) > 1;
      const seen = this.seen;
      if (seen && seen.entries === view.entries && seen.canShowOlder === canShowOlder && seen.loading === view.loadingHistory) return;
      this.seen = { entries: view.entries, canShowOlder, loading: view.loadingHistory };
      if (this.atTop && canShowOlder && !view.loadingHistory) this.client.loadEarlier(CONV);
      await settle();
    }
  }

  async step(a: Act): Promise<void> {
    switch (a.op) {
      case "open":
        this.mounted = true;
        this.atTop = a.atTop;
        this.seen = undefined;
        // The conversation's effects run before the app shell's, which follows it.
        await this.#effect();
        this.stop = this.client.subscribe(CONV);
        break;
      case "close":
        this.stop?.();
        this.stop = undefined;
        this.mounted = false;
        this.atTop = false;
        break;
      case "prefetch":
        this.client.prefetch(CONV);
        break;
      case "reader_top": {
        this.atTop = true;
        // The scroll handler: the same ask as the effect, on the reader's scroll.
        const view = this.client.view(CONV);
        if (view.loaded && view.entries.length < view.total && (view.entries[0]?.seq ?? 0) > 1 && !view.loadingHistory) this.client.loadEarlier(CONV);
        break;
      }
      case "reader_bottom":
        this.atTop = false;
        break;
      case "hold":
        this.holding = true;
        break;
      case "deliver":
        this.holding = false;
        for (const message of this.held.splice(0)) {
          this.onMessage(message);
          await settle();
          await this.#effect();
        }
        break;
      case "disconnect":
        this.#drop();
        break;
      case "reconnect":
        this.connected = true;
        this.onStatus("connected");
        break;
      case "server_restart":
        this.#drop();
        this.epoch += 1;
        this.seq = 0;
        this.connected = true;
        this.onStatus("connected");
        break;
      case "append_turn":
        for (const role of ["user", "assistant", "assistant"] as const) {
          const raw = this.#raw(role);
          const row = this.store.appendEntries(CONV, [raw])[0]!;
          if (!this.following) continue;
          const text = `${role} ${raw.id}`;
          const entry: ProjectedEntry =
            role === "user"
              ? { seq: row.seq, id: raw.id, kind: "user", text }
              : { seq: row.seq, id: raw.id, kind: "assistant", parts: [{ type: "text", text }] };
          this.seq += 1;
          this.#send({ t: "entry", conversation: CONV, epoch: this.epoch, seq: this.seq, entry });
        }
        break;
    }
    await settle();
    await this.#effect();
  }

  #drop(): void {
    this.connected = false;
    this.following = false;
    this.held = [];
    this.holding = false;
    this.onStatus("offline");
  }

  snapshot(): Snap {
    const view = this.client.view(CONV);
    const ids = new Map(this.store.entries(CONV, 10_000).map((row) => [row.seq, row.entryId]));
    return {
      connected: this.connected,
      mounted: this.mounted,
      atTop: this.atTop,
      holding: this.holding,
      held: this.held.length,
      loaded: view.loaded,
      loadingHistory: view.loadingHistory,
      seqs: view.entries.map((e) => e.seq),
      idsMatchHost: view.entries.every((e) => ids.get(e.seq) === e.id),
    };
  }

  close(): void {
    this.client.dispose();
    this.store.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

const pagingHost = host<HistoryPagingHarness, Act, void, Snap>({
  open: (ctx) => new HistoryPagingHarness(ctx.bug),
  async act(app, a) {
    await app.step(a);
  },
  observe: (app) => app.snapshot(),
  close: (app) => app.close(),
});

export default test<Act, Record<string, never>, { paging: typeof pagingHost }>({
  id: "history-paging",
  description: "older history of a conversation with turns longer than a page is loaded for a reader at the top, through snapshots, reconnects and mount order",
  maxSteps: 14,
  bug: BUG,
  hosts: { paging: pagingHost },
  state: () => ({}),

  choices(w): Choice<Act>[] {
    const s = w.snapshots.paging;
    const out: Choice<Act>[] = [choice<Act>({ op: "append_turn" }, 1)];
    if (s.mounted) {
      out.push(choice<Act>({ op: "close" }, 2));
      out.push(choice<Act>(s.atTop ? { op: "reader_bottom" } : { op: "reader_top" }, 2));
    } else {
      out.push(choice<Act>({ op: "open", atTop: true }, 3));
      out.push(choice<Act>({ op: "open", atTop: false }, 2));
      out.push(choice<Act>({ op: "prefetch" }, 1));
    }
    if (s.connected) {
      out.push(choice<Act>(s.holding ? { op: "deliver" } : { op: "hold" }, s.holding ? 3 : 2));
      out.push(choice<Act>({ op: "disconnect" }, 1));
      out.push(choice<Act>({ op: "server_restart" }, 1));
    } else {
      out.push(choice<Act>({ op: "reconnect" }, 3));
    }
    return out;
  },

  async act(w, a) {
    await w.hosts.paging.send(a);
  },

  check(w) {
    const s = w.snapshots.paging;
    for (let i = 1; i < s.seqs.length; i++) {
      assert(s.seqs[i] === s.seqs[i - 1]! + 1, "history-contiguous", `loaded history has a hole or is out of order: ${s.seqs[i - 1]} then ${s.seqs[i]}`);
    }
    assert(s.idsMatchHost, "history-matches-host", "a loaded entry differs from the host's at its seq");
    const inSync = s.connected && !s.holding && s.held === 0;
    if (inSync) assert(!s.loadingHistory, "history-not-stuck-loading", "connected and in sync, yet a request for older history is still open");
    if (inSync && s.mounted && s.atTop && s.loaded) {
      assert(s.seqs[0] === 1, "reader-at-top-has-everything", `a reader at the top, connected and in sync, sees history from seq ${s.seqs[0]} only`);
    }
  },
});
