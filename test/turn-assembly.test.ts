// How one assistant turn is put together from its stored entries, their tool results and what streams now: the cases
// every app must agree on, typed against src/protocol.ts and kept in test/fixtures/turn-assembly.json.
// Each case names the rule it pins; `turn` is what the turn comes to, in
// words no app owns: segments (process steps with their state and time, the answer's text), how it stopped, its to-do
// line, the tool pictures left to show, the questions asked as cards, what it kept for good, how long it took.
//
// What depends only on the entries before one comes in with the input, worked out by the server: how long a tool call
// and a message's thinking took, what a maintenance call changed (its receipt), and what the turn has come to at each
// entry (src/shared/turn-tally.ts: its time, its receipts joined, the calls a stop broke off). An app shows them as given.
//
// Not in `turn`, on purpose: folding, keys, wording.
//
// Not here yet, because the apps have not settled it: a turn at the end of a history window, where a call's result may
// simply not be loaded.
//
// The desktop app's assembly (apps/desktop/src/turnAssembly.ts) is run over every case here; the iOS app's
// (apps/ios/Gooko/Store/MessageParser.swift) runs the same file in apps/ios/GookoTests/TurnAssemblyTests.swift.
//
// After changing a case: GOOKO_UPDATE_FIXTURES=1 node --test test/turn-assembly.test.ts
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { assembleTurnBase, mergeTurnDraft, runningToolsOf, type TurnSegment, turnStopNote, visibleTurnSegments } from "../apps/desktop/src/turnAssembly.ts";
import type { AnswerItem, AssistantPart, DraftToolCall, FileObject, LiveDraft, PendingDecisionQuestion, ProjectedEntry } from "../src/protocol.ts";
import { receiptOf, type ToolReceipt } from "../src/shared/receipts.ts";
import { thinkingDurationMs, thoughtShare, toolDurationMs } from "../src/shared/step-time.ts";
import { toolStepOf } from "../src/shared/tool-step.ts";
import { tallyEntries } from "../src/shared/turn-tally.ts";

const FIXTURE = new URL("./fixtures/turn-assembly.json", import.meta.url);

type AssistantEntry = Extract<ProjectedEntry, { readonly kind: "assistant" }>;
type ToolResultEntry = Extract<ProjectedEntry, { readonly kind: "tool_result" }>;

type TurnStep =
  | { readonly kind: "thinking"; readonly text: string; readonly durationMs?: number }
  | {
      readonly kind: "tool";
      readonly id: string;
      readonly status: "running" | "success" | "error";
      /** Broken off by a stop or a cut-off, not a failure of its own. */
      readonly interrupted?: true;
      readonly durationMs?: number;
    };

interface Turn {
  readonly segments: readonly ({ readonly kind: "process"; readonly steps: readonly TurnStep[] } | { readonly kind: "text"; readonly text: string })[];
  readonly stop?: "aborted" | "length" | "error" | "cut";
  readonly todo?: string;
  /** Ids of the tool pictures shown with the turn, in order: none twice, none the answer embeds itself. */
  readonly images?: readonly string[];
  /** Call ids of the `ask_user` calls shown as cards instead of steps. */
  readonly asks?: readonly string[];
  /** What those cards got while the turn waited on them, in order: drawn as the turn's decision receipt. */
  readonly answers?: readonly AnswerItem[];
  /** What the turn changed for good, one receipt for each thing changed. */
  readonly receipts?: readonly ToolReceipt[];
  readonly durationMs?: number;
}

interface TurnCase {
  readonly name: string;
  /** What must hold, in a sentence. */
  readonly rule: string;
  readonly input: {
    /** The turn's assistant entries and the results of their tool calls, in stored order. */
    readonly entries: readonly (AssistantEntry | ToolResultEntry)[];
    /** The conversation streams this turn now. */
    readonly streaming: boolean;
    /** What streams now (`LiveDraft.parts`). */
    readonly draft?: Pick<LiveDraft, "parts">;
  };
  readonly turn: Turn;
}

/** A case as written here: the entries before the server counts their turn, and when what the turn answers was stored. */
type WrittenCase = Omit<TurnCase, "input"> & { readonly input: TurnCase["input"] & { readonly triggerAt?: number } };

/** The case with its entries as the server sends them, in the order it stored them. */
function counted({ name, rule, input: { triggerAt, entries, ...input }, turn }: WrittenCase): TurnCase {
  const asked: ProjectedEntry[] = triggerAt === undefined ? [] : [{ seq: 0, id: "asked", timestamp: triggerAt, kind: "user", text: "Go." }];
  const stored = entries.map((entry, index) => ({ ...entry, seq: entries[0]!.seq + index }));
  const sent = tallyEntries([...asked, ...stored]).entries;
  return {
    name,
    rule,
    input: { entries: sent.filter((entry): entry is AssistantEntry | ToolResultEntry => entry.kind === "assistant" || entry.kind === "tool_result"), ...input },
    turn,
  };
}

