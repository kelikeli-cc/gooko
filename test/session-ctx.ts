import { join } from "node:path";
import type { ConversationHost } from "../src/conversations.ts";
import { PrepareQueue } from "../src/projects.ts";
import type { SessionLifecycleContext } from "../src/sessions/lifecycle.ts";
import type { Store } from "../src/store.ts";
import type { testHome } from "./helpers.ts";

/** What src/sessions works with, around a real home and store; the rest does nothing. */
export function fakeSessionCtx(home: ReturnType<typeof testHome>, store: Store): SessionLifecycleContext {
  const host = {
    listChanged: () => undefined,
    retire: async () => true,
    recycle: async () => true,
    unretire: () => undefined,
    pgid: () => undefined,
    lastClient: () => undefined,
    isRunning: () => false,
    command: async () => ({ t: "ack", key: "", status: "accepted" }),
  } as unknown as ConversationHost;
  return {
    home,
    store,
    host,
    prepare: new PrepareQueue(),
    runner: {
      isRunning: () => false,
      pgid: () => undefined,
      stop: async () => ({ configured: false, status: "idle", lines: [] }),
      forget: () => undefined,
    } as unknown as SessionLifecycleContext["runner"],
    leases: { releaseAll: () => undefined } as unknown as SessionLifecycleContext["leases"],
    computer: { releaseConversation: () => undefined } as unknown as SessionLifecycleContext["computer"],
    setupTrackers: new Map(),
    prCache: new Map(),
    syncingSessions: new Set(),
    archivingSessions: new Set(),
    stopSignal: new AbortController().signal,
    isDraining: () => false,
    nextSetupAttemptId: () => 1,
    trackJob: () => undefined,
    trashLedger: () => join(home.root, "server", "trash.json"),
    revived: () => undefined,
    projectsChanged: () => undefined,
    scheduleWarmRefill: () => undefined,
    updatePrCache: () => undefined,
    wakeOwnerIfUnblocked: () => undefined,
    noteTo: () => undefined,
  };
}
