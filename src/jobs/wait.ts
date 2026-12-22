// A turn that can only go on with a background command's result waits for it (`job_status` with `wait_seconds`), instead
// of sleeping in bash and looking at the log. Memory only: nothing waits across a restart.
import { setTimeout as sleep } from "node:timers/promises";
import type { ConversationRow } from "../store.ts";
import type { Jobs } from "./jobs.ts";

/** Shorter than the five minutes a coding session's prompt cache lives, so the request after a wait still finds it. */
export const MAX_WAIT_SECONDS = 270;
const LOOK_MS = 500;

/** `ended`: there is news, or `id` is over; `none`: nothing runs that would tell its end; `limit`: time is up, the turn is over, or Gooko restarts. */
export type WaitOutcome = "ended" | "none" | "limit";

export async function waitForEnd(jobs: Jobs, row: ConversationRow, id: string | undefined, ms: number): Promise<WaitOutcome> {
  const until = Date.now() + Math.min(ms, MAX_WAIT_SECONDS * 1000);
  if (id) jobs.find(row, id); // an unknown id is an error at once
  for (;;) {
    jobs.refreshConversation(row.id);
    const list = jobs.list(row);
    if (list.some((job) => job.state !== "running" && !job.told && !job.claimed)) return "ended";
    if (id && jobs.find(row, id).state !== "running") return "ended";
    if (!id && !list.some((job) => job.state === "running" && job.notify !== "none")) return "none";
    if (jobs.waitOver(row.id) || Date.now() >= until) return "limit";
    await sleep(LOOK_MS, undefined, { ref: false });
  }
}
