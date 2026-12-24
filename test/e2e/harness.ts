// One conversation on a real agent with the zero-quota scripted provider (test/fixtures/scripted-provider-ext.ts)
// and whatever fixture extensions a test adds: the live frames it sent, and a way to wait for them.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HostHooks, HostOptions } from "../../src/conversation-hooks.ts";
import { ConversationHost } from "../../src/conversations.ts";
import { ensurePersonPiDir } from "../../src/gooko/person.ts";
import { gookoHome, prepareHome } from "../../src/home.ts";
import type { ServerMessage } from "../../src/protocol.ts";
import { Store } from "../../src/store.ts";
import { tmpRoot } from "../helpers.ts";

export const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));

export interface RealPi {
  readonly host: ConversationHost;
  readonly store: Store;
  readonly conv: string;
  /** Every frame the conversation sent, in order. */
  readonly frames: ServerMessage[];
  /** The live events of a type, in order. */
  live<T = Record<string, unknown>>(type: string): T[];
  /** Resolves once `ready()` holds for the frames so far, checked on every new frame. */
  until(ready: () => boolean, what: string, ms?: number): Promise<void>;
  /** The stored entries' `type:role` in order (`message:user`, `compaction:`). */
  shape(): string[];
  close(): Promise<void>;
}

/** What a test adds to the host: its options, and hooks over the launch (`dialog` for the bridge's tools). */
export interface RealPiSetup {
  readonly options?: Partial<HostOptions>;
  readonly hooks?: (host: ConversationHost, store: Store) => Omit<HostHooks, "launch">;
  /** Directories with skills. */
  readonly skills?: readonly string[];
  /** Added to the agent's environment. */
  readonly env?: Record<string, string>;
}

export async function realPi(name: string, extensions: readonly string[] = [], setup: RealPiSetup = {}): Promise<RealPi> {
  const root = mkdtempSync(join(tmpRoot(), `gooko-e2e-${name}-`));
  const home = gookoHome({ GOOKO_HOME: root });
  prepareHome(home);
  const store = new Store(join(root, "app.sqlite"));
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const host = new ConversationHost(home, store, { model: "gooko-scripted/default", stopTimeoutMs: 5_000, ...setup.options });
  const agent = { extensions: ["scripted-provider-ext.ts", ...extensions].map(fixture), skills: setup.skills };
  host.setHooks({ ...setup.hooks?.(host, store), launch: async () => ({ agent, env: setup.env, appendSystemPrompt: `Scripted E2E: ${name}.` }) });
  const owner = store.accounts.owner().id;
  ensurePersonPiDir(home, owner);
  const conv = `e2e-${name}`;
  host.create(conv, "session", repo, `E2E ${name}`, owner);

  const frames: ServerMessage[] = [];
  const waiters = new Set<() => void>();
  const unwatch = host.watchConversation(conv, (msg) => {
    frames.push(msg);
    for (const check of [...waiters]) check();
  });
  const live = <T>(type: string) => frames.flatMap((f) => (f.t === "live" && (f.event as { type?: unknown }).type === type ? [f.event as T] : []));
  const until = (ready: () => boolean, what: string, ms = 30_000) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(new Error(`timed out waiting for ${what}`));
      }, ms);
      const check = () => {
        if (!ready()) return;
        clearTimeout(timer);
        waiters.delete(check);
        resolve();
      };
      waiters.add(check);
      check();
    });
  const shape = () =>
    store.entries(conv, 500).map((row) => {
      const entry = row.entry as { type?: string; message?: { role?: string } };
      return `${entry.type}:${entry.message?.role ?? ""}`;
    });
  return {
    host,
    store,
    conv,
    frames,
    live,
    until,
    shape,
    close: async () => {
      unwatch();
      await host.drainAll(5_000);
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
