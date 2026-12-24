// A turn whose agent died goes on with the next agent, in the same run: nobody has to ask for it, and whoever waits for
// the turn hears of its end once. What the dead agent was running is not run again; the model is told and looks first
// (src/agent/cut-off.ts). docs/guardrails/runs-and-attention.md, I17.
import { setTimeout as delay } from "node:timers/promises";
import type { AgentProcess } from "./agent/process.ts";
import { type Run, resumingRunOf } from "./conversation-runs.ts";
import type { Runtime } from "./conversation-runtime.ts";
import { endAbandonedCommands } from "./jobs/abandoned.ts";
import type { Store } from "./store.ts";

/** A turn that keeps losing its agent may be what kills it: after this many new ones it is left to its person. */
export const MAX_RESUMES = 3;
/** Before the second try, and longer before each one after it: what killed the agent (no memory left) may pass. */
const PAUSE_MS = 1_000;

/** Whether the turn may go on by itself. Not when it was stopped, when it waits for its person, or in a routine's run, which reports that it failed. */
export function mayResume(store: Store, id: string, run: Run): boolean {
  const row = store.conversation(id);
  if (!row || row.kind === "run" || row.status === "archived" || run.abortedBy) return false;
  if (store.accounts.user(row.userId)?.status !== "active") return false;
  // An older secret request can stay open beside any number of turns; the other cards are of the last one.
  return !store.attention.openItems(id).some((item) => item.kind !== "secret" || item.createdAt >= run.startedAt);
}

export const saveOpenTurn = (store: Store, conversationId: string, { id: runId, fromSeq, startedAt, resumes = 0 }: Run): void =>
  store.openTurns.save({ conversationId, runId, fromSeq, startedAt, resumes });

export interface Resume {
  readonly runtime: Runtime;
  readonly run: Run;
  readonly store: Store;
  /** The server is going down: the turn stays open for the next one. */
  readonly draining: () => boolean;
  /** The folder its bash tool's commands log to. */
  readonly jobsDir: string;
  readonly agent: () => Promise<AgentProcess>;
  /** It does not go on. `finished`: its answer was there already. */
  readonly over: (finished: boolean) => void;
}

/** Hands the turn to a new agent, or says that it is over. Ends once the agent has it, not once it is done. */
export async function resumeTurn({ runtime, run, store, draining, jobsDir, agent, over }: Resume): Promise<void> {
  // Whoever takes the run out meanwhile (archiving), or begins it (an agent whose answer was lost), has it from there.
  while (resumingRunOf(runtime.runs) === run && !draining()) {
    const time = (run.resumes ?? 0) + 1;
    if (time > MAX_RESUMES || runtime.retired || !mayResume(store, runtime.id, run)) return over(false);
    // Counted before it is tried: it may take the server down with it.
    run.resumes = time;
    saveOpenTurn(store, runtime.id, run);
    if (time > 1) await delay(PAUSE_MS * (time - 1));
    try {
      endAbandonedCommands(jobsDir);
      const next = await agent();
      if (resumingRunOf(runtime.runs) !== run || !mayResume(store, runtime.id, run)) continue;
      const said = rolesSince(store, runtime.id, run);
      // Nothing of it was stored, not even the message it began with: what the agent would go on with is the turn before.
      if (said.length === 0) return over(false);
      const { goesOn } = await next.call({ type: "go_on", time });
      if (!goesOn) return over(said.includes("assistant"));
      if (run.phase === "starting") run.phase = "streaming"; // the answer may be read before the `agent_start` after it
      return;
    } catch (error) {
      console.error(`${new Date().toISOString()} ${runtime.id} could not go on with its turn (${time} of ${MAX_RESUMES}):`, error);
    }
  }
}

/** Whose messages the turn has so far, of its last entries. */
const rolesSince = (store: Store, id: string, { fromSeq }: Run): string[] =>
  store.entries(id, 30).flatMap(({ seq, entry }) => {
    const { type, message } = (entry ?? {}) as { type?: string; message?: { role?: string } };
    return seq > fromSeq && (message || type === "custom_message") ? [message?.role ?? "custom"] : [];
  });
