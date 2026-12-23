// Links and days as the task views say them. No React: tested from Node (test/desktop-tasks.test.ts).

/** Days from `now` to the next `weekStart` (Sunday 0), 1 to 7: a week ahead on that day itself. */
export const daysToWeekStart = (now: Date, weekStart: number): number => (weekStart - now.getDay() + 7) % 7 || 7;

/**
 * A link as a card shows it: what it points at, not its whole address (which wraps over lines of parameters). A pull
 * request or an issue by its repository and number, a ticket by its key, anything else by its site and the end of
 * its path.
 */
export function linkLabel(link: string): string {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return link;
  }
  const host = url.hostname.replace(/^www\./, "");
  const path = url.pathname.replace(/\/+$/, "");
  const repo = host === "github.com" ? /^\/([\w.-]+)\/([\w.-]+)\/(?:pull|issues)\/(\d+)/.exec(path) : null;
  if (repo) return `GitHub · ${repo[1]}/${repo[2]}#${repo[3]}`;
  const ticket = /\/(?:browse|issue)\/([A-Za-z][A-Za-z0-9]{1,9}-\d+)/.exec(path)?.[1];
  if (ticket && (host.endsWith(".atlassian.net") || host === "linear.app"))
    return `${host.endsWith(".atlassian.net") ? "Jira" : "Linear"} · ${ticket.toUpperCase()}`;
  if (host.endsWith(".slack.com")) return `Slack · ${host.replace(/\.slack\.com$/, "")}`;
  const tail = path.split("/").filter(Boolean).at(-1) ?? "";
  const short = tail.length > 28 ? `${tail.slice(0, 27)}…` : tail;
  return short ? `${host} · ${short}` : host;
}