const T = 1_765_000_000_000;
const DAY = 86_400_000;

let seq = 0;
const assistant = (at: number, parts: readonly AssistantPart[], extra: Partial<Omit<AssistantEntry, "kind" | "parts">> = {}): AssistantEntry => {
  seq += 1;
  return { seq, id: `a${seq}`, timestamp: at, kind: "assistant", parts, ...extra };
};
const result = (at: number, callId: string, extra: Partial<Omit<ToolResultEntry, "kind" | "callId">> = {}): ToolResultEntry => {
  seq += 1;
  return { seq, id: `r${seq}`, timestamp: at, kind: "tool_result", callId, isError: false, ...extra };
};
const thinking = (text: string): AssistantPart => ({ type: "thinking", text });
const text = (value: string): AssistantPart => ({ type: "text", text: value });
const call = (callId: string, name = "bash", args: unknown = { command: "pnpm test" }): AssistantPart => ({
  type: "tool_call",
  callId,
  name,
  args,
  step: toolStepOf(name, args),
});

/** A tool running now, as the draft holds it. */
const running = (callId: string, startedAt: number, name: string, args: unknown, tail?: string): DraftToolCall => ({
  type: "tool_call",
  callId,
  name,
  args,
  step: toolStepOf(name, args),
  startedAt,
  ...(tail ? { tail } : {}),
});

/** A maintenance call and its result as the server sends them: the result carries the call's receipt. */
const kept = (at: number, callId: string, name: string, args: unknown, output = "ok"): { readonly call: AssistantPart; readonly result: ToolResultEntry } => {
  const receipt = receiptOf(name, args, { text: output });
  return { call: call(callId, name, args), result: result(at, callId, { toolName: name, durationMs: 20, output, ...(receipt ? { receipt } : {}) }) };
};

const picture = (letter: string, name: string, sourcePath?: string): FileObject => ({
  id: letter.repeat(64),
  name,
  mediaType: "image/png",
  size: 1024,
  width: 640,
  height: 480,
  ...(sourcePath ? { sourcePath } : {}),
});
const shotA = picture("a", "login.png", "/Users/me/Code/app/shots/login.png");
const shotB = picture("b", "home.png", "/Users/me/Code/app/shots/home.png");
const report: FileObject = { id: "c".repeat(64), name: "report.pdf", mediaType: "application/pdf", size: 4096 };

const question: PendingDecisionQuestion = {
  id: "ask-1:0",
  callId: "ask-1",
  index: 0,
  header: "Deploy",
  question: "Deploy to staging now?",
  kind: "decision",
  multiSelect: false,
  options: [
    { id: "yes", title: "Deploy", recommended: true },
    { id: "no", title: "Wait", recommended: false },
  ],
};

