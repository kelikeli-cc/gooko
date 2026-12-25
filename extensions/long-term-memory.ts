// How a long-term conversation (a person's Gooko and their assistants) keeps what it learned when its context is
// compacted (docs/memory.md): compaction comes earlier and when it has been left alone a while (`/gooko-tidy`), its
// summary is a checkpoint of what is still going on (long-term-summary.ts) whose `## To remember` lines are written to
// memory/, and the words themselves stay findable with recall_history / read_history. A coding session is compacted
// at the same size, with Pi's own summary (`compactAfterRuns`).
import { randomUUID } from "node:crypto";
import { defineTool, type ExtensionAPI, type ExtensionContext, type SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { localDate, saveRemembered } from "../src/shared/memory-notes.ts";
import { type Checkpoint, CheckpointAhead } from "./checkpoint-ahead.ts";
import { type HostCall, logToHost } from "./host.ts";
import { longTermSummary, REMEMBER_MAX_LINES, SUMMARY_SYSTEM_PROMPT, takeRemembered } from "./long-term-summary.ts";

/**
 * When a long-term conversation is compacted, by its model's context window (Claude and Gemini hold a million tokens,
 * OpenAI's models a quarter of that): after a run at 70% of the window (at most 400k; Pi's own threshold near the window
 * stays a backstop), the reminder to save memories a little before, and `/gooko-tidy` from half of it (at most 250k).
 * Every request carries the whole context, mostly as cache reads that still count against the subscription: a smaller
 * context after 400k costs less from then on than the one uncached summary does once. A coding session is compacted
 * after a run at the same size (`compactAfterRuns`).
 */
export function thresholds(contextWindow: number): { compactAt: number; flushAt: number; tidyMin: number } {
  const compactAt = Math.min(400_000, Math.round(contextWindow * 0.7));
  // A lower tidy size for spikes (GOOKO_TIDY_MIN_TOKENS), which cannot fill a real context.
  const tidyMin = Number(process.env.GOOKO_TIDY_MIN_TOKENS) || Math.min(250_000, Math.round(contextWindow * 0.5));
  return { compactAt, flushAt: Math.round(compactAt * 0.9), tidyMin };
}

/** The `## To remember` notes of a summary (the dated lines), from every such section of it. */
export function rememberedLines(summary: string): string[] {
  return takeRemembered(summary).lines;
}

/** Two usage records added up, field by field (tokens and cost); a flag holds only when it does for both. */
function addUsage<T>(a: T, b: T): T {
  if (typeof a === "number" && typeof b === "number") return (a + b) as T;
  if (typeof a === "boolean" && typeof b === "boolean") return (a && b) as T;
  if (a && b && typeof a === "object" && typeof b === "object") {
    const sum: Record<string, unknown> = { ...(a as Record<string, unknown>) };
    for (const [key, value] of Object.entries(b)) sum[key] = key in sum ? addUsage(sum[key], value) : value;
    return sum as T;
  }
  return a ?? b;
}

/**
 * A coding session is compacted after a run that left its context past `compactAt`: its requests carry the whole
 * context too, and Pi's own threshold sits just under the model's window (it stays, for a run that gets there in one
 * go). Between runs, so a run is never cut in the middle. The summary is Pi's own for coding work (what was done, the
 * files read and changed); a session has no memory/ to write to.
 */
export function compactAfterRuns(pi: ExtensionAPI): void {
  let compacting = false;
  pi.on("agent_settled", (event, ctx) => {
    // Stopped by its person, who is about to say what next: not kept waiting behind a summary. The next run compacts.
    if (event.aborted) return;
    const usage = ctx.getContextUsage();
    if (compacting || typeof usage?.tokens !== "number" || usage.tokens < thresholds(usage.contextWindow).compactAt) return;
    compacting = true;
    ctx.compact({
      onComplete: () => {
        compacting = false;
      },
      onError: (error) => {
        compacting = false;
        logToHost(`compaction-failed ${error.message}`);
      },
    });
  });
}

/** The hidden message a turn's automatic recall attaches; its `details.keys` are the passages it carried. */
export const RECALL_MESSAGE = "gooko-memory-recall";

/**
 * The passages already recalled in this compaction cycle, from the session itself: the keys of the recall messages on
 * the current branch after its last compaction. The record has to outlive the process: a conversation's Pi is stopped
 * when idle and resumed on the same session, with the earlier recall messages still in its context. A recall message
 * written before keys were stored on it has none and is not counted.
 */
export function recalledKeysOf(branch: readonly { type: string; customType?: unknown; details?: unknown }[]): Set<string> {
  const keys = new Set<string>();
  for (const entry of branch) {
    if (entry.type === "compaction") keys.clear();
    if (entry.type !== "custom_message" || entry.customType !== RECALL_MESSAGE) continue;
    const stored = (entry.details as { keys?: unknown } | undefined)?.keys;
    if (!Array.isArray(stored)) continue;
    for (const key of stored) if (typeof key === "string") keys.add(key);
  }
  return keys;
}

type Json = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

export function setupLongTermMemory(pi: ExtensionAPI, host: HostCall, json: Json): void {
  // What this compaction cycle has recalled. Rebuilt from the session whenever Pi starts on one (a resumed child, a
  // reload, a switch or a fork) or moves to another branch of it, so a passage still in the context is not sent again.
  let recalledKeys = new Set<string>();
  const rebuildRecalled = (_event: unknown, ctx: ExtensionContext) => {
    recalledKeys = recalledKeysOf(ctx.sessionManager.getBranch());
  };
  pi.on("session_start", rebuildRecalled);
  pi.on("session_tree", rebuildRecalled);
  /**
   * The checkpoint of what `preparation` holds. The request goes through Pi's model runtime like the conversation's own:
   * the same sign-in, endpoint and proxy. Throws when there is none; what it cost is counted.
   */
  const write = async (
    ctx: ExtensionContext,
    preparation: SessionBeforeCompactEvent["preparation"],
    signal: AbortSignal,
    focus?: string,
  ): Promise<Checkpoint> => {
    const model = ctx.model;
    if (!model) throw new Error("no model selected");
    type Reply = Awaited<ReturnType<ReturnType<typeof ctx.modelRegistry.streamSimple>["result"]>>;
    let usage: Reply["usage"] | undefined;
    // As Pi sends its own summary request (`streamSimple`: the output limit fitted to the window, a virtual model
    // routed), uncached and with a routing id of its own.
    const send = (prompt: string): Promise<Reply> =>
      ctx.modelRegistry
        .streamSimple(
          model,
          { systemPrompt: SUMMARY_SYSTEM_PROMPT, messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }] },
          { signal, cacheRetention: "none", sessionId: randomUUID() },
        )
        .result();
    const ask = async (prompt: string) => {
      let reply = await send(prompt);
      usage = usage ? addUsage(usage, reply.usage) : reply.usage;
      // A dropped connection or an overloaded provider: once more before giving up.
      if (reply.stopReason === "error" && !signal.aborted) {
        reply = await send(prompt);
        usage = addUsage(usage, reply.usage);
      }
      // Cut off at the output limit, it is half a checkpoint: not one to keep.
      if (reply.stopReason !== "stop") throw new Error(reply.errorMessage || `the summary request ended with ${reply.stopReason}`);
      return reply.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    };
    // The spend of requests whose checkpoint is not kept (no compaction entry carries it), counted with the
    // conversation's own (Settings → Usage, scripts/usage-report.mjs).
    const countUnused = (why: string) => {
      if (usage) pi.appendUsage({ kind: "checkpoint-unused", provider: model.provider, model: model.id, usage, note: why });
    };
    try {
      const language = (await host<{ replyLanguage?: string }>("client_context", {}).catch(() => undefined))?.replyLanguage;
      const result = await longTermSummary(preparation, { today: localDate(), language, focus }, ask);
      signal.throwIfAborted();
      return {
        drop: () => countUnused("outdated"),
        compaction: {
          summary: result.summary,
          firstKeptEntryId: preparation.firstKeptEntryId,
          tokensBefore: preparation.tokensBefore,
          ...(usage ? { usage } : {}),
          // No file lists: Pi carries those of its own summaries from one compaction to the next, for good.
          details: { remember: result.remember, size: result.size, rewritten: result.rewritten },
        },
      };
    } catch (error) {
      countUnused(signal.aborted ? "stopped" : "fallback");
      if (!signal.aborted) logToHost(`summary-fallback ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  };
  const ahead = new CheckpointAhead(pi, write);

  // Every compaction of a long-term conversation (after a run, left alone, Pi's own near the window, a manual
  // `/compact`) gets Gooko's checkpoint instead of Pi's summary: the one written ahead, or one written now. After an
  // overflow there is one try only, which has to keep as little as it can.
  pi.on("session_before_compact", async (event, ctx) => {
    if (!ctx.model) return undefined;
    const { preparation, customInstructions, signal } = event;
    try {
      const written = await ahead.take(event, Boolean(customInstructions) || event.reason === "overflow");
      if (signal.aborted) return { cancel: true };
      if (written) return { compaction: { ...written, tokensBefore: preparation.tokensBefore } };
      return { compaction: (await write(ctx, preparation, signal, customInstructions)).compaction };
    } catch {
      // Stopped, or Pi's own summary this once, rather than no compaction: in its format and with nothing for memory/.
      // The next one of ours takes it as its previous checkpoint.
      return signal.aborted ? { cancel: true } : undefined;
    }
  });

  pi.on("agent_settled", (event, ctx) => {
    // Stopped by its person to redirect it: the next run or the idle tidy compacts, not this pause.
    if (event.aborted) return;
    const usage = ctx.getContextUsage();
    if (typeof usage?.tokens === "number" && usage.tokens >= thresholds(usage.contextWindow).compactAt) ahead.begin(ctx);
  });

  // Gooko's server sends this to a conversation left alone for a while. Not waited for: a message sent meanwhile would
  // wait too. If its process has to go before the checkpoint is written, the next idle hour or a turn past the
  // compaction point begins another.
  pi.registerCommand("gooko-tidy", {
    description: "Gooko: compact a long conversation left alone",
    handler: async (_args, ctx) => {
      const usage = ctx.getContextUsage();
      if (typeof usage?.tokens === "number" && usage.tokens >= thresholds(usage.contextWindow).tidyMin) ahead.begin(ctx);
    },
  });

  // What the summary said to remember goes to memory/: beside our checkpoint (its `details`), or in the text of Pi's own.
  pi.on("session_compact", (event, ctx) => {
    recalledKeys.clear();
    const kept = (event.compactionEntry.details as { remember?: unknown } | undefined)?.remember;
    const lines = Array.isArray(kept) ? kept.filter((line): line is string => typeof line === "string") : rememberedLines(event.compactionEntry.summary ?? "");
    if (lines.length === 0) return;
    // Checked as the capture's are (saveRemembered: no secret, the shape and length of a note), and as many as asked for.
    if (lines.length > REMEMBER_MAX_LINES)
      logToHost(`memory-notes dropped ${lines.length - REMEMBER_MAX_LINES} line(s) past the ${REMEMBER_MAX_LINES} a compaction files`);
    saveRemembered(ctx.cwd, lines.slice(0, REMEMBER_MAX_LINES), localDate(), logToHost);
  });

  // Per-turn automatic recall from this conversation's own memory/ (user turns only; hidden tail message keeps prompt cache intact).
  pi.on("before_agent_start", async (event) => {
    if (event.messageType !== "user") return undefined;
    const reply = await host<{ text?: string; keys?: string[] }>("memory_recall", {
      text: event.prompt,
      exclude: [...recalledKeys],
    }).catch(() => undefined);
    if (!reply?.text) return undefined;
    const keys = (reply.keys ?? []).filter((key) => typeof key === "string");
    for (const key of keys) recalledKeys.add(key);
    return {
      message: {
        customType: RECALL_MESSAGE,
        content: reply.text,
        display: false,
        // Not sent to the model: what a restarted process reads back (recalledKeysOf).
        details: { keys },
      },
    };
  });

  // The memory tidy-up (src/memory/dream.ts) runs in the background on its own; `/gooko-dream` starts it now. What it
  // did comes back as a line in the conversation (`/gooko-dream-report`), not as a turn.
  const report = (text: string) => pi.sendMessage({ customType: "gooko-dream", content: text, display: true }, { triggerTurn: false });
  pi.registerCommand("gooko-dream", {
    description: "Gooko: fold the conversation notes into the memory topic files now",
    handler: async () => {
      const reply = await host<{ text?: string; error?: string }>("dream", {});
      if (reply?.text || reply?.error) report((reply.text ?? reply.error)!);
    },
  });
  pi.registerCommand("gooko-dream-report", {
    description: "Gooko: show what the memory tidy-up did",
    handler: async () => {
      for (const text of (await host<{ reports?: string[] }>("dream_report", {}))?.reports ?? []) report(text);
    },
  });

  pi.registerTool(
    defineTool({
      name: "recall_history",
      label: "Search earlier messages",
      description:
        "Search your memory/ files and the earlier messages of this conversation word for word, including what was compacted out of your context (with `everywhere`, also your person's other conversations and the memory of their other assistants). Use it when your person refers to something said or noted before that is not in your context. Returns `memories` (file, lines, heading, `partial` when only some of the words are there; read the file for more) and `matches` with their position (`seq`; read around one with read_history).",
      parameters: Type.Object({
        query: Type.String({ description: "Words to find" }),
        everywhere: Type.Optional(Type.Boolean({ description: "Search all of your person's conversations and assistants, not only this one" })),
      }),
      async execute(_id, params) {
        return json(await host("recall_history", params));
      },
    }),
  );
  pi.registerTool(
    defineTool({
      name: "read_history",
      label: "Read earlier messages",
      description: "Read the messages around a position (`seq`, from recall_history) in this conversation or another of your person's.",
      parameters: Type.Object({
        seq: Type.Number({ description: "Position to read around" }),
        conversation: Type.Optional(Type.String({ description: "Conversation id from recall_history (default: this one)" })),
        before: Type.Optional(Type.Number({ description: "Messages before (default 6, at most 30)" })),
        after: Type.Optional(Type.Number({ description: "Messages after (default 6, at most 30)" })),
      }),
      async execute(_id, params) {
        return json(await host("read_history", params));
      },
    }),
  );
}
