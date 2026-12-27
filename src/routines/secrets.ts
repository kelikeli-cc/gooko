// Which saved secrets a routine names without being allowed to use them, the owner's "allow" (the same save the
// routine editor makes), and the notices shown in the conversation whose assistant created or last edited the routine.

import { createHash } from "node:crypto";
import { clientError } from "../client-errors.ts";
import type { RoutineSecretNotice, ScheduleInfo } from "../protocol.ts";
import type { ScheduleInput } from "./scheduler.ts";

export interface RoutineSecretsContext {
  readonly store: {
    listSchedules(): ScheduleInfo[];
    getSchedule(id: string): ScheduleInfo | undefined;
    conversation(id: string): { readonly userId: string } | undefined;
  };
  readonly secrets: { knownPermanentNames(): string[]; hasPermanent(name: string): boolean };
  readonly host: { broadcastDock(id: string): void };
  readonly saveSchedule: (input: ScheduleInput) => ScheduleInfo;
}

/**
 * Saved secrets a routine refers to but may not use: a known secret's name written as a whole identifier in its
 * prompt or script (`$API_TOKEN`, `secrets: ["API_TOKEN"]`). Read from the saved text, so it is known before any run.
 */
export function missingRoutineSecrets(schedule: Pick<ScheduleInfo, "prompt" | "precheckScript" | "secrets">, known: readonly string[]): string[] {
  const text = `${schedule.prompt}\n${schedule.precheckScript ?? ""}`;
  const allowed = new Set(schedule.secrets ?? []);
  return [...new Set(known)]
    .filter((name) => !allowed.has(name) && new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(text))
    .sort((a, b) => a.localeCompare(b));
}

/** What a routine does (its text, whose it is and where it runs), as a short digest: a card's tick covers the routine as it was shown. */
export const routineRev = (schedule: Pick<ScheduleInfo, "prompt" | "precheckScript" | "assistant" | "project">): string =>
  createHash("sha256")
    .update(JSON.stringify([schedule.prompt, schedule.precheckScript ?? "", schedule.assistant ?? "", schedule.project ?? ""]))
    .digest("hex")
    .slice(0, 16);

export function withMissingSecrets(ctx: Pick<RoutineSecretsContext, "secrets">, schedule: ScheduleInfo): ScheduleInfo {
  const missing = missingRoutineSecrets(schedule, ctx.secrets.knownPermanentNames());
  return missing.length ? { ...schedule, missingSecrets: missing } : schedule;
}

export function routineSecretNotices(ctx: Pick<RoutineSecretsContext, "store" | "secrets">, conversation: string): RoutineSecretNotice[] {
  const known = ctx.secrets.knownPermanentNames();
  const notices: RoutineSecretNotice[] = [];
  // Only the conversation's own person's routines: `ctx.secrets` is their vault.
  const userId = ctx.store.conversation(conversation)?.userId;
  for (const schedule of ctx.store.listSchedules()) {
    if (schedule.editedIn !== conversation || schedule.userId !== userId) continue;
    const secrets = missingRoutineSecrets(schedule, known);
    if (secrets.length) notices.push({ routine: schedule.id, name: schedule.name, secrets });
  }
  return notices;
}

/**
 * Tells a person's conversations their notices again, after one of their routines or their saved secrets changed;
 * `ctx.secrets` is that person's vault.
 */
export function refreshRoutineSecretNotices(ctx: Pick<RoutineSecretsContext, "store" | "secrets" | "host">, userId: string, also?: string): void {
  const conversations = new Set(ctx.store.listSchedules().flatMap((schedule) => (schedule.userId === userId ? [schedule.editedIn] : [])));
  if (also) conversations.add(also);
  for (const id of conversations) if (id) ctx.host.broadcastDock(id);
}

/** The owner allows a routine to use saved secrets: the routine's own save, with only its secrets added to. */
export function allowRoutineSecrets(ctx: RoutineSecretsContext, id: string, names: readonly string[]): ScheduleInfo {
  const existing = ctx.store.getSchedule(id);
  if (!existing) throw clientError(`Scheduled task not found: ${id}`, `找不到这个定时任务：${id}`, "not_found");
  for (const name of names) {
    if (!ctx.secrets.hasPermanent(name)) throw clientError(`No saved secret ${name}`, `没有已保存的密钥 ${name}`, "not_found");
  }
  const schedule = ctx.saveSchedule({ ...existing, secrets: [...new Set([...(existing.secrets ?? []), ...names])] });
  refreshRoutineSecretNotices(ctx, existing.userId);
  return schedule;
}
