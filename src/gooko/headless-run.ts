// Shared headless `kind: "run"` Pi execution lifecycle for background upkeep runners (Dream, memory capture).
import type { ConversationHost, SettledRun } from "../conversations.ts";
import type { GookoHome } from "../home.ts";
import { removeScratch } from "../scratch.ts";
import type { Store } from "../store.ts";
import { lastAssistantFromEntries } from "./helpers.ts";

export interface HeadlessPiJob {
  readonly runId: string;
  readonly commandPrefix: string;
  readonly cwd: string;
  readonly title: string;
  readonly userId: string;
  readonly ownerConversation: string;
  readonly model?: string;
  readonly thinking?: string;
  readonly message: string;
  readonly timeoutMs: number;
}

export interface HeadlessPiResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly reply?: string;
  readonly tokensUsed: number;
}

interface UsageEntryLike {
  readonly type?: string;
  readonly usage?: {
    readonly totalTokens?: number;
    readonly input?: number;
    readonly output?: number;
    readonly cacheRead?: number;
    readonly cacheWrite?: number;
  };
  readonly message?: {
    readonly role?: string;
    readonly usage?: {
      readonly totalTokens?: number;
      readonly input?: number;
      readonly output?: number;
      readonly cacheRead?: number;
      readonly cacheWrite?: number;
    };
  };
}

function sumRunTokens(entries: readonly { readonly entry: unknown }[]): number {
  let total = 0;
  for (const { entry } of entries) {
    const e = entry as UsageEntryLike;
    const u = e?.type === "usage" ? e.usage : e?.message?.role === "assistant" ? e.message.usage : undefined;
    if (!u) continue;
    total += u.totalTokens || (u.input ?? 0) + (u.output ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
  }
  return total;
}

export async function runHeadlessPi(
  deps: { readonly home: GookoHome; readonly store: Store; readonly host: Pick<ConversationHost, "command" | "retire"> },
  job: HeadlessPiJob,
  register: (runId: string, resolve: (run: Pick<SettledRun, "aborted" | "exited">) => void) => () => void,
): Promise<HeadlessPiResult> {
  const { home, store, host } = deps;
  const { runId } = job;
  store.upsertConversation({
    id: runId,
    kind: "run",
    cwd: job.cwd,
    title: job.title,
    userId: job.userId,
    ownerConversation: job.ownerConversation,
    origin: "gooko",
    status: "ready",
    model: job.model,
    thinking: job.thinking,
  });
  let resolveRun!: (run: Pick<SettledRun, "aborted" | "exited">) => void;
  const settled = new Promise<Pick<SettledRun, "aborted" | "exited">>((resolve) => {
    resolveRun = resolve;
  });
  const unregister = register(runId, resolveRun);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void host.command(`abort-${runId}`, runId, { type: "abort" }).catch(() => undefined);
    setTimeout(() => resolveRun({ aborted: true }), 15_000).unref();
  }, job.timeoutMs);
  timer.unref();
  try {
    const ack = await host.command(`${job.commandPrefix}-${runId}`, runId, { type: "prompt", message: job.message });
    if (ack.t !== "ack" || ack.status === "failed") {
      return { ok: false, error: ack.t === "ack" ? (ack.error ?? "could not start") : "could not start", tokensUsed: 0 };
    }
    const outcome = await settled;
    const entries = store.entries(runId, 120);
    const last = lastAssistantFromEntries(entries);
    const tokensUsed = sumRunTokens(entries);
    if (timedOut) return { ok: false, error: `took more than ${Math.round(job.timeoutMs / 60_000)} minutes`, tokensUsed };
    if (outcome.aborted || outcome.exited || last?.error) return { ok: false, error: last?.error || "stopped midway", tokensUsed };
    return { ok: true, ...(last?.text ? { reply: last.text } : {}), tokensUsed };
  } finally {
    clearTimeout(timer);
    unregister();
    await host.retire(runId, { force: true }).catch(() => undefined);
    removeScratch(home, runId);
    store.setStatus(runId, "archived");
  }
}
