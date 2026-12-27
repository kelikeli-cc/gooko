// Schedule and run writes of the Store that need more than one line of SQL.
import type { DatabaseSync } from "node:sqlite";
import type { ScheduleHistoryRun, ScheduleInfo, ScheduleRunInfo, ScheduleRunStatus } from "../protocol.ts";
import { asRows, type ScheduleRunSql, toScheduleRun } from "../store-format.ts";

export type ScheduleRow = Omit<ScheduleInfo, "createdAt" | "updatedAt" | "lastRunAt" | "lastStatus" | "lastSummary" | "upcoming" | "ended">;

const MAX_SKIPPED_RUNS_PER_SCHEDULE = 20;

export function writeSchedule(db: DatabaseSync, row: ScheduleRow): void {
  const now = Date.now();
  db.prepare(
    `INSERT INTO schedules (id, user_id, name, description, enabled, kind, cron_expr, run_at, until_at, timezone, project, assistant, prompt, precheck_script, model, thinking, delivery, notify_limit, time_sensitive, secrets, timeout_minutes, builtin, next_run_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         enabled = excluded.enabled,
         kind = excluded.kind,
         cron_expr = excluded.cron_expr,
         run_at = excluded.run_at,
         until_at = excluded.until_at,
         timezone = excluded.timezone,
         project = excluded.project,
         assistant = excluded.assistant,
         prompt = excluded.prompt,
         precheck_script = excluded.precheck_script,
         model = excluded.model,
         thinking = excluded.thinking,
         delivery = excluded.delivery,
         notify_limit = excluded.notify_limit,
         time_sensitive = excluded.time_sensitive,
         secrets = excluded.secrets,
         timeout_minutes = excluded.timeout_minutes,
         next_run_at = excluded.next_run_at,
         updated_at = excluded.updated_at`,
  ).run(
    row.id,
    row.userId,
    row.name,
    row.description,
    row.enabled ? 1 : 0,
    row.kind,
    row.cronExpr ?? null,
    row.runAt ?? null,
    row.untilAt ?? null,
    row.timezone,
    row.project ?? null,
    row.assistant ?? null,
    row.prompt,
    row.precheckScript ?? null,
    row.model ?? null,
    row.thinking ?? null,
    row.delivery,
    row.notifyLimit ?? null,
    row.timeSensitive ? 1 : null,
    row.secrets?.length ? JSON.stringify(row.secrets) : null,
    row.timeoutMinutes,
    row.builtin ?? null,
    row.nextRunAt,
    now,
    now,
  );
}

export function finishScheduleRunRow(
  db: DatabaseSync,
  runId: number,
  patch: {
    finishedAt: number;
    status: ScheduleRunStatus;
    summary?: string;
    result?: string;
    conversationId?: string;
    notified?: boolean;
    /** Queues the result for this conversation in the same write, so a crash cannot lose it. */
    deliverTo?: string;
  },
): void {
  db.prepare(
    `UPDATE schedule_runs SET finished_at = ?, status = ?, summary = ?, result = ?, conversation_id = COALESCE(?, conversation_id), notified = ?,
         target_conversation = COALESCE(?, target_conversation), delivery_state = CASE WHEN ? IS NULL THEN delivery_state ELSE 'pending' END WHERE id = ?`,
  ).run(
    patch.finishedAt,
    patch.status,
    patch.summary ?? null,
    patch.result ?? null,
    patch.conversationId ?? null,
    patch.notified ? 1 : 0,
    patch.deliverTo ?? null,
    patch.deliverTo ?? null,
    runId,
  );
  if (patch.status === "skipped") {
    // Keep every run row faithful while preventing high-frequency precheck skips from drowning run history.
    const row = db.prepare("SELECT schedule_id FROM schedule_runs WHERE id = ?").get(runId) as { schedule_id: string } | undefined;
    if (row) {
      db.prepare(
        `DELETE FROM schedule_runs
         WHERE schedule_id = ? AND status = 'skipped'
           AND id NOT IN (SELECT id FROM schedule_runs WHERE schedule_id = ? AND status = 'skipped' ORDER BY started_at DESC, id DESC LIMIT ?)`,
      ).run(row.schedule_id, row.schedule_id, MAX_SKIPPED_RUNS_PER_SCHEDULE);
    }
  }
}

/**
 * What a person's routines ran since then, oldest first. Without the runs their precheck skipped: only the last of
 * those are kept, so counting them would say less than was so.
 */
export function scheduleHistoryRows(db: DatabaseSync, userId: string, since: number): ScheduleHistoryRun[] {
  const rows = asRows<{ schedule: string; at: number; status: ScheduleRunStatus }>(
    db
      .prepare(
        `SELECT r.schedule_id AS schedule, r.started_at AS at, r.status AS status
       FROM schedules s JOIN schedule_runs r ON r.schedule_id = s.id AND r.started_at >= ?
       WHERE s.user_id = ? AND r.status NOT IN ('skipped', 'running') ORDER BY r.started_at`,
      )
      .all(since, userId),
  );
  return rows.map(({ schedule, at, status }) => ({ schedule, at, ...(status === "error" || status === "blocked" ? { amiss: true as const } : {}) }));
}

/**
 * Hands out the results waiting for a conversation, oldest first, and marks them as being sent. One handed out but
 * not stored after a while (the child died in between) is handed out again; storing it marks it delivered.
 */
export function takeScheduleRunDeliveryRows(db: DatabaseSync, target: string, now: number, retryAfterMs: number): ScheduleRunInfo[] {
  const rows = asRows<ScheduleRunSql>(
    db
      .prepare(
        "SELECT * FROM schedule_runs WHERE target_conversation = ? AND delivery_state IN ('pending', 'sending') AND (delivery_state = 'pending' OR delivery_at < ?) ORDER BY id",
      )
      .all(target, now - retryAfterMs),
  );
  const mark = db.prepare("UPDATE schedule_runs SET delivery_state = 'sending', delivery_at = ? WHERE id = ?");
  for (const row of rows) mark.run(now, row.id);
  return rows.map(toScheduleRun);
}
