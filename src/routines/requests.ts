// What the apps ask about routines: listing, saving, running and switching them, their runs, and what they may use.

import { clientError, invalidParams } from "../client-errors.ts";
import type { Answers, RequestCall } from "../gooko/answers.ts";
import {} from "../gooko/helpers.ts";
import type { GookoRequestContext } from "../gooko/requests.ts";
import type { ScheduleDelivery, ScheduleInfo, ScheduleKind } from "../protocol.ts";
import { localizeBuiltinSchedule } from "./builtins.ts";
import { clearRoutineFailureStreak, hasEnded, upcomingRuns } from "./scheduler.ts";
import { allowRoutineSecrets, refreshRoutineSecretNotices, withMissingSecrets } from "./secrets.ts";

export function routineAnswers(ctx: GookoRequestContext, { client }: RequestCall): Answers<"routines"> {
  /** As the apps list it. */
  const listed = (schedule: ScheduleInfo): ScheduleInfo => ({
    ...withMissingSecrets(ctx, localizeBuiltinSchedule(schedule, client.language)),
    upcoming: upcomingRuns(schedule),
    ...(hasEnded(schedule) ? { ended: true } : {}),
  });
  return {
    list_schedules: () => {
      return {
        schedules: ctx.store
          .listSchedules()
          .filter((s) => s.userId === client.userId)
          .map(listed),
      };
    },
    save_schedule: ({ typed, str, bool, strings, need }) => {
      const schedule = ctx.saveSchedule({
        id: str("id"),
        userId: client.userId,
        name: need("name"),
        description: str("description"),
        enabled: bool("enabled"),
        kind: need("kind") as ScheduleKind,
        cronExpr: str("cronExpr"),
        runAt: typed("runAt", "number"),
        untilAt: typed("untilAt", "number"),
        timezone: str("timezone"),
        project: str("project"),
        assistant: str("assistant"),
        prompt: str("prompt") ?? "",
        precheckScript: str("precheckScript"),
        model: str("model"),
        thinking: str("thinking"),
        delivery: str("delivery") as ScheduleDelivery | undefined,
        timeoutMinutes: typed("timeoutMinutes", "number"),
        notifyLimit: typed("notifyLimit", "number"),
        timeSensitive: bool("timeSensitive"),
        secrets: strings("secrets"),
      });
      refreshRoutineSecretNotices(ctx, client.userId);
      return { schedule: listed(schedule) };
    },
    allow_schedule_secrets: ({ strings, need }) => {
      const names = strings("names");
      if (!names?.length) throw invalidParams("names is required");
      const updated = allowRoutineSecrets(ctx, need("id"), names);
      return { schedule: listed(updated) };
    },
    set_schedule_enabled: ({ bool, need }) => {
      // Only the switch: a stale copy of the rest (secrets, prompt) in another window cannot ride along.
      const existing = ctx.store.getSchedule(need("id"));
      if (!existing) throw clientError("Scheduled task not found", "找不到这个定时任务", "not_found");
      const saved = ctx.saveSchedule({ ...existing, enabled: bool("enabled") === true });
      return { schedule: listed(saved) };
    },
    delete_schedule: ({ need }) => {
      const id = need("id");
      const gone = ctx.store.getSchedule(id)?.editedIn;
      if (!ctx.store.deleteSchedule(id)) throw clientError(`Scheduled task not found: ${id}`, `找不到这个定时任务：${id}`, "not_found");
      clearRoutineFailureStreak(ctx.store, id);
      refreshRoutineSecretNotices(ctx, client.userId, gone);
      return { deleted: id };
    },
    run_schedule: async ({ bool, need }) => {
      const id = need("id");
      if (bool("precheckOnly")) return await ctx.scheduler.runPrecheckOnly(id, client.language);
      const job = ctx.scheduler.runNow(id);
      if (bool("wait")) return await job;
      void job.catch((error) => console.error(`routine ${id} failed:`, error));
      return { started: true, id };
    },
    schedule_runs: ({ typed, need }) => {
      const id = need("id");
      const limit = typed("limit", "number");
      return { runs: ctx.store.listScheduleRuns(id, limit ?? 20) };
    },
    schedule_history: ({ typed }) => ({ runs: ctx.store.scheduleHistory(client.userId, typed("since", "number") ?? 0) }),
    schedule_run: ({ typed }) => {
      const run = ctx.store.getScheduleRun(typed("run", "number") as number);
      if (!run) throw clientError("Run record not found", "找不到这条运行记录", "not_found");
      return { run };
    },
  };
}
