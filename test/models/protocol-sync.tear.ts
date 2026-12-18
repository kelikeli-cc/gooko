// Tear model A: Client protocol sync across real Store, ConversationHost, and two real GookoClient instances.
// Explores idempotent command retries, seq gap recovery, delta snapshots (`since`), history paging, and crash/epoch bumps.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";
import type { ConnectionStatus } from "../../apps/desktop/src/client.ts";
import { ConversationHost } from "../../src/conversations.ts";
import { gookoHome, prepareHome } from "../../src/home.ts";
import type { ClientMessage, ProjectedEntry, ServerMessage } from "../../src/protocol.ts";
import { Store } from "../../src/store.ts";

export const BUG = "skip-gap-resubscribe";
const CONV = "sync-conv";

export type ClientId = "a" | "b";
export type Act =
  | { op: "send_prompt"; client: ClientId; key: string; text: string }
  | { op: "server_append_entry"; role: "user" | "assistant"; text: string }
  | { op: "server_emit_delta"; delta: string }
  | { op: "server_settle" }
  | { op: "drop_next_frame"; client: ClientId }
  | { op: "disconnect"; client: ClientId }
  | { op: "reconnect"; client: ClientId; withSince: boolean }
  | { op: "load_history"; client: ClientId }
  | { op: "crash_restart" };

interface ClientSnap {
  readonly connected: boolean;
  readonly loaded: boolean;
  readonly epoch: number | null;
  readonly seqs: readonly number[];
  readonly entryIds: readonly string[];
  readonly streaming: boolean;
  readonly draftBlockCount: number;
}

interface Snap {
  readonly serverEpoch: number;
  readonly serverEntryIds: readonly string[];
  readonly serverSeqs: readonly number[];
  readonly a: ClientSnap;
  readonly b: ClientSnap;
}

interface RefState {
  nextKey: number;
  sentKeys: string[];
  commandSeq: Record<string, number>;
}

interface HarnessClient {
  readonly id: ClientId;
  connected: boolean;
  dropNext: boolean;
  onStatus: (s: ConnectionStatus) => void;
  onMessage: (m: ServerMessage) => void;
  client: InstanceType<typeof import("../../apps/desktop/src/client.ts")["GookoClient"]>;
  unsub?: () => void;
}

const { GookoClient } = await (async () => {
  // Install minimal browser globals once so GookoClient can run inside Bun/Node without Electron.
  const g = globalThis as Record<string, unknown>;
  if (!g.document) g.document = { documentElement: {} };
  if (!g.localStorage) g.localStorage = { getItem: () => "en" };
  if (!g.window) g.window = { addEventListener() {} };
  return await import("../../apps/desktop/src/client.ts");
})();

class ProtocolSyncHarness {
  readonly dir: string;
  readonly store: Store;
  readonly host: ConversationHost;
  readonly bug: string | undefined;
  readonly clients: Record<ClientId, HarnessClient>;
  epoch = 1;
  seq = 0;
  streaming = false;
  nextEntryNum = 0;

  constructor(bug?: string) {
    this.bug = bug;
    this.dir = mkdtempSync(join(tmpdir(), "gooko-tear-sync-"));
    const home = gookoHome({ GOOKO_HOME: this.dir });
    prepareHome(home);
    this.store = new Store(join(this.dir, "app.sqlite"));
    const owner = this.store.accounts.owner().id;
    this.host = new ConversationHost(home, this.store, { model: "gooko-scripted/default" });
    this.host.create(CONV, "session", this.dir, "Sync", owner);

    this.clients = {
      a: this.#makeClient("a"),
      b: this.#makeClient("b"),
    };
    this.connectClient("a", false);
    this.connectClient("b", false);
  }

