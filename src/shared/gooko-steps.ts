// Labels for Gooko's own tools and for MCP tools: a verb the apps word (running and done) and a readable target.
// Gooko's tools are one table, src/shared/tool-steps.json. Part of src/shared/tool-step.ts; test/fixtures/tool-steps.json
// and tool-words.json hold the cases.

import { cut } from "./message-format.ts";
import { shortPath } from "./shell-steps.ts";
import type { StepRef, StepVerb, ToolStepLabel } from "./tool-step.ts";
import STEP_RULES from "./tool-steps.json" with { type: "json" };

type Args = Record<string, unknown> | undefined;

function line(text: string): string {
  const first = text
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find(Boolean);
  return (first ?? "").replace(/\s+/g, " ");
}

function str(args: Args, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = args?.[key];
    if (typeof value === "string" && value.trim()) return line(value);
  }
  return undefined;
}

/**
 * One way a tool's arguments name what it acted on: the first of `keys` that is given, shown `plain`, as a name the
 * person gave (`named`, in quotes), as an id the app may know by name (`known`: a session's title…) or as a `path`.
 */
interface StepForm {
  readonly keys: readonly string[];
  readonly as: "plain" | "named" | "known" | "path";
  readonly ref?: StepRef;
  readonly quote?: boolean;
  readonly prefix?: string;
  /** The value is a whole number (a run's). */
  readonly integer?: boolean;
  /** The keys are read from the first item of this list argument (ask_user's questions). */
  readonly first?: string;
}

interface StepRule {
  readonly verb: StepVerb;
  /** Tried in order; none given: the verb alone. */
  readonly forms?: readonly StepForm[];
  readonly minor?: boolean;
}

/** Gooko's own tools: a tool is added to the table, not to this file. */
const RULES = STEP_RULES as Record<string, StepRule>;

function formTarget(args: Args, form: StepForm): string | undefined {
  const list = form.first ? args?.[form.first] : undefined;
  const source = form.first ? (Array.isArray(list) ? (list[0] as Args) : undefined) : args;
  if (form.integer) {
    const value = source?.[form.keys[0] ?? ""];
    return typeof value === "number" && Number.isInteger(value) ? `${form.prefix ?? ""}${value}` : undefined;
  }
  const value = str(source, ...form.keys);
  if (value === undefined) return undefined;
  return `${form.prefix ?? ""}${form.as === "path" ? shortPath(value) : value}` || undefined;
}

export function describeGookoTool(lower: string, args: Args): ToolStepLabel | undefined {
  if (!Object.hasOwn(RULES, lower)) return undefined;
  const rule = RULES[lower]!;
  for (const form of rule.forms ?? []) {
    const target = formTarget(args, form);
    if (target === undefined) continue;
    if (form.as === "known" && form.ref) return { verb: rule.verb, target, ref: form.ref, ...(form.quote === false ? {} : { quote: true }) };
    return form.as === "named" ? { verb: rule.verb, target, quote: true } : { verb: rule.verb, target };
  }
  // `ask_user` with no questions takes its cards back: nothing was asked.
  const empty = rule.forms?.some(({ first }) => first && Array.isArray(args?.[first]) && args[first].length === 0);
  return rule.minor || empty ? { verb: rule.verb, minor: true } : { verb: rule.verb };
}

const QUERY_KEYS = ["query", "q", "search", "keywords", "text", "jql"];
const NAME_KEYS = ["name", "title", "channel_name", "subject"];
const HANDLE_KEYS = ["username", "usernames", "handle", "screen_name"];
const URL_KEYS = ["url", "urls"];
const MENTION = /<[#@!][^>]*>/;
const OPAQUE = /^(?:\d{8,}|[A-Z][A-Z0-9]{7,})$/;
/** A key people read, like a Jira issue's: OK-12345. */
const READ_KEY = /^[A-Z][A-Z0-9]+-\d+$/;

/** A value the owner can read: mentions, ids and timestamps taken out; nothing left means no target. */
function readable(value: string): string {
  return line(value)
    .split(" ")
    .filter((word) => !MENTION.test(word) && !OPAQUE.test(word))
    .join(" ");
}

/** The first readable value under the keys, a list's with "+N" for the rest of it. */
function firstOf(args: Args, keys: readonly string[], max: number): string | undefined {
  for (const key of keys) {
    const value = args?.[key];
    const texts = (Array.isArray(value) ? value : [value]).flatMap((item) => (typeof item === "string" && readable(item) ? [readable(item)] : []));
    if (texts.length > 0) return texts.length > 1 ? `${cut(texts[0]!, max)} +${texts.length - 1}` : cut(texts[0]!, max);
  }
  return undefined;
}

/** What a tool without its own rule acted on: a query, a name, a key people read or a person's handle (quoted), else a URL or a path. Never an id. */
export function readableTarget(args: Args): Pick<ToolStepLabel, "target" | "quote"> {
  for (const key of [...QUERY_KEYS, ...NAME_KEYS]) {
    const value = args?.[key];
    const text = typeof value === "string" ? readable(value) : "";
    if (text) return { target: cut(text, 60), quote: true };
  }
  // One key says what the call is about; several (linking two issues) do not.
  const keys = new Set(Object.values(args ?? {}).flatMap((value) => (typeof value === "string" && READ_KEY.test(value.trim()) ? [value.trim()] : [])));
  if (keys.size === 1) return { target: [...keys][0]!, quote: true };
  const handle = firstOf(args, HANDLE_KEYS, 60);
  if (handle) return { target: handle, quote: true };
  const url = firstOf(args, URL_KEYS, 60);
  if (url) return { target: url };
  const file = str(args, "path");
  return file ? { target: shortPath(file) } : {};
}

/**
 * `mcp__slack__slack_search_channels` as "Slack · search channels": the server once, its first letter a capital, and
 * the tool as it is named, without leading or trailing words that repeat the server and with `_` and `-` as spaces.
 */
export function mcpTitle(name: string): string | undefined {
  const match = /^mcp__(.+?)__(.+)$/.exec(name);
  if (!match) return undefined;
  const server = match[1]!;
  const split = (text: string) => text.split(/[_-]+/).filter(Boolean);
  let words = split(match[2]!);
  const prefix = split(server).map((word) => word.toLowerCase());
  if (words.length > prefix.length && prefix.every((word, index) => words[index]!.toLowerCase() === word)) words = words.slice(prefix.length);
  if (words.length > prefix.length && prefix.every((word, index) => words[words.length - prefix.length + index]!.toLowerCase() === word))
    words = words.slice(0, -prefix.length);
  return `${server.charAt(0).toUpperCase()}${server.slice(1)} · ${words.join(" ")}`;
}

/** An MCP call as a row: "调用 Slack · search channels「announcements channel」". The tool's own words are not translated. */
export function describeMcp(name: string, args: Args): ToolStepLabel | undefined {
  const subject = mcpTitle(name);
  return subject === undefined ? undefined : { verb: "mcp", subject, ...readableTarget(args) };
}
