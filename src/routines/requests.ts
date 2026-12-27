// What the apps ask about routines: listing, saving, running and switching them, their runs, and what they may use.

import { clientError } from "../client-errors.ts";
import { makeParamHelpers, unknownRequest } from "../gooko/helpers.ts";
import type { GookoRequestContext, RequestCall } from "../gooko/requests.ts";
import type { ScheduleDelivery, ScheduleInfo, ScheduleKind } from "../protocol.ts";
import type { MethodsIn } from "../shared/methods.ts";
import { localizeBuiltinSchedule } from "./builtins.ts";
import { clearRoutineFailureStreak, hasEnded, upcomingRuns } from "./scheduler.ts";
import { allowRoutineSecrets, refreshRoutineSecretNotices, withMissingSecrets } from "./secrets.ts";

export async function handleRoutineRequest(ctx: GookoRequestContext, method: MethodsIn<"routines">, { params, client }: RequestCall): Promise<unknown> {
  const { typed, str, bool, strings, need } = makeParamHelpers(params);
  /** As the apps list it. */
  const listed = (schedule: ScheduleInfo): ScheduleInfo => ({
    ...withMissingSecrets(ctx, localizeBuiltinSchedule(schedule, client.language)),
    upcoming: upcomingRuns(schedule),
    ...(hasEnded(schedule) ? { ended: true } : {}),
  });
  switch (method) {
    case "list_schedules":
      return {
        schedules: ctx.store
          .listSchedules()
          .filter((s) => s.userId === client.userId)
          .map(listed),
      };
    case "save_schedule": {
      const schedule = ctx.saveSchedule({
        id: str("id"),
        userId: client.userId,
        name: need("name"),
        description: str("description"),
        enabled: bool("enabled"),
        kind: need("kind") as ScheduleKind,
        cronExpr: str("cronExpr"),
        runAt: typed("runAt", "number") as number | undefined,
        untilAt: typed("untilAt", "number") as number | undefined,
        timezone: str("timezone"),
        project: str("project"),
        assistant: str("assistant"),
        prompt: str("prompt") ?? "",
        precheckScript: str("precheckScript"),
        model: str("model"),
        thinking: str("thinking"),
        delivery: str("delivery") as ScheduleDelivery | undefined,
        timeoutMinutes: typed("timeoutMinutes", "number") as number | undefined,
        notifyLimit: typed("notifyLimit", "number") as number | undefined,
        timeSensitive: bool("timeSensitive"),
        secrets: strings("secrets"),
      });
      refreshRoutineSecretNotices(ctx, client.userId);
      return { schedule: listed(schedule) };
    }
    case "allow_schedule_secrets": {
      const names = strings("names");
      if (!names?.length) throw new Error("names is required");
      const updated = allowRoutineSecrets(ctx, need("id"), names);
      return { schedule: listed(updated) };
    }
    case "set_schedule_enabled": {
      // Only the switch: a stale copy of the rest (secrets, prompt) in another window cannot ride along.
      const existing = ctx.store.getSchedule(need("id"));
      if (!existing) throw clientError("Scheduled task not found", "找不到这个定时任务");
      const saved = ctx.saveSchedule({ ...existing, enabled: bool("enabled") === true });
      return { schedule: listed(saved) };
    }
    case "delete_schedule": {
      const id = need("id");
      const gone = ctx.store.getSchedule(id)?.editedIn;
      if (!ctx.store.deleteSchedule(id)) throw clientError(`Scheduled task not found: ${id}`, `找不到这个定时任务：${id}`);
      clearRoutineFailureStreak(ctx.store, id);
      refreshRoutineSecretNotices(ctx, client.userId, gone);
      return { deleted: id };
    }
    case "run_schedule": {
      const id = need("id");
      if (bool("precheckOnly")) return await ctx.scheduler.runPrecheckOnly(id, client.language);
      const job = ctx.scheduler.runNow(id);
      if (bool("wait")) return await job;
      void job.catch((error) => console.error(`routine ${id} failed:`, error));
      return { started: true, id };
    }
    case "schedule_runs": {
      const id = need("id");
      const limit = typed("limit", "number") as number | undefined;
      return { runs: ctx.store.listScheduleRuns(id, limit ?? 20) };
    }
    case "schedule_history":
      return { runs: ctx.store.scheduleHistory(client.userId, (typed("since", "number") as number | undefined) ?? 0) };
    case "schedule_run": {
      const run = ctx.store.getScheduleRun(typed("run", "number") as number);
      if (!run) throw clientError("Run record not found", "找不到这条运行记录");
      return { run };
    }
    default:
      return unknownRequest(method);
  }
}
