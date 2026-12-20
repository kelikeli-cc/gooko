// A routine's daily notification limit (`ScheduleInfo.notifyLimit`, 1–20 on the server; src/routines/scheduler.ts).

export const MAX_NOTIFY_LIMIT = 20;

/**
 * What a save sends for the field: the number when it is one the server takes, else 0, which clears the limit (a save
 * that leaves the field out keeps the old one, so "no limit" has to be said).
 */
export function notifyLimitParam(value: number | null | undefined): number {
  return value !== null && value !== undefined && Number.isInteger(value) && value >= 1 && value <= MAX_NOTIFY_LIMIT ? value : 0;
}
