// A second read of a coding session's run, right before it settles (opt-in: `settleCheck` in settings.json, Settings →
// Projects). One model request, without tools, reads what the person asked and what the run did, and looks for one
// thing only: a claim of completion the run's own evidence does not support. When it finds one, the session gets a
// hidden note with the points and goes back to work once (Pi's `agent_before_settle`: a hidden `custom_message` and
// `continue: true`); otherwise nothing is added. The check fails open: a timeout, an error or an answer it cannot read
// counts as nothing found, and the session settles as it would have.
import { randomUUID } from "node:crypto";
import { convertToLlm, type ExtensionAPI, type ExtensionContext, serializeConversation } from "@earendil-works/pi-coding-agent";
import { safeSlice } from "../src/shared/message-format.ts";
import { THINKING_LEVELS, type ThinkingLevel } from "../src/shared/thinking.ts";
import { clampThinkingLevel, formatModelRef, reasoningOptionFor, resolveSubagentModel, type SubagentModel } from "./subagent/models.ts";

type Messages = Parameters<typeof convertToLlm>[0];
type Message = Messages[number];
type Host = <T>(ctx: ExtensionContext, method: string, payload: unknown) => Promise<T | undefined>;

/** What the server answers to `settle_check` (src/gooko/dialog.ts): the owner's setting, read at each call. */
export interface SettleCheckConfig {
  readonly enabled: boolean;
  readonly model?: string;
  readonly thinking?: string;
}

/**
 * Budgets of the request, in characters: the person's words of this run (their head is kept), and the run itself, of
 * which the start and the end are kept (the end holds the closing reply and the last checks), about 12k tokens in all.
 */
export const REQUEST_CHARS = 6_000;
export const RUN_HEAD_CHARS = 4_000;
export const RUN_TAIL_CHARS = 36_000;
/**
 * A tool result's share: its start and its end. Pi's `serializeConversation` keeps only the first 2,000 characters of
 * one, and what the check needs is at the end: a test run's totals, a command's exit code.
 */
export const RESULT_HEAD_CHARS = 500;
export const RESULT_TAIL_CHARS = 1_300;
/** How long the run's settling waits for the check before it settles without it. */
export const CHECK_TIMEOUT_MS = 45_000;
const MAX_POINTS = 4;
const POINT_CHARS = 400;

/**
 * Tools that change files or run commands. A run that called none of them only read and answered, and a question
 * answered from reading needs no check. `codemode` counts: its script may call any of them.
 */
export const CHANGING_TOOLS: ReadonlySet<string> = new Set(["edit", "write", "bash", "codemode", "start_job", "run_with_secrets"]);

export type Verdict = { readonly verdict: "ok" } | { readonly verdict: "concern" | "blocker"; readonly points: readonly string[] };

