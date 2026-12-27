// The room between the parts of a conversation, on the real one: quiet lines over a reply, a reply with every kind of
// block, two messages in a row, one not sent yet, and the latest reply with its quick replies and buttons.
import * as stylex from "@stylexjs/stylex";
import { useMemo, useState } from "react";
import "streamdown/styles.css";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { colors, radii } from "@/theme/tokens.stylex";
import type { ProjectedEntry } from "../../../../src/protocol.ts";
import { toolStepOf } from "../../../../src/shared/tool-step.ts";
import { tallyEntries } from "../../../../src/shared/turn-tally.ts";
import { GookoClient } from "../client.ts";
import type { ConversationView } from "../clientTypes.ts";
import { Conversation } from "../views/Conversation.tsx";
import type { Section } from "./Foundations.tsx";

interface Words {
  readonly first: string;
  readonly second: string;
  readonly working: string;
  readonly answer: string;
  readonly thanks: string;
  readonly question: string;
  readonly replies: readonly [string, string];
  readonly sending: string;
}

const CODE = "```ts\nconst shift = row.top - top;\nif (Math.abs(shift) >= 0.5) box.scrollTop += shift;\n```";

const CHINESE: Words = {
  first: "帮我看一下列表为什么会跳",
  second: "加载更早的消息时最明显",
  working: "先看滚动这部分的代码。",
  answer: [
    "《滚动》那一节写得很清楚：Chromium 按整像素锚定，行高带小数时，正在读的几行会差一个像素；所以行高和边距都要是整数。",
    "「跟随」和「阅读」是两种状态，切换只看读的人有没有往上滚。",
    "- **跟随**：新内容把列表留在底部，图片得到尺寸、代码块变高时也一样，不需要读的人自己再滚一次，窗口窄的时候这一项会折行。\n- **阅读**：看着的那一行留在原处，上面加载多少都不动；离底部不到 80 px 时又回到跟随，这一项也会折行。\n- 两者之间没有第三种。",
    "### 改哪里\n\n> 先量，再改。",
    CODE,
    "| 情况 | 之前 | 之后 |\n| --- | --- | --- |\n| 向上加载 | 会跳 | 不动 |\n| 回合结束 | 会跳 | 不动 |",
    "改动只有这一处。",
  ].join("\n\n"),
  thanks: "好",
  question: "要现在提交，还是先跑一遍完整的测试？",
  replies: ["先跑测试", "直接提交"],
  sending: "先跑测试，过了再提交",
};

const ENGLISH: Words = {
  first: "Can you see why the list jumps?",
  second: "It is worst when older messages load.",
  working: "Reading the scrolling code first.",
  answer: [
    "Chromium anchors on whole pixels, so a fraction in a line height moves some of the lines being read by a pixel and leaves the others. Line heights and margins have to come out whole.",
    "There are two states, and only the reader scrolling up goes from one to the other.",
    "- **Following**: new content keeps the list at the bottom, also when a picture learns its size or a code block grows, so nobody has to scroll down again by hand.\n- **Reading**: the row being read stays where it is, whatever loads above it; within 80 px of the bottom it follows again, as it did before the reader left.\n- There is no third.",
    "### What to change\n\n> Measure first.",
    CODE,
    "| Case | Before | After |\n| --- | --- | --- |\n| Older page | jumps | holds |\n| Turn ends | jumps | holds |",
    "That is the only change.",
  ].join("\n\n"),
  thanks: "Good.",
  question: "Commit it now, or run all the tests first?",
  replies: ["Run the tests", "Commit it"],
  sending: "Run the tests, then commit",
};

function sample(words: Words): ConversationView {
  let seq = 0;
  const base = () => {
    seq += 1;
    return { seq, id: `sample-${seq}`, timestamp: Date.UTC(2026, 0, 5, 9, 0, seq * 13) };
  };
  const args = { command: "pnpm test:scroll" };
  const entries: ProjectedEntry[] = [
    { ...base(), kind: "user", text: words.first },
    { ...base(), kind: "user", text: words.second },
    { ...base(), kind: "compaction", summary: words.working },
    {
      ...base(),
      kind: "assistant",
      parts: [
        { type: "text", text: words.working },
        { type: "tool_call", callId: "sample", name: "bash", args, step: toolStepOf("bash", args) },
      ],
    },
    { ...base(), kind: "tool_result", callId: "sample", toolName: "bash", isError: false, output: "ok" },
    { ...base(), kind: "assistant", parts: [{ type: "text", text: words.answer }] },
    { ...base(), kind: "user", text: words.thanks },
    { ...base(), kind: "assistant", parts: [{ type: "text", text: words.question }] },
  ];
  return {
    loaded: true,
    entries: tallyEntries(entries).entries,
    total: entries.length,
    state: { running: true, streaming: false },
    draft: { parts: [], dock: { queue: [], handoff: [], notes: [], attention: [], notices: [], next: { callId: "sample", replies: words.replies } } },
    unsent: [],
    loadingHistory: false,
  };
}

/** Never connects: the conversation reads it, and nothing it sends goes anywhere. */
const client = new GookoClient();

function ConversationSample() {
  const [language, setLanguage] = useState<"zh" | "en">("zh");
  const [sending, setSending] = useState<"latest" | "sending">("latest");
  const words = language === "zh" ? CHINESE : ENGLISH;
  const view = useMemo(() => sample(words), [words]);
  const id = `sample-${language}`;
  return (
    <div {...stylex.props(styles.stack)}>
      <div {...stylex.props(styles.controls)}>
        <SegmentedControl
          size="sm"
          aria-label="Text"
          value={language}
          onChange={setLanguage}
          options={[
            { value: "zh", label: "Chinese" },
            { value: "en", label: "English" },
          ]}
        />
        <SegmentedControl
          size="sm"
          aria-label="At the end"
          value={sending}
          onChange={setSending}
          options={[
            { value: "latest", label: "Latest reply" },
            { value: "sending", label: "Message on its way" },
          ]}
        />
      </div>
      <div {...stylex.props(styles.window)}>
        <Conversation
          key={id}
          id={id}
          kind="assistant"
          view={view}
          client={client}
          sending={sending === "sending" ? [{ key: "sample", conversation: id, text: words.sending }] : undefined}
          onQuickReply={async () => true}
        />
      </div>
    </div>
  );
}

export const CONVERSATION_SECTIONS: readonly Section[] = [
  {
    title: "Conversation",
    note: "The real conversation on made-up messages, in its column of 680 px. Open the quiet lines and point at the messages: what stands between two parts is their parent’s to say (docs/design-system.md §4).",
    Body: ConversationSample,
  },
];

const styles = stylex.create({
  stack: { display: "grid", gap: 12 },
  controls: { display: "flex", flexWrap: "wrap", gap: 12 },
  window: {
    display: "flex",
    flexDirection: "column",
    height: 1100,
    borderWidth: 0.5,
    borderStyle: "solid",
    borderColor: colors.line,
    borderRadius: radii.md,
    overflow: "hidden",
  },
});
