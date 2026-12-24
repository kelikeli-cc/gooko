// The first lines of every conversation's system prompt say where it runs and what it is for, in place of Pi's own
// "You are a coding assistant running inside pi". Pi keeps its tool list and rules only for its own preamble, so they
// are rebuilt here the way Pi builds them; its pointers to Pi's documentation are left out (nobody here asks about Pi).
import type { BuildSystemPromptOptions, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { THIS_MACHINE } from "../src/shared/machine.ts";

const WHERE = `inside Gooko, a personal agent workstation on ${THIS_MACHINE}`;

export const PREAMBLES: Readonly<Record<string, string>> = {
  main: `You are a long-term personal assistant running ${WHERE}. Help your person with whatever they bring: answer, research, plan, and get it done with the tools here.`,
  assistant: `You are an assistant running ${WHERE}. Help your person with the work in your area, using the tools here.`,
  session: `You are a coding agent running ${WHERE}. Work in this project for your person: inspect files, run commands, change code, and check the result.`,
  // A session for work that is not code (GOOKO_TASK_SESSION, src/gooko/launch.ts).
  task: `You are an agent running ${WHERE}. You were handed a piece of work that belongs to no project: do it with the tools here, check the result, and bring it back.`,
  run: `You are running one of your person's background routines ${WHERE}. Do the task, check the result, and report briefly.`,
};

function rules(tools: readonly string[], toolGuidelines: Readonly<Record<string, readonly string[]>>, promptGuidelines: readonly string[]): string {
  const out: string[] = [];
  const add = (rule: string) => {
    const r = rule.trim();
    if (r && !out.includes(r)) out.push(r);
  };
  if (tools.includes("bash") && !tools.some((t) => t === "grep" || t === "find" || t === "ls")) add("Use bash for file operations like ls, rg, find");
  for (const name of tools) for (const rule of toolGuidelines[name] ?? []) add(rule);
  for (const rule of promptGuidelines) add(rule);
  add("Be direct and concise without dropping key reasoning or evidence; follow USER.md on reply length");
  add("Show file paths clearly when working with files");
  add(
    "Only batch tool calls that are independent of each other: calls in one message may run at the same time. A call that needs another's result or effect (read a file a command makes, look at a page after waiting for it) goes in the next message",
  );
  add(
    "To hand your person a file or folder, link its absolute path in your reply: [report.pdf](/abs/path/report.pdf) or [output/](/abs/path/output); show an image or video (.mp4, .mov, .webm, up to 200 MB) with ![what it shows](/abs/path.png) — prefer showing it over describing it. Gooko keeps a copy of files you link (folders are browsed live), so they can open them on any of their devices, also later. Write the link as plain Markdown, not inside backticks or a code block (there it is only text: nothing is kept and it does not open); never paste a file's bytes or base64 instead",
  );
  return out.map((rule) => `- ${rule}`).join("\n");
}

/**
 * Gooko's preamble for a conversation of `kind`, with Pi's tool list and rules kept; a prompt set elsewhere stays.
 * `active`: the tools in use, which Pi declares after the handlers when none of them chose others.
 */
export function withGookoPreamble(options: BuildSystemPromptOptions, kind: string | undefined, active?: readonly string[]): void {
  if (options.customPrompt || options.forceSystemPrompt !== undefined) return;
  options.customPrompt = PREAMBLES[kind ?? ""] ?? PREAMBLES.main;
  const hidden = options.hiddenTools ?? [];
  const tools = (active ?? options.selectedTools ?? []).filter((name) => !hidden.includes(name));
  const snippets = options.toolSnippets ?? {};
  const listed = tools.filter((name) => snippets[name]);
  options.sections ??= {};
  options.sections.tools = `${listed.length ? listed.map((name) => `- ${name}: ${snippets[name]}`).join("\n") : "(none)"}\n\nAdditional tools may be available.`;
  options.sections.rules = rules(tools, options.toolGuidelines ?? {}, options.promptGuidelines ?? []);
}

/** Registered last, so the tools other handlers chose are the ones listed. */
export function registerPreamble(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event) => {
    withGookoPreamble(event.systemPromptOptions, process.env.GOOKO_TASK_SESSION === "1" ? "task" : process.env.GOOKO_KIND, pi.getActiveTools());
    return undefined;
  });
}
