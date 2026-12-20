// Pure types, prompt builders, and shell/URL formatting helpers for session workspace views.
import type { PrInfo, SessionCommitInfo, SessionRunnerState, SessionWorkspace, SetupProgress } from "../../client.ts";
import { t } from "../../i18n.ts";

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
    pr?: PrInfo;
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

// These go out as the person's own message, so in the interface language (session.prompt.* in the locale files): the
// reply language follows their messages.

function workspaceNote(data?: SessionInfoData): string {
  if (!data?.cwd || !data.primaryCwd || data.cwd === data.primaryCwd) return "";
  return t("session.prompt.workspace", { path: data.cwd });
}

export function buildPrPrompt(data?: SessionInfoData): string {
  const base = data?.base ? t("session.prompt.base", { branch: data.base }) : "";
  return t("session.prompt.pr", { dir: workspaceNote(data), base });
}

export function buildFixCiPrompt(pr: PrInfo, data?: SessionInfoData): string {
  const failed = pr.checks?.items.filter((c) => c.status === "fail") ?? [];
  const list = failed.map((c) => `- ${c.name}${c.url ? ` (${c.url})` : ""}`).join("\n");
  return t("session.prompt.fixCi", { pr: pr.number, url: pr.url, dir: workspaceNote(data), list: list || t("session.prompt.fixCiNoList", { url: pr.url }) });
}

export function buildReviewFeedbackPrompt(pr: PrInfo, data?: SessionInfoData): string {
  return t("session.prompt.reviewFeedback", { pr: pr.number, url: pr.url, dir: workspaceNote(data) });
}

export function buildResolveConflictsPrompt(pr: PrInfo, base?: string, data?: SessionInfoData): string {
  const target = base || pr.baseRef || t("session.prompt.baseFallback");
  return t("session.prompt.conflicts", { pr: pr.number, url: pr.url, dir: workspaceNote(data), base: target });
}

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
