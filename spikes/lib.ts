// Shared scaffolding for the P0 spikes: start a conversation the way the server will, and record pass / fail.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { conversationSessionDir, type GookoHome, gookoHome, piEnv, prepareHome } from "../src/home.ts";
import { type DialogRequest, PiProcess } from "../src/pi/rpc.ts";
import { projectResources } from "../src/project.ts";
import { BASE_RULES } from "../src/prompt.ts";
import { withScratch } from "../src/scratch.ts";

export const BRIDGE = fileURLToPath(new URL("../extensions/gooko-bridge.ts", import.meta.url));
export const MODEL = process.env.GOOKO_P0_MODEL ?? "anthropic/claude-sonnet-5-5";

export const home: GookoHome = gookoHome();
prepareHome(home);

export function scratch(name: string): string {
  return mkdtempSync(join(tmpdir(), `gooko-${name}-`));
}

export interface Conversation {
  readonly id: string;
  readonly kind: "main" | "session";
  readonly pi: PiProcess;
  readonly events: JsonAgentSessionEvent[];
  readonly dialogs: DialogRequest[];
  /** `gooko:<kind> <json>` notifications from the bridge, by kind. */
  readonly notes: Map<string, unknown>;
  readonly sessionDir: string;
}

export interface StartOptions {
  readonly id: string;
  readonly kind: "main" | "session";
  readonly cwd: string;
  readonly sessionFile?: string;
  readonly extraArgs?: readonly string[];
  /** Host answers to `gooko:<method>` dialogs. */
  readonly host?: (method: string, payload: unknown, conversation: Conversation) => unknown;
}

export async function startConversation(options: StartOptions): Promise<Conversation> {
  const sessionDir = conversationSessionDir(home, options.id);
  const appendFile = join(sessionDir, "append-system-prompt.md");
  const project = options.kind === "session" ? projectResources(options.cwd) : { args: ["--no-approve"], appendSystemPrompt: undefined };
  // The same additions the server's host makes: Pi's search tools, the conversation's TMPDIR, the scratch rule.
  const launch = withScratch(home, options.id, {
    args: project.args,
    appendSystemPrompt: `You are running inside Gooko as a ${options.kind} conversation (${options.id}). Keep answers short.\n\n${BASE_RULES}\n${project.appendSystemPrompt ? `\n${project.appendSystemPrompt}` : ""}`,
  });
  writeFileSync(appendFile, launch.appendSystemPrompt);
  const [provider, model] = MODEL.split("/");
  const args = [
    "--session-dir",
    sessionDir,
    ...(options.sessionFile ? ["--session", options.sessionFile] : []),
    ...launch.args,
    "-e",
    BRIDGE,
    "--append-system-prompt",
    appendFile,
    "--provider",
    provider!,
    "--model",
    model!,
    ...(options.extraArgs ?? []),
  ];
  const events: JsonAgentSessionEvent[] = [];
  const dialogs: DialogRequest[] = [];
  const notes = new Map<string, unknown>();
  let conversation: Conversation;
  const pi = new PiProcess({
    args,
    cwd: options.cwd,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: process.env.HOME ?? "",
      LANG: "en_US.UTF-8",
      ...launch.env,
      ...piEnv(home),
      GOOKO_CONVERSATION: options.id,
      GOOKO_KIND: options.kind,
    },
    onUiEvent: (request) => {
      if (request.method !== "notify" || !request.message.startsWith("gooko:")) return;
      const space = request.message.indexOf(" ");
      notes.set(request.message.slice("gooko:".length, space), JSON.parse(request.message.slice(space + 1)));
    },
    onDialog: async (request) => {
      dialogs.push(request);
      if (request.method !== "input" || !request.title.startsWith("gooko:")) return { cancelled: true };
      const payload = request.placeholder ? JSON.parse(request.placeholder) : null;
      const answer = await options.host?.(request.title.slice("gooko:".length), payload, conversation);
      return answer === undefined ? { cancelled: true } : { value: JSON.stringify(answer) };
    },
  });
  conversation = { id: options.id, kind: options.kind, pi, events, dialogs, notes, sessionDir };
  pi.onEvent((event) => {
    if (event.type !== "extension_error") events.push(event);
  });
  await pi.start();
  return conversation;
}

/** Sends a prompt and waits until Pi settles. */
export async function ask(conversation: Conversation, message: string, timeoutMs = 300_000): Promise<string> {
  const settled = conversation.pi.settled(timeoutMs);
  await conversation.pi.send({ type: "prompt", message });
  await settled;
  return (await conversation.pi.call<{ text: string | null }>({ type: "get_last_assistant_text" })).text ?? "";
}

export function toolCalls(conversation: Conversation, since = 0): { name: string; isError: boolean; text: string }[] {
  return conversation.events
    .slice(since)
    .filter((event): event is Extract<JsonAgentSessionEvent, { type: "tool_execution_end" }> => event.type === "tool_execution_end")
    .map((event) => ({ name: event.toolName, isError: event.isError, text: JSON.stringify(event.result).slice(0, 300) }));
}

const results: { name: string; ok: boolean; detail: string }[] = [];

export function check(name: string, ok: boolean, detail = ""): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

export function summary(): void {
  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
}

export function ensureDir(path: string): string {
  mkdirSync(path, { recursive: true });
  return path;
}
