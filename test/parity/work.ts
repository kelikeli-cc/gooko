// What the scenarios about work handed on share: answers chosen by what a request is about (a subagent's requests come
// from the same conversation as its caller's), answers held until the test lets them go, and processes looked for by name.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { saveMcpServer } from "../../src/mcp/config.ts";
import { personalMcp, writeEffectiveMcp } from "../../src/mcp/layers.ts";
import { systemText, type WireReply, type WireRequest } from "../fixtures/mock-anthropic.ts";
import { REPO, type Stage } from "./parity.ts";
import { Normalizer, requestsOf } from "./transcript.ts";

type Block = { readonly type?: string; readonly text?: string; readonly content?: unknown };

export const call = (name: string, input: Record<string, unknown> = {}) => ({ name, input });
/** The same as a marker in a person's message, for the model's first answer to it. */
export const marker = (name: string, input: Record<string, unknown> = {}) => `[TOOLJSON:${name}:${JSON.stringify(input)}]`;

/** Something a test holds back until it calls `open`. */
export function gate(): { readonly held: Promise<void>; readonly open: () => void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { held: promise, open: resolve };
}

const blocks = (content: unknown): Block[] =>
  typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? (content as Block[]) : [];
const messagesOf = (request: WireRequest) => (request.body.messages ?? []) as { readonly role: string; readonly content: unknown }[];

/** The first thing said in a request: a subagent's task. */
export const firstWords = (request: WireRequest): string => blocks(messagesOf(request)[0]?.content).find((block) => block.type === "text")?.text ?? "";
/** The results that came with a request's newest message, as text. */
export const newResults = (request: WireRequest | undefined): string[] =>
  (request ? messagesOf(request).slice(messagesOf(request).findLastIndex((message) => message.role === "assistant") + 1) : [])
    .flatMap((message) => blocks(message.content))
    .filter((block) => block.type === "tool_result")
    .map((block) =>
      blocks(block.content)
        .map((part) => part.text ?? `(${part.type})`)
        .join("\n"),
    );
/** Every text of a request's messages. */
export const wordsOf = (request: WireRequest | undefined): string =>
  (request ? messagesOf(request) : [])
    .flatMap((message) => blocks(message.content))
    .map(
      (block) =>
        block.text ??
        (block.type === "tool_result"
          ? blocks(block.content)
              .map((part) => part.text ?? "")
              .join("\n")
          : ""),
    )
    .join("\n");

/** Answers requests by what they are, before the planned and the scripted answers. */
export function answering(lab: Stage, rule: (request: WireRequest) => { readonly reply: WireReply | string | undefined } | undefined): void {
  const others = lab.api.reply;
  lab.api.reply = (request) => {
    const own = rule(request);
    return own ? own.reply : others?.(request);
  };
}

/** Whether a request is a subagent's: its own prompt, or the last resort of one that did not come to an end. */
export const isSubagent = (request: WireRequest) => /You are an? (?:general|explore) subagent|transcript below of a subagent's work/.test(systemText(request));

/** Answers for subagents, by task: one a request, in order; then the scripted ones. */
export function subagents(lab: Stage, scripts: Readonly<Record<string, readonly (WireReply | string)[]>>): void {
  const left = new Map(Object.entries(scripts).map(([task, replies]) => [task, [...replies]]));
  answering(lab, (request) => {
    if (!isSubagent(request)) return undefined;
    const task = [...left.keys()].find((each) => firstWords(request).includes(each));
    return { reply: task === undefined ? undefined : left.get(task)?.shift() };
  });
}

/** The requests of the subagents of a conversation, by task: those of several come mixed. */
export function subagentRequests(lab: Stage, conversation: string): Record<string, WireRequest[]> {
  const out: Record<string, WireRequest[]> = {};
  for (const request of lab.requests(conversation).filter(isSubagent)) {
    const task = firstWords(request).split("\n", 1)[0]!.slice(0, 80);
    out[task] = [...(out[task] ?? []), request];
  }
  return out;
}

/** Requests as they stand in a record, for those a scenario sorts itself. */
export const shown = (lab: Stage, requests: readonly WireRequest[]) =>
  requestsOf(requests, new Normalizer({ "<repo>": REPO, "<root>": lab.root, "<owner>": lab.owner }));

/** Names what the conversation's own model was sent, without its subagents'. */
export const callerRequests = (lab: Stage, conversation: string) => lab.requests(conversation).filter((request) => !isSubagent(request));

/** How many processes run now with exactly this command line (`sleep 47.125`: a shell that was told to start it is none). */
export function processes(words: string): number {
  try {
    return execFileSync("pgrep", ["-f", "--", `^${words}$`], { encoding: "utf8" })
      .trim()
      .split("\n")
      .filter(Boolean).length;
  } catch {
    return 0;
  }
}

/** Ends what a scenario leaves running on purpose. */
export function endProcesses(words: string): void {
  try {
    execFileSync("pkill", ["-9", "-f", "--", `^${words}$`]);
  } catch {} // none left
}

/** The process a conversation's agent runs in is gone at once, as after a crash. */
export async function killAgent(lab: Stage, conversation: string): Promise<void> {
  const group = lab.host.pgid(conversation);
  if (group === undefined) throw new Error(`${conversation} has no process`);
  process.kill(-group, "SIGKILL");
  await lab.until(() => lab.host.pgid(conversation) !== group, "Gooko to notice");
}

const NOTES_MCP = fileURLToPath(new URL("../fixtures/parity-mcp.mjs", import.meta.url));

/** The person's own MCP server `notes` (test/fixtures/parity-mcp.mjs), declared to their conversations from the start. */
export function notesServer(lab: Stage, items = 0): void {
  saveMcpServer(personalMcp(lab.home, lab.owner), {
    name: "notes",
    transport: "stdio",
    command: process.execPath,
    args: [NOTES_MCP],
    env: { PARITY_MCP_ITEMS: String(items) },
    exposure: "direct",
    description: "Notes people keep",
  });
  writeEffectiveMcp(lab.home, lab.owner);
}