  #makeClient(id: ClientId): HarnessClient {
    const rec: HarnessClient = {
      id,
      connected: false,
      dropNext: false,
      onStatus: () => undefined,
      onMessage: () => undefined,
      client: undefined as never,
    };
    const bridge = {
      state: async () => undefined,
      onStatus: (listener: (s: ConnectionStatus) => void) => {
        rec.onStatus = listener;
        return () => undefined;
      },
      onMessage: (listener: (m: ServerMessage) => void) => {
        rec.onMessage = listener;
        return () => undefined;
      },
      send: async (message: ClientMessage) => {
        if (!rec.connected) return false;
        this.#handleClientMessage(rec, message);
        return true;
      },
    };
    const win = (globalThis as Record<string, unknown>).window as Record<string, unknown>;
    win.gooko = bridge;
    rec.client = new GookoClient();
    return rec;
  }

  #deliver(rec: HarnessClient, message: ServerMessage): void {
    if (!rec.connected) return;
    if (rec.dropNext && message.t !== "snapshot") {
      rec.dropNext = false;
      if (this.bug === BUG) {
        // Planted bug: silently swallow frame without letting client notice the gap.
        return;
      }
      // Drop this frame so the next frame has seq = cursor.seq + 2, triggering real GookoClient gap recovery.
      return;
    }
    rec.onMessage(message);
  }

  #broadcast(build: (epoch: number, seq: number) => ServerMessage): void {
    this.seq += 1;
    const msg = build(this.epoch, this.seq);
    for (const c of [this.clients.a, this.clients.b]) {
      this.#deliver(c, msg);
    }
  }

  #snapshotMessage(since?: { readonly seq: number; readonly entryId: string }): ServerMessage {
    const raw = this.host.snapshot(CONV, since);
    if (raw.t !== "snapshot") return raw;
    return {
      ...raw,
      epoch: this.epoch,
      seq: this.seq,
      state: { ...raw.state, running: this.streaming, streaming: this.streaming },
    };
  }

  #handleClientMessage(rec: HarnessClient, message: ClientMessage): void {
    if (message.t === "subscribe" && message.conversation === CONV) {
      if (this.bug === BUG && rec.client.views.get(CONV)?.loaded) {
        // Planted bug: ignore gap-triggered resubscribe so client stays stuck behind.
        return;
      }
      rec.onMessage(this.#snapshotMessage(message.since));
      return;
    }
    if (message.t === "history" && message.conversation === CONV) {
      const entries = this.host.history(CONV, message.beforeSeq, message.limit);
      rec.onMessage({ t: "history", conversation: CONV, entries });
    }
  }

  connectClient(id: ClientId, withSince: boolean): void {
    const rec = this.clients[id];
    rec.connected = true;
    rec.onStatus("connected");
    const view = rec.client.views.get(CONV);
    let since: { seq: number; entryId: string } | undefined;
    if (withSince && view?.entries.length) {
      const last = view.entries.at(-1)!;
      if (last.id) since = { seq: last.seq, entryId: last.id };
    }
    rec.client.subscribe(CONV);
    rec.onMessage(this.#snapshotMessage(since));
  }

  disconnectClient(id: ClientId): void {
    const rec = this.clients[id];
    rec.connected = false;
    rec.onStatus("offline");
  }

  sendIdempotentCommand(key: string, text: string): { readonly status: "accepted" | "duplicate" } {
    const prev = this.store.commandState(key);
    if (prev) return { status: "duplicate" };
    const recorded = this.store.recordCommand(key, CONV, { type: "prompt", message: text });
    if (!recorded) return { status: "duplicate" };
    this.store.setCommandState(key, "delivered");
    this.appendEntry("user", text);
    return { status: "accepted" };
  }

  appendEntry(role: "user" | "assistant", text: string): ProjectedEntry {
    const id = `e-${++this.nextEntryNum}`;
    const raw = { type: "message", id, message: { role, content: [{ type: "text", text }] } };
    const row = this.store.appendEntries(CONV, [raw])[0]!;
    const projected: ProjectedEntry =
      role === "user" ? { seq: row.seq, id, kind: "user", text } : { seq: row.seq, id, kind: "assistant", parts: [{ type: "text", text }] };
    if (role === "user") {
      this.streaming = true;
      this.#broadcast((epoch, seq) => ({ t: "state", conversation: CONV, epoch, seq, state: { running: true, streaming: true } }));
    }
    this.#broadcast((epoch, seq) => ({ t: "entry", conversation: CONV, epoch, seq, entry: projected }));
    return projected;
  }

  emitDelta(delta: string): void {
    if (!this.streaming) {
      this.streaming = true;
      this.#broadcast((epoch, seq) => ({ t: "state", conversation: CONV, epoch, seq, state: { running: true, streaming: true } }));
    }
    this.#broadcast((epoch, seq) => ({
      t: "live",
      conversation: CONV,
      epoch,
      seq,
      event: { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta } },
    }));
  }

  settle(): void {
    if (!this.streaming) return;
    this.appendEntry("assistant", `reply-${this.nextEntryNum}`);
    this.streaming = false;
    this.#broadcast((epoch, seq) => ({ t: "state", conversation: CONV, epoch, seq, state: { running: false, streaming: false } }));
  }

  crashRestart(): void {
    this.streaming = false;
    this.epoch += 1;
    this.seq = 0;
    for (const c of [this.clients.a, this.clients.b]) {
      if (c.connected) this.#deliver(c, this.#snapshotMessage());
    }
  }

  loadHistory(id: ClientId): void {
    const rec = this.clients[id];
    if (!rec.connected) return;
    // Through the client's own request, as the conversation asks: the host answers it in #handleClientMessage.
    rec.client.loadEarlier(CONV);
  }

  snapshot(): Snap {
    const serverEntries = this.store.entries(CONV, 1000);
    const snapOf = (rec: HarnessClient): ClientSnap => {
      const view = rec.client.views.get(CONV);
      const entries = view?.entries ?? [];
      return {
        connected: rec.connected,
        loaded: Boolean(view?.loaded),
        epoch: view?.epoch ?? null,
        seqs: entries.map((e) => e.seq),
        entryIds: entries.map((e) => e.id),
        streaming: Boolean(view?.state.streaming),
        draftBlockCount: view?.draft.parts.filter((part) => part.type !== "tool_call").length ?? 0,
      };
    };
    return {
      serverEpoch: this.epoch,
      serverEntryIds: serverEntries.map((r) => r.entryId),
      serverSeqs: serverEntries.map((r) => r.seq),
      a: snapOf(this.clients.a),
      b: snapOf(this.clients.b),
    };
  }

  close(): void {
    this.clients.a.client.dispose();
    this.clients.b.client.dispose();
    this.store.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

const syncHost = host<ProtocolSyncHarness, Act, unknown, Snap>({
  open: (ctx) => new ProtocolSyncHarness(ctx.bug),
  act(app, a) {
    switch (a.op) {
      case "send_prompt":
        return app.sendIdempotentCommand(a.key, a.text);
      case "server_append_entry":
        app.appendEntry(a.role, a.text);
        return { ok: true };
      case "server_emit_delta":
        app.emitDelta(a.delta);
        return { ok: true };
      case "server_settle":
        app.settle();
        return { ok: true };
      case "drop_next_frame":
        app.clients[a.client].dropNext = true;
        return { armed: true };
      case "disconnect":
        app.disconnectClient(a.client);
        return { connected: false };
      case "reconnect":
        app.connectClient(a.client, a.withSince);
        return { connected: true };
      case "load_history":
        app.loadHistory(a.client);
        return { ok: true };
      case "crash_restart":
        app.crashRestart();
        return { epoch: app.epoch };
    }
  },
  observe: (app) => app.snapshot(),
  close: (app) => app.close(),
});

export default test<Act, RefState, { sync: typeof syncHost }>({
  id: "protocol-sync",
  description: "dual-client protocol sync, idempotency, seq gap recovery, delta snapshot, and crash epoch bump",
  maxSteps: 14,
  bug: BUG,
  hosts: { sync: syncHost },
  state: () => ({ nextKey: 1, sentKeys: [], commandSeq: {} }),

  choices(w): Choice<Act>[] {
    const snap = w.snapshots.sync;
    const out: Choice<Act>[] = [
      choice<Act>({ op: "send_prompt", client: "a", key: `k${w.state.nextKey}`, text: `msg-${w.state.nextKey}` }, 3),
      choice<Act>({ op: "server_emit_delta", delta: "chunk" }, 2),
      choice<Act>({ op: "server_settle" }, 2),
      choice<Act>({ op: "crash_restart" }, 1),
    ];
    // Retry an already-sent key to verify strict command idempotency.
    if (w.state.sentKeys.length > 0) {
      const replayKey = w.state.sentKeys[w.state.sentKeys.length - 1]!;
      out.push(choice<Act>({ op: "send_prompt", client: "b", key: replayKey, text: "retry-body" }, 2));
    }
    for (const id of ["a", "b"] as const) {
      const c = snap[id];
      if (c.connected) {
        out.push(choice<Act>({ op: "drop_next_frame", client: id }, 2));
        out.push(choice<Act>({ op: "disconnect", client: id }, 1));
        out.push(choice<Act>({ op: "load_history", client: id }, 1));
      } else {
        out.push(choice<Act>({ op: "reconnect", client: id, withSince: true }, 3));
        out.push(choice<Act>({ op: "reconnect", client: id, withSince: false }, 2));
      }
    }
    return out;
  },

  act(w, a) {
    if (a.op === "send_prompt" && !w.state.sentKeys.includes(a.key)) {
      w.state.nextKey += 1;
    }
    w.hosts.sync.send(a);
  },

  reply(w, sent, reply) {
    if (sent.action.op === "send_prompt") {
      const key = sent.action.key;
      const r = reply as { status: "accepted" | "duplicate" };
      if (w.state.sentKeys.includes(key)) {
        expect(r.status, "idempotent-retry-duplicate").toEqual("duplicate");
      } else {
        expect(r.status, "first-command-accepted").toEqual("accepted");
        w.state.sentKeys.push(key);
      }
    }
  },

  check(w) {
    const snap = w.snapshots.sync;
    // Every connected client must have strictly increasing, duplicate-free seqs and match server after recovery.
    for (const id of ["a", "b"] as const) {
      const c = snap[id];
      const unique = new Set(c.seqs);
      assert(unique.size === c.seqs.length, `no-duplicate-seq-${id}`, `client ${id} has duplicate seqs: ${c.seqs.join(",")}`);
      for (let i = 1; i < c.seqs.length; i += 1) {
        assert(c.seqs[i]! > c.seqs[i - 1]!, `strictly-monotonic-seq-${id}`, `client ${id} seqs out of order: ${c.seqs.join(",")}`);
      }
      if (!c.connected) continue;
      // If client did not just arm drop_next_frame without a subsequent frame, check epoch/entries convergence once a frame lands.
      if (!w.apps.sync.clients[id].dropNext) {
        expect(c.epoch, `epoch-converges-${id}`).toEqual(snap.serverEpoch);
        expect(c.entryIds, `entries-converge-${id}`).toEqual(snap.serverEntryIds);
      }
      if (!c.streaming) {
        expect(c.draftBlockCount, `no-stale-draft-${id}`).toEqual(0);
      }
    }
    // Both connected clients (when neither has an unconsumed drop armed) must agree with each other.
    if (snap.a.connected && snap.b.connected && !w.apps.sync.clients.a.dropNext && !w.apps.sync.clients.b.dropNext) {
      expect(snap.a.entryIds, "cross-client-convergence").toEqual(snap.b.entryIds);
    }
  },
});
