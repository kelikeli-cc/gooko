// How a process step is worded: a verb and what it acted on, and what a described command also does that the owner
// should notice (deleting files, pushing…).
import { cut } from "../../../../src/shared/message-format.ts";
import type { ShellRisk } from "../../../../src/shared/shell-steps.ts";
import type { StepRef, StepVerb, ToolStepLabel } from "../../../../src/shared/tool-step.ts";
import type { PlainMessageKey, Translate } from "../i18n.ts";

type T = Translate;

type Verb = Exclude<StepVerb, "say">;
type BareVerb =
  | "listSessions"
  | "requestUpdate"
  | "followPr"
  | "unfollowPr"
  | "listAssistants"
  | "designAvatars"
  | "listRoutines"
  | "listTasks"
  | "waitJobs"
  | "closeTask"
  | "archiveTask"
  | "dismissSuggestion"
  | "updateUserContext"
  | "listSecrets"
  | "listMcp"
  | "listReminders"
  | "deleteReminder"
  | "listEvents"
  | "deleteEvent"
  | "listShortcuts"
  | "listActions";
type TargetVerb = Exclude<Verb, BareVerb>;

const BARE_VERBS = new Set<string>([
  "listSessions",
  "requestUpdate",
  "followPr",
  "unfollowPr",
  "listAssistants",
  "designAvatars",
  "listRoutines",
  "listTasks",
  "waitJobs",
  "closeTask",
  "archiveTask",
  "dismissSuggestion",
  "updateUserContext",
  "listSecrets",
  "listMcp",
  "listReminders",
  "deleteReminder",
  "listEvents",
  "deleteEvent",
  "listShortcuts",
  "listActions",
]);
const isBareVerb = (verb: Verb): verb is BareVerb => BARE_VERBS.has(verb);

/** The wording of a step's verb: in progress while it runs, done once it finished or failed. */
export function stepKey(verb: BareVerb, running: boolean): `chat.step.${"running" | "done"}.${BareVerb}`;
export function stepKey(verb: TargetVerb, running: boolean): `chat.step.${"running" | "done"}.${TargetVerb}`;
export function stepKey(verb: Verb, running: boolean): `chat.step.${"running" | "done"}.${Verb}`;
export function stepKey(verb: Verb, running: boolean): `chat.step.${"running" | "done"}.${Verb}` {
  return `chat.step.${running ? "running" : "done"}.${verb}`;
}

/** A verb with a plain target, as the merged rows say it ("Read a.ts, b.ts"). */
export function stepText(t: T, verb: StepVerb, target: string | undefined, running = false): string {
  if (verb === "say") return target ?? "";
  const raw = isBareVerb(verb) ? t(stepKey(verb, running)) : t(stepKey(verb, running), { target: target ?? "" });
  return raw.trim().replace(/[:：]$/, "");
}

const LISTS: ReadonlySet<StepVerb> = new Set(["read", "list", "search", "script"]);

/**
 * A step's own target. Reads, listings, searches and scripts list what they acted on joined by "、" (the server's
 * label, src/shared/tool-step.ts): said with the reader's joiner. Names and commands stay as written.
 */
export function listedTarget(t: T, label: ToolStepLabel): string {
  const raw = label.target ?? "";
  return !label.ref && !label.quote && LISTS.has(label.verb) ? raw.replaceAll("、", t("common.listJoin")) : raw;
}

/** Names the client knows for the ids a tool was given, by kind. */
export type StepNames = Partial<Record<StepRef, Readonly<Record<string, string>>>>;

/** The names behind the ids tools are given: session and assistant titles, project names. */
export function stepNamesOf(
  conversations: readonly { id: string; title: string }[],
  assistants: readonly { id: string; name: string }[],
  projects: readonly { id: string; title: string }[],
): StepNames {
  const titles = Object.fromEntries(conversations.map((c) => [c.id, c.title]));
  return {
    session: titles,
    // "main" is the assistant every list starts with; it is a conversation, not an entry of the assistants list.
    assistant: { ...(titles.main ? { main: titles.main } : {}), ...Object.fromEntries(assistants.map((a) => [a.id, a.name])) },
    project: Object.fromEntries(projects.map((p) => [p.id, p.title])),
  };
}

/** What the step acted on: an id as the name the client knows, names quoted, at most 60 characters. */
export function stepTarget(t: T, label: ToolStepLabel, names: StepNames = {}): string {
  const raw = listedTarget(t, label);
  const name = cut((label.ref && names[label.ref]?.[raw]) || raw, 60);
  if (!name) return label.subject ?? "";
  if (label.quote) return label.subject ? t("chat.step.named", { subject: label.subject, name }) : t("chat.step.quote", { name });
  return label.subject ? `${label.subject} ${name}` : name;
}

const RISK_KEY: Record<ShellRisk, PlainMessageKey> = {
  delete: "chat.step.risk.delete",
  kill: "chat.step.risk.kill",
  push: "chat.step.risk.push",
  discard: "chat.step.risk.discard",
  github: "chat.step.risk.github",
  publish: "chat.step.risk.publish",
  admin: "chat.step.risk.admin",
  system: "chat.step.risk.system",
};

/** A step's line, with what a described command also does (deleting, pushing…) said after it. */
export function labelText(t: T, label: ToolStepLabel, running = false, names: StepNames = {}): string {
  const text = label.verb === "say" ? (label.target ?? "") : stepText(t, label.verb, stepTarget(t, label, names), running);
  return label.risks?.length ? `${text} · ${label.risks.map((risk) => t(RISK_KEY[risk])).join(t("common.listJoin"))}` : text;
}
