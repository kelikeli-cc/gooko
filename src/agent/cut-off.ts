// A turn whose agent died in the middle: what the dead one left running is ended, and the model is told before it goes
// on. Durable could take its own work up again, but only the part it knows: the run around it (`Session`) was in memory.
import { type Conversation, type EntryDraft, type Harness, LiveDoc, type SubmissionId } from "@earendil-works/pi-durable";
import { type Core, type CustomMessage, ctx } from "./core.ts";
import { CODEMODE } from "./durable-tools.ts";
import { inputDraft } from "./notes.ts";
import { type AgentMessage, messageDraft } from "./transcript.ts";

export const CUT_OFF = "Cut off: the process ended while this ran. It is not known how far it came.";

/** What the last agent of this conversation left running ends here: nothing is asked or run a second time. */
export async function endLeftover(harness: Harness, core: Core): Promise<void> {
  const { root } = core;
  if (!(await harness.snapshot(LiveDoc, root.id, ctx))?.run) return;
  await core.commit(async (tx) => void delete (await tx.doc(LiveDoc, root.id)).generation?.message);
  const ended = root.abort(ctx);
  harness.resume();
  // A message on its way into the turn stays in the conversation.
  const { withdrawn } = await ended;
  await core.append(...withdrawn.map(inputDraft));
}

/** A run whose agent died while a script ran: Durable has every call the script had finished and goes on after them. */
export interface LeftRun {
  readonly inputs: readonly SubmissionId[];
  /** The calls of the last answer that are not done, by id. */
  readonly calls: ReadonlySet<string>;
  /** Those of them that wait for the person. */
  readonly parked: ReadonlySet<string>;
}

export async function leftWithScript(harness: Harness, root: Conversation): Promise<LeftRun | undefined> {
  const { run, tools = [] } = (await harness.snapshot(LiveDoc, root.id, ctx)) ?? {};
  const left = tools.filter(({ status }) => status !== "done");
  if (!run || !left.some(({ name }) => name === CODEMODE)) return undefined;
  const parked = left.filter(({ name, status }) => status === "sleeping" && name !== CODEMODE);
  const ids = (slots: typeof left) => new Set(slots.map(({ callId }) => callId));
  return { inputs: [...run.inputs], calls: ids(left), parked: ids(parked) };
}

/** Whether the model still had something to do: the last word is not an answer it finished. */
export function isUnfinished(messages: readonly AgentMessage[]): boolean {
  const last = messages.findLast((message) => message.role !== "system");
  if (last?.role !== "assistant") return last !== undefined;
  return !["stop", "length"].includes(last.stopReason) || last.content.some((part) => part.type === "toolCall");
}

/** Results for the calls of the last answer that have none: without one they show as running for the rest of the turn. */
export function cutOffResults(messages: readonly AgentMessage[]): EntryDraft[] {
  const at = messages.findLastIndex((message) => message.role === "assistant");
  const answer = messages[at];
  if (answer?.role !== "assistant") return [];
  const done = new Set(messages.slice(at).flatMap((message) => (message.role === "toolResult" ? [message.toolCallId] : [])));
  return answer.content.flatMap((part) => {
    if (part.type !== "toolCall" || done.has(part.id)) return [];
    const content = [{ type: "text" as const, text: CUT_OFF }];
    return [messageDraft({ role: "toolResult", toolCallId: part.id, toolName: part.name, content, details: {}, isError: true, timestamp: Date.now() })];
  });
}

/** What the model reads before it goes on, for the `time`th time in this turn. */
export function goOnNote(time: number): CustomMessage {
  const lines = [
    "[Gooko] Your process ended unexpectedly in the middle of this turn and was started again. Nobody stopped you: go on from where you were.",
    "What was running then was cut off and is not run again by itself. A tool call whose result says that it was cut off or aborted may have done all of its work, part of it or none, and something it started may still run. Before you repeat such a call, check what it did, above all when it commits, pushes, sends, deletes or pays. A subagent that was at work is gone: start a new one if you still need it.",
    ...(time > 1 ? [`This is the ${time}th time in this turn. If the same step came before it each time, do it another way.`] : []),
  ];
  return { role: "custom", customType: "gooko-go-on", content: lines.join("\n"), display: false, timestamp: Date.now() };
}
