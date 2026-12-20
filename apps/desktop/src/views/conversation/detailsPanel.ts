// Whether a session's details panel starts open. It shows the session's branch, changes and PR, so it opens by itself
// only for a session with a git worktree; a session in a plain folder starts with it closed. The person's last
// open/close choice (`gooko.details`) still decides for worktree sessions, and a toggle on the page always wins.
import type { ConversationInfo } from "../../client.ts";

/** The session works in a git worktree of its own: its branch, or a worktree in one of its folders. */
export function sessionHasWorktree(info: Pick<ConversationInfo, "branch" | "workspaces"> | undefined): boolean {
  return Boolean(info?.branch) || Boolean(info?.workspaces?.some((ws) => ws.worktree));
}

/**
 * The panel's state when the page opens: closed without a worktree; with one, open unless the person closed it last
 * (`stored` is "0"). `choice` is a toggle made on this page, which wins either way.
 */
export function detailsOpen(stored: string | null, hasWorktree: boolean, choice?: boolean): boolean {
  if (choice !== undefined) return choice;
  return hasWorktree && stored !== "0";
}
