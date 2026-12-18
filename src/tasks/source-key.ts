// One key for one thing out there: a suggestion and a task made from the same
// pull request, message, ticket or mail get the same `source_key`, whichever routine saw it and however it wrote it
// down. The server works the key out; a model only says which app and which id, or gives the link it was shown.

export interface SourceInput {
  /** The app it is in, as the tool that showed it is called: github, slack, jira, linear, mail, calendar… */
  readonly app?: string;
  /** Its id there: `owner/repo#12`, a channel and a message's time, a ticket's key, a mail conversation's id. */
  readonly id?: string;
  /** A reply in a thread: the id of the thread's first message (the thread is the thing, not each reply). */
  readonly thread?: string;
  /** Its https address, exactly as the tool that showed it gave it. */
  readonly link?: string;
}

export interface Source {
  /** `<app>:<id>`, the same for every way of writing the same thing; undefined when nothing identifies it. */
  readonly key?: string;
  readonly app?: string;
  readonly link?: string;
}

// A Map, not an object: the name comes from a model, and `constructor` is a name too.
const APPS = new Map([
  ["gh", "github"],
  ["github", "github"],
  ["github.com", "github"],
  ["slack", "slack"],
  ["jira", "jira"],
  ["atlassian", "jira"],
  ["linear", "linear"],
  ["mail", "mail"],
  ["email", "mail"],
  ["gmail", "mail"],
  ["outlook", "mail"],
  ["calendar", "calendar"],
  ["gcal", "calendar"],
  ["google calendar", "calendar"],
]);

const appOf = (raw: string): string => {
  const name = raw.trim().toLowerCase();
  return APPS.get(name) ?? name.replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
};

/** Query parameters that say how one got to a page, not which page it is. */
const TRACKING = /^(utm(_.*)?|fbclid|gclid|mc_[a-z]+|ref|ref_src|source|share|si)$/i;

/** A Slack message's time as its API gives it (`1700000000.123456`), from that or from a link's `p1700000000123456`. */
const slackTime = (raw: string): string | undefined => {
  // The time alone, or after its channel (`C0AB12CD/1765432100.123456`), as a thread is sometimes given.
  const text =
    raw
      .trim()
      .split(/[/:\s]+/)
      .at(-1) ?? "";
  if (/^\d{10}\.\d{6}$/.test(text)) return text;
  const packed = /^p?(\d{10})(\d{6})$/.exec(text);
  return packed ? `${packed[1]}.${packed[2]}` : undefined;
};

