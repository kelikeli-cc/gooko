// A made-up conversation for the scroll lab (scripts/scroll-lab.mjs): turns of an agent at work (thoughts, tool calls
// and their output, a Markdown answer with a list, a code block and a table, some of it in Chinese), built the same way every run.
import type { ProjectedEntry } from "../../../../src/protocol.ts";
import { toolStepOf } from "../../../../src/shared/tool-step.ts";
import { tallyEntries } from "../../../../src/shared/turn-tally.ts";

export interface LabConversation {
  /** Settled history the conversation opens with. */
  readonly history: ProjectedEntry[];
  /** Two turns to replay live: a message from the owner and everything the agent stores for it. */
  readonly turn: ProjectedEntry[];
  readonly turn2: ProjectedEntry[];
}

const TOOLS = [
  { name: "bash", args: (i: number) => ({ command: `pnpm test --filter acme/app -- case-${i}`, description: "Run the tests" }) },
  { name: "read", args: (i: number) => ({ path: `/Users/me/Code/app/src/feature-${i}.ts` }) },
  { name: "edit", args: (i: number) => ({ path: `/Users/me/Code/app/src/feature-${i}.ts`, oldText: "const a = 1;", newText: "const a = 2;" }) },
  { name: "grep", args: (i: number) => ({ pattern: `useFeature${i}`, path: "src" }) },
];

const THOUGHT =
  "Looking at how the list keeps its place while rows above it change. The measured height and the estimate differ, so the " +
  "offset moves by the difference; anchoring on a row instead of a pixel offset avoids that. Next: check the tests.";

function answer(i: number, long: boolean): string {
  const items = Array.from({ length: long ? 6 : 3 }, (_, k) => `- **Item ${i}.${k + 1}**: the row keeps its place while older pages load above it.`);
  const parts = [
    `## Summary ${i}`,
    "Here is what changed and why. The conversation now renders every loaded row, and the browser keeps the reader's place.",
    items.join("\n"),
    "```ts\nexport function keep(box: HTMLElement, row: HTMLElement, top: number): void {\n  const shift = row.getBoundingClientRect().top - top;\n  if (Math.abs(shift) >= 0.5) box.scrollTop += shift;\n}\n```",
    "| Case | Before | After |\n| --- | --- | --- |\n| Prepend | moved | kept |\n| Settle | moved | kept |\n| Resize | kept | kept |",
  ];
  // Chinese wraps, spaces and trims its punctuation by rules of its own.
  if (i % 4 === 1)
    parts.push(
      "《滚动》一节：正在读的那一行保持不动，更早的消息在 Chromium 里从上面加载。「跟随」和「阅读」是两种状态，（见上文）切换时不会跳。",
      "- **跟随**：新内容把列表留在底部，图片得到尺寸、代码块变高时也一样，不需要读的人自己再滚一次，这一项会折成两行。\n- 「阅读」：看着的那一行留在原处。",
      "> 「先量，再改。」",
    );
  if (long)
    parts.push(
      "---\n\n##### In short",
      "It holds.",
      "One more note: the jump to a message glides there and aims again each frame, so a page loading meanwhile cannot throw it off.",
    );
  return parts.join("\n\n");
}

class Builder {
  seq = 1;
  t = Date.UTC(2026, 0, 5, 9, 0, 0);
  readonly out: ProjectedEntry[] = [];
  #base() {
    this.t += 4000;
    const seq = this.seq++;
    return { seq, id: `lab-${seq}`, timestamp: this.t };
  }
  user(text: string): void {
    this.out.push({ ...this.#base(), kind: "user", text });
  }
  /** A turn: `tools` rounds of a thought and a call with its output, then a thought and the answer. */
  turn(i: number, tools: number, long = false): void {
    for (let k = 0; k < tools; k++) {
      const tool = TOOLS[(i + k) % TOOLS.length]!;
      const callId = `call-${this.seq}-${k}`;
      this.out.push({
        ...this.#base(),
        kind: "assistant",
        parts: [
          { type: "thinking", text: THOUGHT.slice(0, 120 + ((i * 37 + k * 53) % 90)) },
          { type: "tool_call", callId, name: tool.name, args: tool.args(i * 10 + k), step: toolStepOf(tool.name, tool.args(i * 10 + k)) },
        ],
      });
      this.out.push({
        ...this.#base(),
        kind: "tool_result",
        callId,
        toolName: tool.name,
        isError: false,
        output: Array.from({ length: 3 + ((i + k) % 5) }, (_, n) => `line ${n + 1}: ok ${tool.name} ${i}.${k}`).join("\n"),
      });
    }
    this.out.push({
      ...this.#base(),
      kind: "assistant",
      parts: [
        { type: "thinking", text: THOUGHT },
        { type: "text", text: answer(i, long) },
      ],
    });
  }
  /** What was built since the last take, each entry with its turn's time as the server sends it. */
  take(): ProjectedEntry[] {
    return tallyEntries(this.out.splice(0)).entries;
  }
}

/** `turns` settled turns of history (mixed: some answer directly, some after up to five tool calls), then two live ones. */
export function labConversation(turns = 24): LabConversation {
  const b = new Builder();
  for (let i = 0; i < turns; i++) {
    b.user(i % 3 === 0 ? `Can you check case ${i}? It still moves when older messages load.` : `Next, look at item ${i} and tell me what you find.`);
    b.turn(i, i % 4 === 0 ? 0 : 1 + (i % 5), i % 5 === 2);
  }
  const history = b.take();
  b.user("Please go through the open cases and fix what you can.");
  b.turn(turns, 4, true);
  const turn = b.take();
  b.user("Good. Now close the ones that are done.");
  b.turn(turns + 1, 6);
  const turn2 = b.take();
  return { history, turn, turn2 };
}
