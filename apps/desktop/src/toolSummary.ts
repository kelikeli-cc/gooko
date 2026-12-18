// How the steps of a process are shown: which are worth a row and which fold into one. What a step is (its verb and
// target) comes from the server with each tool call (src/shared/tool-step.ts).

import type { ProjectedNestedCall, ProjectedNestedCalls } from "../../../src/protocol.ts";
import type { StepGroup } from "../../../src/shared/tool-step.ts";

export type ToolCategory = "terminal" | "read" | "edit" | "search" | "web" | "generic";

export function classifyToolCategory(name: string): ToolCategory {
  const lower = name.toLowerCase();
  if (
    lower === "bash" ||
    lower === "shell" ||
    lower === "exec" ||
    lower === "run_with_secrets" ||
    lower === "start_job" ||
    lower.endsWith("_bash") ||
    lower.includes("command") ||
    lower.includes("terminal")
  ) {
    return "terminal";
  }
  if (lower === "edit" || lower === "write" || lower.includes("write_") || lower.includes("edit_") || lower.includes("replace") || lower.includes("patch")) {
    return "edit";
  }
  if (lower === "grep" || lower === "find" || lower === "glob" || lower.includes("search")) {
    return "search";
  }
  if (lower === "read" || lower === "ls" || lower.includes("read_") || lower.includes("list_") || lower.includes("file")) {
    return "read";
  }
  if (lower.includes("web") || lower.includes("fetch") || lower.includes("browser") || lower.includes("http") || lower.includes("url")) {
    return "web";
  }
  return "generic";
}

/** Steps worth a row: a minor step shows only while it runs, when it failed, or when nothing follows it. */
export function visibleSteps<T>(items: readonly T[], isMinor: (item: T) => boolean): T[] {
  return items.filter((item, index) => index === items.length - 1 || !isMinor(item));
}

export type NestedCall = ProjectedNestedCall;
export type NestedCalls = ProjectedNestedCalls;

export interface StepRun<T> {
  readonly group?: StepGroup;
  readonly items: readonly T[];
}

/** Folds adjacent mergeable steps (same group, each cleared by `mergeable`) into runs; everything else stays alone. */
export function groupStepRuns<T>(items: readonly T[], groupOf: (item: T) => StepGroup | undefined): StepRun<T>[] {
  const runs: { group?: StepGroup; items: T[] }[] = [];
  for (const item of items) {
    const group = groupOf(item);
    const last = runs[runs.length - 1];
    if (group && last?.group === group) last.items.push(item);
    else runs.push({ ...(group ? { group } : {}), items: [item] });
  }
  return runs;
}
