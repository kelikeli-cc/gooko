// A routine's run of failures is told to its person once (src/gooko.ts `onFailureStreak`): a marker in kv remembers it
// was told until a run goes well. A blocked run (`report_routine_issue`) the next run may get through by itself only
// counts once it happens twice in a row; one with no next run (a one-off, a follow-up's last check) is told at once.
import type { ScheduleRunStatus } from "../protocol.ts";
import type { Store } from "../store.ts";

const key = (id: string) => `routine_fail_streak:${id}`;
const TOLD = "1";
const BLOCKED_ONCE = "blocked";

/** Resets the once-per-streak failure notification marker (e.g. after editing or deleting a routine). */
export function clearRoutineFailureStreak(store: Store, id: string): void {
  store.kvSet(key(id), "");
}

/** Records a scheduled run's outcome; what to tell the person now, if anything. */
export function failureStreakAlert(
  store: Store,
  id: string,
  status: Exclude<ScheduleRunStatus, "running" | "skipped">,
  retryable?: boolean,
): "blocked" | "error" | undefined {
  const marker = store.kvGet(key(id)) ?? "";
  if (status === "ok" || status === "notified") {
    if (marker) store.kvSet(key(id), "");
    return undefined;
  }
  if (marker === TOLD) return undefined;
  if (status === "blocked" && retryable !== false && marker !== BLOCKED_ONCE) {
    store.kvSet(key(id), BLOCKED_ONCE);
    return undefined;
  }
  store.kvSet(key(id), TOLD);
  return status === "blocked" ? "blocked" : "error";
}
