// A command sent while the server restarts (an update holds it, then it is down for some seconds) is refused with
// `restarting` and nothing is recorded under its key. It waits here and is sent again with the same key until the
// server answers; once it was held, a dropped connection is part of the same wait (a second arrival is `duplicate`).
import type { CommandResult } from "./clientTypes.ts";

/** `unsent`: it never left this app (no connection). */
export type Attempt = CommandResult | { status: "restarting" | "unsent"; error?: string };

export async function whileRestarting(
  attempt: () => Promise<Attempt>,
  { waitMs = 2000, limitMs = 16 * 60_000, now = Date.now }: { waitMs?: number; limitMs?: number; now?: () => number } = {},
): Promise<CommandResult> {
  const deadline = now() + limitMs;
  let held = false;
  for (;;) {
    const result = await attempt();
    if (result.status === "accepted" || result.status === "duplicate") return result;
    if (result.status === "restarting") held = true;
    // The server's own refusal ends the wait; so does anything before it was ever held.
    else if (result.status === "failed") return result;
    else if (result.status === "unknown" && !held) return result;
    else if (!held) return { status: "failed", error: result.error ?? "", ...(result.status === "unsent" ? { unsent: true } : {}) };
    if (now() >= deadline) return { status: "unknown", error: result.error ?? "" };
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}