export const SETTLE_CHECK_SYSTEM_PROMPT = `You read one finished run of a coding agent: what its person asked, what the agent did (its tool calls and their results), and its closing reply. The agent is about to report the work as done. Your one job is to catch a claim of completion that the run's own evidence does not support.

Raise a point only for one of these:
- The request named a whole set (every caller, all files, each test) and the run covered only part of it.
- A stub, placeholder, TODO or mock stands where the request asked for the real thing.
- The reply says it works, but nothing in the run shows it was run or tested after the last change, or the check that ran failed.
- The request set a finish condition (tests pass, CI green, a command's output) and the run does not show it reached.

Say nothing about anything else: style, naming, another way to do it, work the person did not ask for, or what the closing reply already says is unfinished. Do not repeat what the agent said. Where the run was cut, do not count what the cut part may hold as missing. When in doubt, answer ok.

Answer in exactly this form, with nothing before it:
VERDICT: ok | concern | blocker
For concern or blocker, then one to four lines, each starting with "- ": what is missing, and what in the run shows it.
blocker: the reply says done and the run shows it is not. concern: the reply claims more than the run shows.`;

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((part) => (part && typeof part === "object" && part.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n");
};

/** A person's message as they wrote it: without the command marker Gooko adds to inputs that are not plain chat. */
const ownWords = (text: string) => text.replace(/<!--gooko:cmd [^>]*-->/g, "").trim();

/** The person's words of this run: the message or wake that started it and what they sent while it ran. */
export function runRequests(messages: Messages, wake?: string): string[] {
  const said = messages.flatMap((m) => (m.role === "user" ? [ownWords(textOf(m.content))] : []));
  return [...(wake?.trim() ? [wake.trim()] : []), ...said].filter(Boolean);
}

/** Why this run is not checked, at no model cost; undefined: check it. */
export function skipReason(run: {
  readonly outcome: "completed" | "aborted" | "error";
  readonly messages: Messages;
  readonly requests: readonly string[];
}): string | undefined {
  if (run.outcome !== "completed") return run.outcome;
  if (run.requests.length === 0) return "no request";
  const last = run.messages.at(-1);
  // Ended by a tool that ends the turn (a parked ask_user, request_secret, wrap_up): the run waits for its person, or
  // closed on purpose, rather than replying once more.
  if (last?.role !== "assistant") return "ended by a tool";
  if (last.stopReason !== "stop") return `ended with ${last.stopReason}`;
  if (!textOf(last.content).trim()) return "no closing reply";
  const changed = run.messages.some((m) => m.role === "assistant" && m.content.some((part) => part.type === "toolCall" && CHANGING_TOOLS.has(part.name)));
  if (!changed) return "changed nothing";
  return undefined;
}

/** Start and end of `text` within `head + tail` characters, and whether its middle was cut. */
function headAndTail(text: string, head: number, tail: number): { text: string; cut: boolean } {
  if (text.length <= head + tail) return { text, cut: false };
  const cutChars = text.length - head - tail;
  return {
    text: `${safeSlice(text, 0, head)}\n\n[… ${cutChars} characters of the run cut here …]\n\n${safeSlice(text, text.length - tail)}`,
    cut: true,
  };
}

/** The run's tool results with the text of each long one cut to its start and end (`RESULT_HEAD_CHARS`, `RESULT_TAIL_CHARS`). */
function withResultEnds(messages: Messages): Messages {
  return messages.map((m) => {
    if (m.role !== "toolResult") return m;
    const text = textOf(m.content);
    if (text.length <= RESULT_HEAD_CHARS + RESULT_TAIL_CHARS) return m;
    const cut = text.length - RESULT_HEAD_CHARS - RESULT_TAIL_CHARS;
    const kept = `${safeSlice(text, 0, RESULT_HEAD_CHARS)}\n[… ${cut} characters left out …]\n${safeSlice(text, text.length - RESULT_TAIL_CHARS)}`;
    return { ...m, content: [{ type: "text", text: kept }] };
  });
}

/** The checker's one message: the person's request(s), then the run, bounded by the budgets above. */
export function checkRequest(requests: readonly string[], messages: Messages): string {
  const asked = requests.join("\n\n---\n\n");
  const request = asked.length > REQUEST_CHARS ? `${safeSlice(asked, 0, REQUEST_CHARS)}\n[… the rest of the request was cut …]` : asked;
  const shown = messages.filter((m) => m.role === "user" || m.role === "assistant" || m.role === "toolResult");
  const run = headAndTail(serializeConversation(convertToLlm(withResultEnds(shown))), RUN_HEAD_CHARS, RUN_TAIL_CHARS);
  const note = run.cut ? "; its middle was cut where marked, so what is not shown may still have happened" : "";
  return [
    "What the person asked in this run:",
    "<request>",
    request,
    "</request>",
    "",
    `The run, oldest first (a long tool result is shortened to its start and its end${note}):`,
    "<run>",
    run.text,
    "</run>",
    "",
    "Give your verdict.",
  ].join("\n");
}

/**
 * The checker's answer, strictly: a first line `VERDICT: ok|concern|blocker`, then up to four `- ` lines. Anything
 * else, or a concern without a point, reads as ok: the check never holds a session back on an answer it cannot read.
 */
export function parseVerdict(text: string): Verdict {
  const lines = text.split("\n").map((line) => line.trim());
  const first = lines.findIndex(Boolean);
  if (first < 0) return { verdict: "ok" };
  const head = /^VERDICT:\s*(ok|concern|blocker)\.?$/i.exec(lines[first]!.replace(/^[*_`#\s]+|[*_`\s]+$/g, ""));
  const verdict = head?.[1]?.toLowerCase();
  if (verdict !== "concern" && verdict !== "blocker") return { verdict: "ok" };
  const points: string[] = [];
  for (const line of lines.slice(first + 1)) {
    const point = /^(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line)?.[1]?.replace(/\s+/g, " ").trim();
    if (!point) continue;
    points.push(point.length > POINT_CHARS ? `${safeSlice(point, 0, POINT_CHARS - 1)}…` : point);
    if (points.length === MAX_POINTS) break;
  }
  return points.length ? { verdict, points } : { verdict: "ok" };
}

/** What the session's model is told when the check found something. */
export function advisoryText(points: readonly string[]): string {
  return [
    "[Gooko settle check] Before this run was reported as done, a second read of it raised these points:",
    ...points.map((point) => `- ${point}`),
    "This is an automatic check of your work, not a message from your person, and it can be wrong. Weigh each point: fix what is right and show the fix works; where a point is wrong or outside what your person asked, say so in one line. Then end with your closing reply as usual.",
  ].join("\n");
}

/** The checker's model: the one in settings when it is there and signed in, else the session's own (never another provider's on its own). */
export function checkerModel(
  registry: Parameters<typeof resolveSubagentModel>[0],
  current: SubagentModel | undefined,
  requested: string | undefined,
): { readonly model?: SubagentModel; readonly note?: string } {
  if (!requested?.trim()) return current ? { model: current } : {};
  const found = resolveSubagentModel(registry, current, requested);
  if (found.ok) return { model: found.model };
  return { ...(current ? { model: current } : {}), note: found.error };
}

/** The thinking level of the check: the setting's, else low, stepped down to what the model has. */
export function checkerThinking(model: Parameters<typeof clampThinkingLevel>[0], requested: string | undefined): ThinkingLevel {
  const level = THINKING_LEVELS.find((l) => l === requested) ?? "low";
  return clampThinkingLevel(model, level);
}

/** Registers the check in a coding session (`extensions/gooko-bridge.ts`). */
export function settleCheck(pi: ExtensionAPI, host: Host): void {
  // This run: what started it (a wake's text), its messages, and whether it was checked (at most once a run, and never
  // on the settle that follows the check's own continuation, which starts no new run).
  let run: { wake?: string; messages: Message[]; checked: boolean } = { messages: [], checked: false };
  pi.on("before_agent_start", (event) => {
    run = { messages: [], checked: false, ...(event.messageType === "custom" ? { wake: textOf(event.message.content) } : {}) };
    return undefined;
  });
  pi.on("message_end", (event) => {
    const message = event.message;
    if (message.role === "user" || message.role === "assistant" || message.role === "toolResult") run.messages.push(message);
    return undefined;
  });

  pi.on("agent_before_settle", async (event, ctx) => {
    if (ctx.mode !== "rpc" || run.checked) return undefined;
    const requests = runRequests(run.messages, run.wake);
    // Not `event.context.canContinue`: a context that ends on the closing reply cannot continue until the note is added.
    if (skipReason({ outcome: event.outcome, messages: run.messages, requests })) return undefined;
    const config = await host<SettleCheckConfig | null>(ctx, "settle_check", {}).catch(() => undefined);
    if (config?.enabled !== true) return undefined;
    run.checked = true;
    const { model, note } = checkerModel(ctx.modelRegistry, ctx.model, config.model);
    if (note) ctx.ui.notify(`gooko:settle-check-model ${note}`, "warning");
    if (!model) return undefined;
    const reasoning = reasoningOptionFor(checkerThinking(model, config.thinking));
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]) : AbortSignal.timeout(CHECK_TIMEOUT_MS);
    // Stopped by its person (when Pi gives the boundary a signal at all): nothing to report.
    const stopped = () => ctx.signal?.aborted === true;
    const failed = (why: string) => ctx.ui.notify(`gooko:settle-check-failed ${why}`, "warning");
    let verdict: Verdict;
    try {
      const reply = await ctx.modelRegistry
        .streamSimple(
          model,
          {
            systemPrompt: SETTLE_CHECK_SYSTEM_PROMPT,
            messages: [{ role: "user", content: [{ type: "text", text: checkRequest(requests, run.messages) }], timestamp: Date.now() }],
          },
          { signal, cacheRetention: "none", sessionId: randomUUID(), ...(reasoning ? { reasoning } : {}) },
        )
        .result();
      // What the check cost, counted with the session's (Settings → Usage, scripts/usage-report.mjs).
      if (reply.usage) pi.appendUsage({ kind: "settle-check", provider: model.provider, model: model.id, usage: reply.usage });
      if (reply.stopReason !== "stop") {
        if (!stopped())
          failed(reply.stopReason === "aborted" ? `no answer within ${CHECK_TIMEOUT_MS / 1000} s` : reply.errorMessage || `ended with ${reply.stopReason}`);
        return undefined;
      }
      verdict = parseVerdict(textOf(reply.content));
    } catch (error) {
      if (!stopped()) failed(error instanceof Error ? error.message : String(error));
      return undefined;
    }
    if (verdict.verdict === "ok" || stopped()) return undefined;
    return {
      entries: [
        ...event.entries,
        {
          type: "custom_message",
          // Hidden in both apps (src/shared/timeline-events.ts).
          customType: "gooko-settle-check",
          content: advisoryText(verdict.points),
          display: false,
          details: { verdict: verdict.verdict, points: verdict.points, model: formatModelRef(model) },
        },
      ],
      continue: true,
    };
  });
}
