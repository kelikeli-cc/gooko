// After a compaction, a coding session is told once where the original messages are. Its summary is Pi's and leaves
// details out without saying so. The messages are written out beside the session's own file, which is a database, and
// bash is there to search them: no tool is needed, which every request would carry. (Gooko and the assistants have
// recall_history, and their own summary says so: long-term-summary.ts.)
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";

export const HISTORY_HINT_MESSAGE = "gooko-history-hint";

const hint = (file: string) =>
  `[Gooko] This conversation was compacted: the summary above leaves details out. When you need one it does not have (an exact value or wording, what your person asked for, why something was decided), find it in the original messages before you guess, redo the work or ask your person again. They are all in ${file}, one JSON entry per line (\`message.role\`, \`message.content\`). The file is big and its lines can be very long: search it with a script that prints only what you need.`;

type BranchEntry = { readonly type: string; readonly customType?: unknown };

/** Whether the branch's latest compaction has no hint after it. Read from the branch, so it outlives the process. */
export function hintDue(branch: readonly BranchEntry[]): boolean {
  const latest = branch.findLast((entry) => entry.type === "compaction" || (entry.type === "custom_message" && entry.customType === HISTORY_HINT_MESSAGE));
  return latest?.type === "compaction";
}

/** Every message so far, a line each, without the bytes of its pictures. */
function writeHistory(file: string, branch: readonly SessionEntry[]): void {
  const lines = branch
    .filter((entry) => entry.type === "message")
    .map((entry) => JSON.stringify(entry, (_key, value) => (value?.type === "image" ? { type: "image" } : value)));
  writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600 });
}

export function hintAtHistory(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (_event, ctx) => {
    const branch = ctx.sessionManager.getBranch();
    const session = ctx.sessionManager.getSessionFile();
    if (!session || !hintDue(branch)) return undefined;
    const file = join(dirname(session), "history.jsonl");
    writeHistory(file, branch);
    return { message: { customType: HISTORY_HINT_MESSAGE, content: hint(file), display: false } };
  });
}