const written: readonly WrittenCase[] = [
  {
    name: "an answer",
    rule: "A reply with no steps is one text segment; it took from the message it answers to its own.",
    input: { streaming: false, triggerAt: T, entries: [assistant(T + 3000, [text("Done.")])] },
    turn: { segments: [{ kind: "text", text: "Done." }], durationMs: 3000 },
  },
  {
    name: "a thought, a tool, an answer",
    rule: "Steps before an answer are one process segment in order; a tool with a result that is not an error succeeded, in the time the server measured.",
    input: {
      streaming: false,
      triggerAt: T,
      entries: [
        assistant(T + 2000, [thinking("Check the tests first."), call("c1")], { expectingTools: true }),
        result(T + 6500, "c1", { toolName: "bash", durationMs: 4200, output: "ok 12 - login" }),
        assistant(T + 8000, [text("All green.")]),
      ],
    },
    turn: {
      segments: [
        {
          kind: "process",
          steps: [
            { kind: "thinking", text: "Check the tests first." },
            { kind: "tool", id: "c1", status: "success", durationMs: 4200 },
          ],
        },
        { kind: "text", text: "All green." },
      ],
      durationMs: 8000,
    },
  },
  {
    name: "text that follows text",
    rule: "Text with no step between is one segment, its pieces joined by a blank line (each a paragraph), within a message and across messages; a blank thought is no step.",
    input: {
      streaming: false,
      entries: [assistant(T, [text("First."), thinking("  "), text("Second.")]), assistant(T + 400, [text("Third.")])],
    },
    turn: { segments: [{ kind: "text", text: "First.\n\nSecond.\n\nThird." }] },
  },
  {
    name: "steps on both sides of a narration",
    rule: "Text between steps splits them: the steps before it and the steps after it are separate process segments.",
    input: {
      streaming: false,
      entries: [
        assistant(T, [call("c1", "read", { path: "README.md" })], { expectingTools: true }),
        result(T + 300, "c1", { toolName: "read", durationMs: 12 }),
        assistant(T + 900, [text("The README is out of date."), call("c2", "edit", { path: "README.md" })], { expectingTools: true }),
        result(T + 1300, "c2", { toolName: "edit", durationMs: 30 }),
        assistant(T + 2500, [text("Updated.")]),
      ],
    },
    turn: {
      segments: [
        { kind: "process", steps: [{ kind: "tool", id: "c1", status: "success", durationMs: 12 }] },
        { kind: "text", text: "The README is out of date." },
        { kind: "process", steps: [{ kind: "tool", id: "c2", status: "success", durationMs: 30 }] },
        { kind: "text", text: "Updated." },
      ],
      durationMs: 2500,
    },
  },
  {
    name: "how long a tool took",
    rule: "The time its result carries, as given (0 counts): the server has worked it out. A result without one has none, whatever the stored times say.",
    input: {
      streaming: false,
      entries: [
        assistant(T + 1000, [call("measured"), call("zero"), call("worked-out"), call("untimed")], { expectingTools: true }),
        result(T + 9000, "measured", { durationMs: 4200 }),
        result(T + 9000, "zero", { durationMs: 0 }),
        result(T + 3500, "worked-out", { durationMs: 2500 }),
        result(T + 3500, "untimed"),
      ],
    },
    turn: {
      segments: [
        {
          kind: "process",
          steps: [
            { kind: "tool", id: "measured", status: "success", durationMs: 4200 },
            { kind: "tool", id: "zero", status: "success", durationMs: 0 },
            { kind: "tool", id: "worked-out", status: "success", durationMs: 2500 },
            { kind: "tool", id: "untimed", status: "success" },
          ],
        },
      ],
      durationMs: 8000,
    },
  },
  {
    name: "how long a thought took",
    rule: "A message's thinking time is its first thought's, as given; its later thoughts, and the thoughts of a message that carries none, have no time.",
    input: {
      streaming: false,
      triggerAt: T,
      entries: [
        assistant(T + 3000, [thinking("Look at the config."), thinking("Then the tests."), call("c1", "read", { path: "vite.config.ts" })], {
          expectingTools: true,
          thinkingMs: 2400,
        }),
        result(T + 3200, "c1", { toolName: "read", durationMs: 15 }),
        assistant(T + 3300, [thinking("Nothing to change."), text("The config is fine.")]),
      ],
    },
    turn: {
      segments: [
        {
          kind: "process",
          steps: [
            { kind: "thinking", text: "Look at the config.", durationMs: 2400 },
            { kind: "thinking", text: "Then the tests." },
            { kind: "tool", id: "c1", status: "success", durationMs: 15 },
            { kind: "thinking", text: "Nothing to change." },
          ],
        },
        { kind: "text", text: "The config is fine." },
      ],
      durationMs: 3300,
    },
  },
  {
    name: "a tool that failed",
    rule: "A result marked an error is a failure of its own, not an interruption; the turn goes on.",
    input: {
      streaming: false,
      entries: [
        assistant(T, [call("c1")], { expectingTools: true }),
        result(T + 800, "c1", { isError: true, durationMs: 700, output: "exit 1" }),
        assistant(T + 2000, [text("The tests fail on login.")]),
      ],
    },
    turn: {
      segments: [
        { kind: "process", steps: [{ kind: "tool", id: "c1", status: "error", durationMs: 700 }] },
        { kind: "text", text: "The tests fail on login." },
      ],
      durationMs: 2000,
    },
  },
  {
    name: "a call whose tool runs now",
    rule: "A stored call with no result yet is running while its turn streams, whether or not the draft lists it; it is shown once; a streaming turn has no duration and no cut-off.",
    input: {
      streaming: true,
      triggerAt: T,
      entries: [assistant(T + 1000, [call("c1"), call("c2", "read", { path: "a.ts" })], { expectingTools: true })],
      draft: { parts: [running("c1", T + 1100, "bash", { command: "pnpm test" }, "ok 3 - pairing")] },
    },
    turn: {
      segments: [
        {
          kind: "process",
          steps: [
            { kind: "tool", id: "c1", status: "running" },
            { kind: "tool", id: "c2", status: "running" },
          ],
        },
      ],
    },
  },
  {
    name: "cut off",
    rule: "The last message waits for tool results that never came and nothing streams: the turn was cut off, and the calls left without a result were interrupted, not failed.",
    input: {
      streaming: false,
      entries: [
        assistant(T, [thinking("Run both."), call("c1"), call("c2")], { expectingTools: true }),
        result(T + 900, "c1", { durationMs: 850, output: "ok" }),
      ],
    },
    turn: {
      segments: [
        {
          kind: "process",
          steps: [
            { kind: "thinking", text: "Run both." },
            { kind: "tool", id: "c1", status: "success", durationMs: 850 },
            { kind: "tool", id: "c2", status: "error", interrupted: true },
          ],
        },
      ],
      stop: "cut",
    },
  },
  {
    name: "stopped during the tools",
    rule: "A stop comes as one more, empty message: the turn is aborted; of the calls before it, the one the stop ended, the ones left without a result and the last one were interrupted, and an earlier one that failed with output failed on its own.",
    input: {
      streaming: false,
      entries: [
        assistant(T, [call("failed"), call("stopped"), call("never-ran")], { expectingTools: true }),
        result(T + 500, "failed", { isError: true, durationMs: 400, output: "exit 2" }),
        result(T + 2000, "stopped", { isError: true, aborted: true, durationMs: 1900 }),
        assistant(T + 2100, [], { stop: { kind: "aborted" } }),
      ],
    },
    turn: {
      segments: [
        {
          kind: "process",
          steps: [
            { kind: "tool", id: "failed", status: "error", durationMs: 400 },
            { kind: "tool", id: "stopped", status: "error", interrupted: true, durationMs: 1900 },
            { kind: "tool", id: "never-ran", status: "error", interrupted: true },
          ],
        },
      ],
      stop: "aborted",
      durationMs: 2100,
    },
  },
  {
    name: "stopped as its last tool failed",
    rule: "Under a stop, the last call was the one running when it came, and a call that failed without a word was broken off too: both were interrupted, whatever their result says; a call before the last that failed with output failed on its own.",
    input: {
      streaming: false,
      entries: [
        assistant(T, [call("quiet"), call("loud"), call("last")], { expectingTools: true }),
        result(T + 300, "quiet", { isError: true, durationMs: 250 }),
        result(T + 600, "loud", { isError: true, durationMs: 500, output: "exit 1" }),
        result(T + 2000, "last", { isError: true, durationMs: 1900, output: "Terminated" }),
        assistant(T + 2100, [], { stop: { kind: "aborted" } }),
      ],
    },
    turn: {
      segments: [
        {
          kind: "process",
          steps: [
            { kind: "tool", id: "quiet", status: "error", interrupted: true, durationMs: 250 },
            { kind: "tool", id: "loud", status: "error", durationMs: 500 },
            { kind: "tool", id: "last", status: "error", interrupted: true, durationMs: 1900 },
          ],
        },
      ],
      stop: "aborted",
      durationMs: 2100,
    },
  },
  {
    name: "an answer that ran out of room",
    rule: "The stop of the turn is its last message's: length here, with the text it got to.",
    input: { streaming: false, entries: [assistant(T, [text("The first half of")], { stop: { kind: "length" } })] },
    turn: { segments: [{ kind: "text", text: "The first half of" }], stop: "length" },
  },
  {
    name: "a model error after a clean message",
    rule: "An earlier message's clean end does not hide the error the turn ended on.",
    input: {
      streaming: false,
      entries: [
        assistant(T, [call("c1")], { expectingTools: true }),
        result(T + 400, "c1", { durationMs: 300 }),
        assistant(T + 900, [], { stop: { kind: "error", errorKind: "overloaded", message: "The model is overloaded", raw: "529 overloaded_error" } }),
      ],
    },
    turn: { segments: [{ kind: "process", steps: [{ kind: "tool", id: "c1", status: "success", durationMs: 300 }] }], stop: "error" },
  },
  {
    name: "a to-do line the turn moved past",
    rule: "The to-do line is the last message's: a message after it without one clears it.",
    input: {
      streaming: false,
      entries: [
        assistant(T, [text("Half way."), call("c1")], { todo: "Review the PR", expectingTools: true }),
        result(T + 600, "c1", { durationMs: 500 }),
        assistant(T + 1500, [text("Merged it myself.")]),
      ],
    },
    turn: {
      segments: [
        { kind: "text", text: "Half way." },
        { kind: "process", steps: [{ kind: "tool", id: "c1", status: "success", durationMs: 500 }] },
        { kind: "text", text: "Merged it myself." },
      ],
      durationMs: 1500,
    },
  },
  {
    name: "a to-do line the turn ended on",
    rule: "The last message's to-do line is the turn's.",
    input: {
      streaming: false,
      entries: [
        assistant(T, [call("c1")], { expectingTools: true }),
        result(T + 600, "c1", { durationMs: 500 }),
        assistant(T + 1500, [text("The PR is up.")], { todo: "Review the PR" }),
      ],
    },
    turn: {
      segments: [
        { kind: "process", steps: [{ kind: "tool", id: "c1", status: "success", durationMs: 500 }] },
        { kind: "text", text: "The PR is up." },
      ],
      todo: "Review the PR",
      durationMs: 1500,
    },
  },
  {
    name: "a to-do line before a stop",
    rule: "A stop's empty message is the last message too: the line before it is gone.",
    input: {
      streaming: false,
      entries: [
        assistant(T, [text("Starting the deploy."), call("c1")], { todo: "Watch the deploy", expectingTools: true }),
        assistant(T + 700, [], { stop: { kind: "aborted" } }),
      ],
    },
    turn: {
      segments: [
        { kind: "text", text: "Starting the deploy." },
        { kind: "process", steps: [{ kind: "tool", id: "c1", status: "error", interrupted: true }] },
      ],
      stop: "aborted",
    },
  },
  {
    name: "pictures from tools",
    rule: "A tool's pictures are shown once each, in order, but not the one the answer embeds itself (by file id); files that are no pictures are never among them.",
    input: {
      streaming: false,
      entries: [
        assistant(T, [call("c1", "computer", { action: "screenshot" }), call("c2", "computer", { action: "screenshot" })], { expectingTools: true }),
        result(T + 500, "c1", {
          durationMs: 400,
          files: [
            { file: shotA, source: "path" },
            { file: shotB, source: "path" },
            { file: report, source: "path" },
          ],
        }),
        result(T + 900, "c2", { durationMs: 300, files: [{ file: shotB, source: "path" }] }),
        assistant(T + 2000, [text(`Here is the login page:\n\n![login](gooko://files/${shotA.id})`)], {
          files: { [shotA.id]: shotA },
          embeddedFileIds: [shotA.id],
        }),
      ],
    },
    turn: {
      segments: [
        {
          kind: "process",
          steps: [
            { kind: "tool", id: "c1", status: "success", durationMs: 400 },
            { kind: "tool", id: "c2", status: "success", durationMs: 300 },
          ],
        },
        { kind: "text", text: `Here is the login page:\n\n![login](gooko://files/${shotA.id})` },
      ],
      images: [shotB.id],
      durationMs: 2000,
    },
  },
  {
    name: "a picture the model read",
    rule: "A picture a tool read inline is also hidden when the answer embeds a file from the same path, whatever its id.",
    input: {
      streaming: false,
      entries: [
        assistant(T, [call("c1", "read", { path: "/Users/me/Code/app/shots/login.png" })], { expectingTools: true }),
        result(T + 200, "c1", { durationMs: 150, files: [{ file: picture("d", "login.png"), source: "inline" }] }),
        assistant(T + 1200, [text(`![login](gooko://files/${shotA.id})`)], { files: { [shotA.id]: shotA }, embeddedFileIds: [shotA.id] }),
      ],
    },
    turn: {
      segments: [
        { kind: "process", steps: [{ kind: "tool", id: "c1", status: "success", durationMs: 150 }] },
        { kind: "text", text: `![login](gooko://files/${shotA.id})` },
      ],
      durationMs: 1200,
    },
  },
  {
    name: "a question asked as a card",
    rule: "An ask_user call that carries its questions is a card, not a step; one whose result is an error is a failed step.",
    input: {
      streaming: false,
      entries: [
        assistant(T, [call("ask-0", "ask_user", { questions: [] })], { expectingTools: true }),
        result(T + 100, "ask-0", { isError: true, toolName: "ask_user", durationMs: 5, output: "questions is required" }),
        assistant(
          T + 900,
          [
            text("One thing first."),
            { type: "tool_call", callId: "ask-1", name: "ask_user", args: {}, step: toolStepOf("ask_user", {}), questions: [question] },
          ],
          {
            expectingTools: true,
          },
        ),
        result(T + 950, "ask-1", { toolName: "ask_user", durationMs: 3 }),
      ],
    },
    turn: {
      segments: [
        { kind: "process", steps: [{ kind: "tool", id: "ask-0", status: "error", durationMs: 5 }] },
        { kind: "text", text: "One thing first." },
      ],
      asks: ["ask-1"],
    },
  },
  {
    name: "what streams now, after what is stored",
    rule: "The draft's parts follow the stored ones in their own order: a thought joins the steps after the last stored text, text opens a new text segment, and a running tool the stored entries do not hold yet is a step where it stands.",
    input: {
      streaming: true,
      triggerAt: T,
      entries: [assistant(T + 1000, [thinking("Tests first."), call("c1")], { expectingTools: true }), result(T + 3000, "c1", { durationMs: 1800 })],
      draft: {
        parts: [
          { type: "thinking", text: "Now the docs.", done: true },
          { type: "text", text: "Tests pass. Updating" },
          running("c2", T + 5000, "read", { path: "docs/install.md" }),
          running("c3", T + 5200, "edit", { path: "docs/install.md" }),
        ],
      },
    },
    turn: {
      segments: [
        {
          kind: "process",
          steps: [
            { kind: "thinking", text: "Tests first." },
            { kind: "tool", id: "c1", status: "success", durationMs: 1800 },
            { kind: "thinking", text: "Now the docs." },
          ],
        },
        { kind: "text", text: "Tests pass. Updating" },
        {
          kind: "process",
          steps: [
            { kind: "tool", id: "c2", status: "running" },
            { kind: "tool", id: "c3", status: "running" },
          ],
        },
      ],
    },
  },
  {
    name: "an answer streaming after stored text",
    rule: "Streamed text that follows stored text with no step between continues that segment as a new paragraph.",
    input: {
      streaming: true,
      entries: [assistant(T, [text("So far:")])],
      draft: { parts: [{ type: "text", text: "the login works" }] },
    },
    turn: { segments: [{ kind: "text", text: "So far:\n\nthe login works" }] },
  },
  {
    name: "a blank line streaming between two rounds of tools",
    rule: "Text or a thought that is blank so far is nothing to show while it streams, as once it is stored: the steps before it stay open and no empty piece of answer starts.",
    input: {
      streaming: true,
      entries: [assistant(T, [call("c1")], { expectingTools: true }), result(T + 1800, "c1", { durationMs: 1800 })],
      draft: {
        parts: [{ type: "thinking", text: " " }, { type: "text", text: "\n\n" }, running("c2", T + 2000, "read", { path: "docs/install.md" })],
      },
    },
    turn: {
      segments: [
        {
          kind: "process",
          steps: [
            { kind: "tool", id: "c1", status: "success", durationMs: 1800 },
            { kind: "tool", id: "c2", status: "running" },
          ],
        },
      ],
    },
  },
  {
    name: "a tool still running when the next thought streams",
    rule: "A running tool the stored entries do not hold yet that started before what streams now stays before it: the draft's order is the order things happened in.",
    input: {
      streaming: true,
      triggerAt: T,
      entries: [assistant(T + 1000, [call("c1")], { expectingTools: true }), result(T + 3000, "c1", { durationMs: 1800 })],
      draft: {
        parts: [running("c2", T + 3200, "read", { path: "docs/install.md" }), { type: "thinking", text: "While that reads." }],
      },
    },
    turn: {
      segments: [
        {
          kind: "process",
          steps: [
            { kind: "tool", id: "c1", status: "success", durationMs: 1800 },
            { kind: "tool", id: "c2", status: "running" },
            { kind: "thinking", text: "While that reads." },
          ],
        },
      ],
    },
  },
  {
    name: "how long a turn took",
    rule: "From the message it answers when that is at most 15 minutes before its first message, otherwise from its first message, to its last message or tool result; under a second is no duration.",
    input: {
      streaming: false,
      triggerAt: T - 16 * 60_000,
      entries: [assistant(T, [call("c1")], { expectingTools: true }), result(T + 5000, "c1", { durationMs: 4900 }), assistant(T + 5400, [text("Done.")])],
    },
    turn: {
      segments: [
        { kind: "process", steps: [{ kind: "tool", id: "c1", status: "success", durationMs: 4900 }] },
        { kind: "text", text: "Done." },
      ],
      durationMs: 5400,
    },
  },
  (() => {
    const edits = (from: number) => ({ edits: [0, 1, 2, 3, 4].map((i) => ({ oldText: `- old ${from + i}`, newText: `- new ${from + i}` })) });
    const first = kept(T + 500, "m1", "edit", { path: "memory/preferences.md", oldText: "- Tabs", newText: "- Spaces" });
    const project = kept(T + 600, "p1", "save_project", { project: "acme-app" }, JSON.stringify({ changed: ["env"], summary: "env: +API_URL" }));
    const second = kept(T + 700, "m2", "edit", { path: "/Users/me/.gooko/assistants/gooko/memory/preferences.md", oldText: "- Vim", newText: "- Helix" });
    const noted = kept(T + 800, "m3", "edit", { path: "memory/notes.md", oldText: "# Notes", newText: "# Notes\n- Ship on Fridays" });
    const failed: ToolResultEntry = result(T + 900, "m4", { toolName: "write", isError: true, durationMs: 5, output: "EACCES" });
    const rewritten = kept(T + 2000, "m5", "write", { path: "memory/notes.md", content: "# Notes\n- Never ship on Fridays" });
    const again = kept(T + 2100, "p2", "save_project", { project: "acme-app" }, JSON.stringify({ changed: ["setup"], summary: "setup: pnpm install" }));
    const many = kept(T + 2200, "m6", "edit", { path: "memory/habits.md", ...edits(0) });
    const more = kept(T + 2300, "m7", "edit", { path: "memory/habits.md", ...edits(5) });
    const changes = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ removed: `- old ${from + i}`, added: `- new ${from + i}` }));
    return {
      name: "what a turn kept",
      rule: "Each result's receipt is shown once for each thing changed (its key), at the place of the first call that changed it, with the last detail given: two edits show their changes together, eight at most, and a whole write after an edit replaces the preview. A failed call has none.",
      input: {
        streaming: false,
        entries: [
          assistant(T, [first.call, project.call, second.call, noted.call, call("m4", "write", { path: "memory/locked.md", content: "x" })], {
            expectingTools: true,
          }),
          first.result,
          project.result,
          second.result,
          noted.result,
          failed,
          assistant(T + 1500, [rewritten.call, again.call, many.call, more.call], { expectingTools: true }),
          rewritten.result,
          again.result,
          many.result,
          more.result,
          assistant(T + 3000, [text("Noted.")]),
        ],
      },
      turn: {
        segments: [
          {
            kind: "process",
            steps: [
              { kind: "tool", id: "m1", status: "success", durationMs: 20 },
              { kind: "tool", id: "p1", status: "success", durationMs: 20 },
              { kind: "tool", id: "m2", status: "success", durationMs: 20 },
              { kind: "tool", id: "m3", status: "success", durationMs: 20 },
              { kind: "tool", id: "m4", status: "error", durationMs: 5 },
              { kind: "tool", id: "m5", status: "success", durationMs: 20 },
              { kind: "tool", id: "p2", status: "success", durationMs: 20 },
              { kind: "tool", id: "m6", status: "success", durationMs: 20 },
              { kind: "tool", id: "m7", status: "success", durationMs: 20 },
            ],
          },
          { kind: "text", text: "Noted." },
        ],
        receipts: [
          {
            key: "memory:memory/preferences.md",
            kind: "memory",
            target: "memory/preferences.md",
            preview: {
              mode: "edit",
              changes: [
                { removed: "- Tabs", added: "- Spaces" },
                { removed: "- Vim", added: "- Helix" },
              ],
            },
          },
          { key: "project:acme-app", kind: "project", target: "acme-app", project: "acme-app", detail: "setup: pnpm install" },
          { key: "memory:memory/notes.md", kind: "memory", target: "memory/notes.md", preview: { mode: "write", content: "# Notes\n- Never ship on Fridays" } },
          { key: "memory:memory/habits.md", kind: "memory", target: "memory/habits.md", preview: { mode: "edit", changes: changes(0, 8) } },
        ],
        durationMs: 3000,
      },
    } satisfies WrittenCase;
  })(),
  {
    name: "a turn too quick to time",
    rule: "A turn that took under a second has no duration.",
    input: { streaming: false, triggerAt: T, entries: [assistant(T + 800, [text("Yes.")])] },
    turn: { segments: [{ kind: "text", text: "Yes." }] },
  },
  {
    name: "a question answered while the turn waited",
    rule: "An ask_user result that carries answers is the turn's decision receipt; the time the turn waited on it is not the turn's.",
    input: {
      streaming: false,
      triggerAt: T,
      entries: [
        assistant(
          T + 1000,
          [
            text("One thing first."),
            { type: "tool_call", callId: "ask-2", name: "ask_user", args: {}, step: toolStepOf("ask_user", {}), questions: [question] },
          ],
          { expectingTools: true },
        ),
        result(T + 61_000, "ask-2", {
          toolName: "ask_user",
          durationMs: 60_000,
          answers: [{ header: "Deploy", question: "Deploy to staging now?", answer: "Deploy" }],
        }),
        assistant(T + 62_000, [thinking("Deploying."), call("c9", "bash", { command: "pnpm deploy" })], { expectingTools: true }),
        result(T + 64_000, "c9", { toolName: "bash", durationMs: 1900, output: "ok" }),
        assistant(T + 65_000, [text("Deployed.")]),
      ],
    },
    turn: {
      segments: [
        { kind: "text", text: "One thing first." },
        {
          kind: "process",
          steps: [
            { kind: "thinking", text: "Deploying." },
            { kind: "tool", id: "c9", status: "success", durationMs: 1900 },
          ],
        },
        { kind: "text", text: "Deployed." },
      ],
      asks: ["ask-2"],
      answers: [{ header: "Deploy", question: "Deploy to staging now?", answer: "Deploy" }],
      durationMs: 5000,
    },
  },
];
const cases = written.map(counted);

