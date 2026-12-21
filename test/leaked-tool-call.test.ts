import assert from "node:assert/strict";
import { test } from "node:test";
import { projectEntry } from "../src/entry-projection.ts";
import { formatSettledOutcome, lastAssistantFromEntries } from "../src/gooko/helpers.ts";
import { findLeakedToolCall, LEAKED_TOOL_CALL_ERROR, leakedToolCallName, stripLeakedToolCalls } from "../src/shared/leaked-tool-call.ts";

const tools = new Set(["ask_user", "bash"]);
const isTool = (name: string) => tools.has(name);
const call = (name: string) => `<invoke name="${name}">\n<parameter name="questions">[{"question":"Q?"}]</parameter>\n</invoke>`;

test("a whole call of a known tool written as text is found; a half-written one is not yet", () => {
  // The 2026-12-03 reply: prose, then the same ask_user call over and over.
  assert.equal(findLeakedToolCall(`三种做法如下。\n\n${call("ask_user")}\n]\n${call("ask_user")}`, isTool), "ask_user");
  assert.equal(findLeakedToolCall(`三种做法如下。\n\n<invoke name="ask_user">\n<parameter name="questions">[{"q`, isTool), undefined);
  assert.equal(findLeakedToolCall(call("bash").replaceAll("invoke", "antml:invoke"), isTool), "bash");
});

test("the format shown as code, an unknown name, or plain talk about it is not a leaked call", () => {
  assert.equal(findLeakedToolCall(`Claude writes it like this:\n\n\`\`\`xml\n${call("ask_user")}\n\`\`\``, isTool), undefined);
  // A code block still streaming in has no closing fence yet.
  assert.equal(findLeakedToolCall(`Example:\n\`\`\`\n${call("bash")}`, isTool), undefined);
  assert.equal(findLeakedToolCall('Inline: `<invoke name="bash"></invoke>` is the shape.', isTool), undefined);
  assert.equal(findLeakedToolCall(call("AskUserQuestion"), isTool), undefined);
  assert.equal(findLeakedToolCall("模型把调用写成了 <invoke name= 开头的文字", isTool), undefined);
});

test("a stopped reply names its tool, and what reads it back gets the prose without the calls", () => {
  const errorMessage = `${LEAKED_TOOL_CALL_ERROR} ask_user`;
  assert.equal(leakedToolCallName(errorMessage), "ask_user");
  assert.equal(leakedToolCallName("This operation was aborted"), undefined);
  assert.equal(stripLeakedToolCalls(`选哪个？\n\n${call("ask_user")}\n\n\n${call("ask_user")}`), "选哪个？");

  const entry = {
    type: "message",
    message: { role: "assistant", stopReason: "aborted", errorMessage, content: [{ type: "text", text: `选哪个？\n\n${call("ask_user")}` }] },
  };
  const last = lastAssistantFromEntries([{ seq: 2, entry }], 1);
  assert.deepEqual(last, { text: "选哪个？", aborted: true, error: undefined, leakedToolCall: "ask_user" });
  const outcome = formatSettledOutcome({ aborted: true, last, pendingQuestions: [], normalLabel: "停下了" });
  assert.match(outcome.outcome, /ask_user.*as text/);
  assert.equal(outcome.urgent, true);
  assert.doesNotMatch(outcome.reply, /invoke/);

  const projectedAborted = projectEntry({ seq: 2, entryId: "a1", entry }, { longTerm: false });
  assert.equal(projectedAborted.kind, "assistant");
  assert.deepEqual(projectedAborted.stop, { kind: "aborted", leakedToolCall: "ask_user" });
  // Stopped just as the reply ended on its own: still said why.
  const projectedStop = projectEntry(
    {
      seq: 3,
      entryId: "a2",
      entry: { type: "message", message: { role: "assistant", stopReason: "stop", errorMessage, content: [{ type: "text", text: "ok" }] } },
    },
    { longTerm: false },
  );
  assert.equal(projectedStop.kind, "assistant");
  assert.deepEqual(projectedStop.stop, { kind: "aborted", leakedToolCall: "ask_user" });
});

test("a call is found by where it opens, whatever fence lines it or the reply before it holds", () => {
  const fence = "```";
  const bash = (command: string) => `<invoke name="bash">\n<parameter name="command">${command}</parameter>\n</invoke>`;
  // A heredoc writing Markdown holds one fence line: the call's own body, not a block around what follows.
  const heredoc = bash(`cat >> NOTES.md <<'EOF'\n${fence}\nEOF`);
  assert.equal(findLeakedToolCall(`Adding the note.\n\n${heredoc}`, isTool), "bash");
  // So does a call of a tool this conversation does not have, written before one it has.
  assert.equal(findLeakedToolCall(`${heredoc.replace("bash", "shell")}\n\n${bash("ls")}`, isTool), "bash");
  // A fence never closed, then the same call again and again: the loop the extension stops.
  const unclosed = `Here is the diff:\n${fence}diff\n- a\n+ b\n\nNow applying.\n\n${bash("ls")}`;
  assert.equal(findLeakedToolCall(`${unclosed}\n\n${bash("ls")}\n\n${bash("ls")}`, isTool), "bash");
  // Once or twice, or different calls, in a block still open is a code block still streaming in; a closed block is code.
  assert.equal(findLeakedToolCall(unclosed, isTool), undefined);
  assert.equal(findLeakedToolCall(`${unclosed}\n\n${bash("ls")}`, isTool), undefined);
  assert.equal(findLeakedToolCall(`Example:\n${fence}xml\n${bash("ls")}\n${bash("pwd")}`, isTool), undefined);
  assert.equal(findLeakedToolCall(`Example:\n${fence}xml\n${bash("ls")}\n${bash("ls")}\n${bash("ls")}\n${fence}\nThat is all.`, isTool), undefined);
  assert.equal(findLeakedToolCall(`Run \`${bash("ls").split("\n")[0]}\` and the rest:\n</invoke>`, isTool), undefined);
});
