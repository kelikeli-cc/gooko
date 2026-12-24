// What the routine list, the timeline and the detail dialog show of a routine, apart from the server's ScheduleInfo.
import * as stylex from "@stylexjs/stylex";
import type { BadgeTone } from "@/components/ui/Badge";
import { colors } from "@/theme/tokens.stylex";

export type RunOutcome = "done" | "needs" | "blocked" | "failed" | "skipped" | "running";

/** One past run, newest first in a list. */
export type RunEntry = {
  key: string;
  at: number;
  outcome: RunOutcome;
  summary: string;
  duration?: string;
  /** After the time: by hand, caught up late. */
  note?: string;
  onOpen?: () => void;
};

export type ScheduleItem = {
  id: string;
  name: string;
  /** "Every day 09:45". */
  cadence: string;
  /** The assistant and project it works for. */
  owner?: string;
  /** Its last run and its next ones, as times. */
  runs: number[];
  paused: boolean;
  /** A run is going now (or was just started here). */
  running: boolean;
  builtin: boolean;
  last?: RunEntry;
};

export const outcomeTone: Record<RunOutcome, BadgeTone> = {
  done: "success",
  needs: "warning",
  blocked: "warning",
  failed: "warning",
  skipped: "neutral",
  running: "neutral",
};

/** The small square before a routine says how its last run went (faint before any run). */
export const markTone = stylex.create({
  done: { backgroundColor: colors.ok },
  needs: { backgroundColor: colors.dotWait },
  blocked: { backgroundColor: colors.dotWait },
  failed: { backgroundColor: colors.dotWait },
  skipped: { backgroundColor: colors.faint },
  running: { backgroundColor: colors.accent },
  none: { backgroundColor: colors.faint },
});

export const markOf = (item: ScheduleItem): keyof typeof markTone => (item.running ? "running" : (item.last?.outcome ?? "none"));
