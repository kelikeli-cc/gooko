// `wrap_up`: the line under a turn's last reply: what the person has to do
// next and one or two quick replies. It is called right before the closing message, which comes in a message of its own.
// It asks the server nothing: the call's arguments, stored with the message, are the data (src/shared/wrap-up.ts reads
// them back). The check is the server's own, so a call the bridge lets through is one the server shows.

import { defineTool, type ExtensionContext, type ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { WRAP_UP_MAX_COLUMNS, WRAP_UP_TOOL, wrapUpCheck } from "../src/shared/wrap-up.ts";
import type { JsonWrap } from "./host.ts";

type Entry = { readonly type?: string; readonly parentId?: string | null; readonly message?: { readonly role?: string; readonly content?: unknown } };

/** The blocks of the assistant message whose call runs now: the branch's last one (a message's tools all run before the next). */
function runningMessage(ctx: ExtensionContext): unknown {
  let entry = ctx.sessionManager.getLeafEntry() as Entry | undefined;
  for (let steps = 0; entry && steps < 16; steps += 1) {
    if (entry.type === "message" && entry.message?.role === "assistant") return entry.message.content;
    entry = entry.parentId ? (ctx.sessionManager.getEntry(entry.parentId) as Entry | undefined) : undefined;
  }
  return undefined;
}

/**
 * What the model is told once the line is set. The closing message comes after the call, in a message of its own: text
 * written before a tool call may come back only as a summary in a thinking block (Claude Opus 5.5's progress updates),
 * which the person never reads in full, while the model, given its full note back, believes they did.
 */
const CLOSING_NEXT =
  "Shown under your closing message. Write that message now: your answer to your person, in full, as the last thing you say this turn, with no tool call after it. " +
  "Text you wrote before a tool call may have reached them only as a short summary, so do not point back to it ('see above'); say again what they need. Do not repeat the to-do or the buttons.";

/** True for a result that ends the turn: no request of the model follows it, so nobody reads what is added to it. */
export function closedTurn({ toolName, details }: Pick<ToolResultEvent, "toolName" | "details">): boolean {
  const said = details as { ok?: boolean; next?: string } | undefined;
  return toolName === WRAP_UP_TOOL && said?.ok === true && said.next === undefined;
}

export function createWrapUpTool(json: JsonWrap) {
  return defineTool({
    name: WRAP_UP_TOOL,
    label: "Wrap up",
    // The model's own call: a script's calls are not in the message it would close.
    exposure: "model-only",
    description:
      "End a turn by saying what comes next for your person, shown as one quiet line under your closing message. When the work is done, call this alone, with no text before it in that message; then write your closing message, in full, as the last thing you say this turn, with no tool call after it. " +
      `\`todo\`: your person has to do something before you can go on (decide, review, try something, log in, merge): a short imperative label in their language, at most ${WRAP_UP_MAX_COLUMNS} columns, where a Chinese, Japanese or Korean character counts as 2 (e.g. "Check the screenshot"). Only for a move that is theirs: "Wait for Dana to decide" is not one (update_task's waiting_on says that), "Ask Dana to approve" is. It marks their task list as waiting on them and shows under your reply; do not restate your last sentence in it. ` +
      `\`replies\`: when there are one or two clear ways to go on, end your closing message with the question and give the answers here as buttons, at most ${WRAP_UP_MAX_COLUMNS} columns each, the one you recommend first (it is drawn as the main button); a tap sends its label as their message. With replies the chat shows only the buttons, not the todo line. ` +
      "Give either or both. Do not call it when you only answered or reported and nothing is needed from them, while you are still working, when the work waits on someone else or is blocked (a task session marks that with update_task), or in a turn where you used ask_user. " +
      "Never write the old hidden `<!--gooko:todo …-->` line.",
    parameters: Type.Object({
      todo: Type.Optional(
        Type.String({ description: `What your person has to do next, a short imperative (<= ${WRAP_UP_MAX_COLUMNS} columns; a CJK character counts as 2)` }),
      ),
      replies: Type.Optional(
        Type.Array(
          Type.Object({
            label: Type.String({ description: `Button text, sent as their message (<= ${WRAP_UP_MAX_COLUMNS} columns; a CJK character counts as 2)` }),
          }),
          {
            minItems: 1,
            maxItems: 2,
            description: "1–2 quick replies, recommended first",
          },
        ),
      ),
    }),
    async execute(id, _params, _signal, _onUpdate, ctx) {
      const checked = wrapUpCheck(runningMessage(ctx), id);
      if (!checked.ok) return json({ ok: false, error: checked.error });
      // Text written before the call is a text block the person has read: that was the closing message.
      if (checked.closes) return { ...json({ ok: true }), terminate: true };
      return json({ ok: true, next: CLOSING_NEXT });
    },
  });
}
