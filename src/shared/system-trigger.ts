// What a wake-up says: the one line a system trigger stands as (a background command ended, a PR moved, a task was
// handed over, a secret was answered) and what opens under it. Worked out once, on the server, and sent with the entry
// or the waiting message (`trigger.line`, `QueuedMessage.trigger`); the apps only word it in their reader's language
// (apps/desktop/src/views/conversation/triggerWords.ts, apps/ios/Gooko/Store/TriggerLine.swift), the same words in both
// (test/fixtures/trigger-words.json).

import type { InputDetails, InputIntent, QueuedSender } from "../protocol.ts";
import { safeSlice } from "./message-format.ts";
import { isSystemSender, isTriggerIntent } from "./timeline-events.ts";

export type TriggerLine =
  /** One background command ended; without a name, one from before its outcome was recorded. `code`: what a failed one exited with. */
  | { readonly label: "job"; readonly name?: string; readonly code?: number; readonly failed?: true }
  /** Several did; `failed`: at least one of them did not end well. */
  | { readonly label: "jobs"; readonly count: number; readonly failed?: true }
  | { readonly label: "pr"; readonly number?: number }
  | { readonly label: "prs"; readonly count: number }
  | { readonly label: "handover"; readonly name: string; readonly project?: string }
  | { readonly label: "secret" | "secret_cancelled"; readonly name: string }
  | { readonly label: "secrets"; readonly count: number }
  /** Anything else, by the name it came with. */
  | { readonly label: "named"; readonly name: string };

export interface SystemTrigger {
  readonly line: TriggerLine;
  /** Markdown that opens under the line; empty when the line says it all. A job's outcomes (`details.jobs`) stand in for it. */
  readonly body: string;
}

const NAME_CHARS = 36;
const TITLE_CHARS = 48;
const PROJECT_CHARS = 24;

/** `text` on one line, cut to `max`. */
function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${safeSlice(clean, 0, max - 1)}…` : clean;
}

const failed = (yes: boolean): { failed?: true } => (yes ? { failed: true } : {});

function lineOf(intent: InputIntent | undefined, details: InputDetails | undefined, sender: string): TriggerLine {
  const named: TriggerLine = { label: "named", name: clip(sender, TITLE_CHARS) || "System" };
  switch (details?.kind) {
    case "job": {
      const [job, ...more] = details.jobs;
      if (!job) return { label: "job", ...failed(details.failed) };
      if (more.length > 0) return { label: "jobs", count: details.jobs.length, ...failed(details.failed) };
      const name = clip(job.description, NAME_CHARS);
      return {
        label: "job",
        ...(name ? { name } : {}),
        ...(job.failed && job.exitCode !== undefined ? { code: job.exitCode } : {}),
        ...failed(job.failed),
      };
    }
    case "pr_follow": {
      const [number, ...more] = details.prNumbers;
      if (more.length > 0) return { label: "prs", count: details.prNumbers.length };
      return { label: "pr", ...(number !== undefined ? { number } : {}) };
    }
    case "handover": {
      const title = clip(details.title, TITLE_CHARS);
      const project = clip(details.project ?? "", PROJECT_CHARS);
      return title ? { label: "handover", name: title, ...(project ? { project } : {}) } : named;
    }
    case "secret_resume": {
      const [item, ...more] = details.items;
      if (!item) return named;
      if (more.length > 0) return { label: "secrets", count: details.items.length };
      return { label: item.action === "cancelled" ? "secret_cancelled" : "secret", name: clip(item.name, TITLE_CHARS) };
    }
    default:
      // An input from before its details were recorded says only what kind it is.
      return intent === "job" ? { label: "job" } : intent === "pr_follow" ? { label: "pr" } : named;
  }
}

/** The line and the body of a trigger with this `intent` and `details`, whose text for the model is `text`. */
export function systemTriggerOf(input: {
  readonly intent?: InputIntent;
  readonly name?: string;
  readonly details?: InputDetails;
  readonly text: string;
}): SystemTrigger {
  const { intent, details, name = "" } = input;
  const line = lineOf(intent, details, name);
  const text = input.text.trim();
  if (line.label === "handover") return { line, body: "" };
  return { line, body: (details?.kind === "pr_follow" && details.summaryBody.trim()) || text };
}

/** A waiting message as the trigger it will be, or nothing when it is a person's or another assistant's. */
export function waitingTrigger(item: {
  readonly intent?: InputIntent;
  readonly sender?: QueuedSender;
  readonly details?: InputDetails;
  readonly text: string;
}): { readonly trigger?: SystemTrigger } {
  if (!isSystemSender(item.sender) && !isTriggerIntent(item.intent)) return {};
  return { trigger: systemTriggerOf({ ...item, name: item.sender?.name }) };
}

/** A turn's head is one line on screen: past this many parts the rest would never be read. */
const MAX_LINES = 8;

/** What a turn's wake-ups say together, with one more: commands that end one after another are counted as one line. */
export function joinTriggerLines(lines: readonly TriggerLine[], next: TriggerLine): readonly TriggerLine[] {
  const last = lines.at(-1);
  const countOf = (line: TriggerLine | undefined) => (line?.label === "jobs" ? line.count : line?.label === "job" ? 1 : 0);
  if (last && countOf(last) > 0 && countOf(next) > 0) {
    const anyFailed = ("failed" in last && last.failed) || ("failed" in next && next.failed);
    return [...lines.slice(0, -1), { label: "jobs", count: countOf(last) + countOf(next), ...failed(Boolean(anyFailed)) }];
  }
  return lines.length < MAX_LINES ? [...lines, next] : lines;
}
