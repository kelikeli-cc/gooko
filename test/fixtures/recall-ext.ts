// Gives a real `pi --mode rpc` the long-term memory extension's per-turn recall (extensions/long-term-memory.ts) with a
// stand-in for the server's `memory_recall`: each recall is logged with what it was told to exclude and the process
// that asked, in the session's working directory, and attaches the passage named in the prompt (`[RECALL key]`).
// test/e2e/recall-resume.test.ts.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { setupLongTermMemory } from "../../extensions/long-term-memory.ts";

export const RECALL_LOG = ".e2e-recall.jsonl";

export default function recallExtension(pi: ExtensionAPI): void {
  setupLongTermMemory(
    pi,
    async <T>(ctx: { cwd: string }, method: string, payload: unknown): Promise<T | undefined> => {
      if (method !== "memory_recall") return undefined;
      const { text, exclude } = payload as { text: string; exclude: string[] };
      appendFileSync(join(ctx.cwd, RECALL_LOG), `${JSON.stringify({ pid: process.pid, exclude })}\n`);
      const key = /\[RECALL ([\w-]+)\]/.exec(text)?.[1];
      if (!key || exclude.includes(key)) return { keys: [] } as T;
      return { text: `Related memory\n1. memory/e2e.md:1 — ${key}`, keys: [key] } as T;
    },
    (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }], details: value }),
  );
}
