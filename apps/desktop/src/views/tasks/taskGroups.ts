// Dates, links and titles as the task views say them. No React: tested from Node (test/desktop-tasks.test.ts).

/** The lists that have tasks or suggestions, the person's Gooko first, then as given by `order` (the assistants as the sidebar shows them). */
export function taskLists(items: readonly { readonly list: string }[], order: readonly string[]): string[] {
  const used = new Set(items.map((item) => item.list));
  return [...order.filter((id) => used.has(id)), ...[...used].filter((id) => !order.includes(id)).sort()];
}

/** A date a task is due, against today (both YYYY-MM-DD, the person's own calendar day). */
export const dueState = (dueOn: string, today: string): "overdue" | "today" | "later" => (dueOn < today ? "overdue" : dueOn === today ? "today" : "later");

/** Today as YYYY-MM-DD where the person is. */
export const localDay = (now = new Date()): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

/** Calendar day `days` from `now`, as local YYYY-MM-DD. */
export function offsetDay(days: number, now = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  return localDay(d);
}

/**
 * The next start of a working week after `now` (always 1–7 days ahead), as local YYYY-MM-DD. `weekStart` is its day,
 * Sunday 0: Monday unless the region's weekend says otherwise (`workWeekStart` in systemClock.ts).
 */
export function nextWeekStart(now = new Date(), weekStart = 1): string {
  return offsetDay(daysToWeekStart(now, weekStart), now);
}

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

/** What was typed, as a task: its first line is the title, the rest says more. */
export function titleAndSummary(text: string): { title: string; summary?: string } {
  const [first = "", ...rest] = text.trim().split("\n");
  const more = rest.join("\n").trim();
  const title = first.trim();
  // A long single line stays whole in the summary; the title is its beginning.
  if (title.length > 120) return { title: `${title.slice(0, 119)}…`, summary: text.trim() };
  return { title, ...(more ? { summary: more } : {}) };
}
