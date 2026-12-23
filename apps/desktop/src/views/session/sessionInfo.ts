// Pure types and shell/URL formatting helpers for session workspace views.
import type { PrTone, SessionStep, SessionStepKind } from "../../../../../src/protocol.ts";
import type { PrInfo, SessionCommitInfo, SessionRunnerState, SessionWorkspace, SetupProgress } from "../../client.ts";

export type SessionDetailsTab = "changes" | "branch";

export interface SessionInfoData {
  cwd: string;
  primaryCwd?: string;
  branch?: string | null;
  base?: string;
  worktree: boolean;
  extraDirs: string[];
  workspaces?: SessionWorkspace[];
  activeWorkspace?: string;
  availableRepos?: { repo: string; name: string; base?: string }[];
  error?: string | null;
  setupLog?: string;
  setupProgress?: SetupProgress;
  runner?: SessionRunnerState;
  hasSetupScript?: boolean;
  hasStartScript?: boolean;
  /** The session's own folder holding its worktrees (sessions made before that layout have none). */
  sessionDir?: string;
  /** First of the session's ports and how many it has. */
  port?: number;
  portSpan?: number;
  /** PR follow-up wakes the session on new feedback (off until its person turns it on). */
  prFollow?: boolean;
  /** What the work can go on with, the most pressing first, and the one to put forward. */
  steps?: SessionStep[];
  next?: SessionStepKind;
  git?: {
    branch?: string;
    head?: string;
    lastCommit?: string;
    dirty?: number;
    files?: { status: string; path: string; added?: number; removed?: number }[];
    insertions?: number;
    deletions?: number;
    ahead?: number;
    behind?: number;
    pr?: PrInfo & { tone?: PrTone };
    commits?: SessionCommitInfo[];
  };
}

/** POSIX single-quote escaping so copied SSH commands handle apostrophes, spaces, and `$` safely. */
export function shQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function buildSshCommand(serverHost: string, cwd: string): string {
  const bareHost = serverHost.replace(/^\[|\]$/g, "");
  const remote = `cd ${shQuote(cwd)} && exec $SHELL -l`;
  return `ssh -t -- ${shQuote(bareHost)} ${shQuote(remote)}`;
}

export const fileTone = (status: string): "add" | "del" | "rename" | "mod" => {
  const s = status.trim();
  if (s.includes("D") || s === "UU") return "del";
  if (s.includes("?") || s.includes("A")) return "add";
  if (s.includes("R") || s.includes("C")) return "rename";
  return "mod";
};

/** Rewrites localhost/loopback preview URLs to `serverHost` when viewing from a remote client (IPv6-safe). */
export function rewriteRunnerUrl(rawUrl: string, isLocal: boolean, serverHost?: string): string {
  if (isLocal || !serverHost) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    const h = parsed.hostname.toLowerCase();
    if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]" || h === "::" || h === "[::]") {
      const bare = serverHost.replace(/^\[|\]$/g, "");
      parsed.hostname = bare.includes(":") ? `[${bare}]` : bare;
      return parsed.toString();
    }
  } catch {}
  return rawUrl;
}