/** `owner/repo#12` from that, from `owner/repo/pull/12` or `owner/repo/issues/12`. */
const githubId = (raw: string): string | undefined => {
  const found = /^\/?([\w.-]+)\/([\w.-]+?)(?:#|\/(?:pull|pulls|issues)\/)(\d+)\b/.exec(raw.trim());
  return found ? `${found[1]}/${found[2]}#${found[3]}`.toLowerCase() : undefined;
};

const TICKET = /\b([A-Za-z][A-Za-z0-9]{1,9}-\d+)\b/;

function idOf(app: string, id: string, thread?: string): string | undefined {
  const text = id.trim();
  if (!text) return undefined;
  if (app === "github") return githubId(text) ?? text.toLowerCase();
  if (app === "slack") {
    // `C123/1700000000.123456`, `C123:p1700000000123456`: the channel and the time, the thread's when it is a reply.
    const [channel, time] = text.split(/[/:\s]+/);
    const at = slackTime(thread ?? "") ?? slackTime(time ?? "");
    return channel && at ? `${channel.toUpperCase()}:${at}` : text;
  }
  if (app === "jira" || app === "linear") return (TICKET.exec(text)?.[1] ?? text).toUpperCase();
  // A mail conversation, a calendar event, a document: the id the app gives, a thread's over a message's.
  return (thread?.trim() || text).replace(/\s+/g, "");
}

/** What a link itself shows; `thread`: the thread's first message, when the link is a reply's and does not say. */
function fromLink(link: string, thread?: string): { app: string; id: string } | undefined {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const name = url.hostname.toLowerCase().replace(/^www\./, "");
  // With its port, when it has one: two services on one machine are two places.
  const host = url.port ? `${name}:${url.port}` : name;
  const path = url.pathname.replace(/\/+$/, "");
  if (host === "github.com") {
    const id = githubId(path);
    if (id) return { app: "github", id };
  }
  if (host.endsWith(".slack.com")) {
    const found = /^\/archives\/([A-Za-z0-9]+)\/(p\d{16})/.exec(path);
    const at = found && (slackTime(url.searchParams.get("thread_ts") ?? "") ?? slackTime(thread ?? "") ?? slackTime(found[2]!));
    if (found && at) return { app: "slack", id: `${found[1]!.toUpperCase()}:${at}` };
  }
  if (host.endsWith(".atlassian.net")) {
    const key = /\/browse\/([A-Za-z][A-Za-z0-9]{1,9}-\d+)/.exec(path)?.[1] ?? TICKET.exec(url.searchParams.get("selectedIssue") ?? "")?.[1];
    if (key) return { app: "jira", id: key.toUpperCase() };
  }
  if (host === "linear.app") {
    const key = /\/issue\/([A-Za-z][A-Za-z0-9]{1,9}-\d+)/.exec(path)?.[1];
    if (key) return { app: "linear", id: key.toUpperCase() };
  }
  if (host === "mail.google.com") {
    // The conversation's id is the last part of the fragment (`#inbox/<id>`, sometimes with a query of its own).
    const id = /\/([A-Za-z0-9_-]{12,})$/.exec(url.hash.replace(/\?.*$/, ""))?.[1];
    // A mailbox with no conversation in the link is no one thing: every mail would share its key.
    return id ? { app: "mail", id } : undefined;
  }
  if (host === "docs.google.com") {
    const id = /\/d\/([A-Za-z0-9_-]{12,})/.exec(path)?.[1];
    if (id) return { app: "gdoc", id };
  }
  // Anything else: the page itself. Its query stays (a calendar event, a wiki page are told apart by it), in one
  // order and without what only says how one got there; the fragment goes.
  const query = [...url.searchParams.entries()]
    .filter(([name]) => !TRACKING.test(name))
    .map(([name, value]) => `${name}=${value}`)
    .sort()
    .join("&");
  return { app: "link", id: `${host}${path === "" ? "/" : path}${query ? `?${query}` : ""}` };
}

/** The key, the app and the link of a source as a tool was given it. Never throws: what cannot be read has no key. */
export function sourceOf(input: SourceInput | string | undefined): Source {
  if (!input) return {};
  const given: SourceInput = typeof input === "string" ? { link: input } : input;
  const isLink = (value: unknown): value is string => typeof value === "string" && /^https?:\/\/\S+$/.test(value.trim());
  // A link written where the id goes is still the link.
  const rawLink = isLink(given.link) ? given.link.trim() : isLink(given.id) ? given.id.trim() : undefined;
  const thread = typeof given.thread === "string" ? given.thread : undefined;
  const linked = rawLink ? fromLink(rawLink, thread) : undefined;
  const app = typeof given.app === "string" && given.app.trim() ? appOf(given.app) : undefined;
  const id = app && typeof given.id === "string" && !isLink(given.id) ? idOf(app, given.id, thread) : undefined;
  // A link of an app known here says exactly what the thing is, and is copied rather than composed: it comes first
  // (a model that gives both tends to make the id up from the channel's name). Then the app and id; then any link's page.
  const named = linked && linked.app !== "link" ? linked : app && id ? { app, id } : linked;
  return {
    ...(named ? { key: `${named.app}:${named.id}`, app: named.app } : app ? { app } : {}),
    ...(rawLink ? { link: rawLink } : {}),
  };
}