/** The desktop app's turn for a case, in the fixture's words. */
function desktopTurn(input: TurnCase["input"]): Turn {
  const entries = input.entries.filter((entry): entry is AssistantEntry => entry.kind === "assistant");
  const results = new Map(input.entries.flatMap((entry) => (entry.kind === "tool_result" ? [[entry.callId, entry] as const] : [])));
  const runningTools = runningToolsOf(input.draft?.parts);
  const base = assembleTurnBase({ entries, results, runningTools, streaming: input.streaming });
  const merged = mergeTurnDraft(base, { streaming: input.streaming, draftParts: input.draft?.parts });
  const shown = visibleTurnSegments(base, merged.segments);
  const segments = shown.flatMap((segment: TurnSegment): Turn["segments"] => {
    if (segment.kind === "text") return [{ kind: "text", text: segment.text }];
    const steps = segment.steps.flatMap((step): TurnStep[] => {
      if (step.kind === "thinking")
        return [{ kind: "thinking", text: step.text.trim(), ...(step.duration !== undefined ? { durationMs: step.duration } : {}) }];
      if (step.kind !== "tool") return [];
      return [
        {
          kind: "tool",
          id: step.id,
          status: step.status,
          ...(step.interrupted ? { interrupted: true as const } : {}),
          ...(step.duration !== undefined ? { durationMs: step.duration } : {}),
        },
      ];
    });
    return steps.length > 0 ? [{ kind: "process", steps }] : [];
  });
  const images = shown.flatMap((segment) =>
    segment.kind === "process" ? segment.steps.flatMap((step) => (step.kind === "tool" ? (step.images ?? []).map((image) => image.file.id) : [])) : [],
  );
  const stop = turnStopNote(base, false)?.kind;
  const asks = base.askedBatches.map((batch) => batch.callId);
  const answers = base.answeredInTurn;
  const durationMs = input.streaming ? undefined : base.turnMs;
  return {
    segments,
    ...(stop ? { stop } : {}),
    ...(base.todo ? { todo: base.todo } : {}),
    ...(images.length > 0 ? { images } : {}),
    ...(asks.length > 0 ? { asks } : {}),
    ...(answers.length > 0 ? { answers } : {}),
    ...(base.receipts.length > 0 ? { receipts: base.receipts } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

test("the turn cases the apps run are the ones written here", () => {
  const body = `${JSON.stringify(cases, null, 2)}\n`;
  if (process.env.GOOKO_UPDATE_FIXTURES === "1") writeFileSync(FIXTURE, body);
  // Compared as values: the formatter may lay the file out differently.
  assert.deepEqual(
    JSON.parse(readFileSync(FIXTURE, "utf8")),
    JSON.parse(body),
    "test/fixtures/turn-assembly.json is stale: GOOKO_UPDATE_FIXTURES=1 node --test test/turn-assembly.test.ts",
  );
  assert.equal(new Set(cases.map((c) => c.name)).size, cases.length);
});

test("the desktop app puts every case's turn together as the fixture says", () => {
  for (const c of cases) assert.deepEqual(desktopTurn(c.input), c.turn, c.name);
});

test("a tool's picture is with the call that made it, the same while the turn runs and once it settled", () => {
  const { input } = cases.find((c) => c.turn.images?.includes(shotB.id))!;
  const made = (streaming: boolean) => {
    const entries = input.entries.filter((entry): entry is AssistantEntry => entry.kind === "assistant");
    const results = new Map(input.entries.flatMap((entry) => (entry.kind === "tool_result" ? [[entry.callId, entry] as const] : [])));
    const base = assembleTurnBase({ entries, results, streaming });
    return visibleTurnSegments(base, mergeTurnDraft(base, { streaming }).segments).flatMap((segment) =>
      segment.kind === "process"
        ? segment.steps.flatMap((step) => (step.kind === "tool" ? [[step.id, (step.images ?? []).map((image) => image.file.id)] as const] : []))
        : [],
    );
  };
  // c1 made both, c2 the second one again; the answer embeds the first.
  assert.deepEqual(made(false), [
    ["c1", [shotB.id]],
    ["c2", []],
  ]);
  assert.deepEqual(made(true), made(false));
});

test("a tool's time: measured within a day, else the stored times when they say something", () => {
  assert.equal(toolDurationMs(4200, T, T + 9000), 4200);
  assert.equal(toolDurationMs(0, T, T + 9000), 0);
  assert.equal(toolDurationMs(DAY, undefined, undefined), DAY);
  assert.equal(toolDurationMs(DAY + 1, undefined, undefined), undefined);
  assert.equal(toolDurationMs(undefined, T, T + 100), 100);
  assert.equal(toolDurationMs(undefined, T, T + 99), undefined);
  assert.equal(toolDurationMs(undefined, T, T + 2500.9), 2500);
  assert.equal(toolDurationMs(undefined, T, T + DAY), DAY);
  assert.equal(toolDurationMs(undefined, T, T + DAY + 1), undefined);
  assert.equal(toolDurationMs(undefined, T + 1, T), undefined);
  assert.equal(toolDurationMs(undefined, undefined, T), undefined);
  assert.equal(toolDurationMs(-5, T, T + 1000), 1000);
});

test("a thought's time: the message's time since the entry before it, by the thought's share of what it wrote", () => {
  assert.equal(thoughtShare(300, 300), 1);
  assert.equal(thoughtShare(100, 400), 0.25);
  assert.equal(thoughtShare(0, 400), 0);
  assert.equal(thoughtShare(0, 0), 0);
  assert.equal(thinkingDurationMs(T, T + 4000, 1), 4000);
  assert.equal(thinkingDurationMs(T, T + 4000, 0.25), 1000);
  assert.equal(thinkingDurationMs(T, T + 4001, 0.5), 2001);
  assert.equal(thinkingDurationMs(T, T + 4000, 0), undefined);
  assert.equal(thinkingDurationMs(T, T, 1), undefined);
  assert.equal(thinkingDurationMs(T + 1, T, 1), undefined);
  assert.equal(thinkingDurationMs(undefined, T, 1), undefined);
  assert.equal(thinkingDurationMs(T, undefined, 1), undefined);
  assert.equal(thinkingDurationMs(T, T + DAY, 1), DAY);
  assert.equal(thinkingDurationMs(T, T + DAY + 1, 1), undefined);
});
