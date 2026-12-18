// Pure pieces of the ⌘K palette: what each type filter asks the server for, link icons, badges, and the one line
// that says where a conversation stands.

import type { ConversationInfo, SearchResponse, SearchResultKind } from "../client.ts";
import type { LinkIconKind } from "../linkIcons.ts";

export type SearchScopeTab = "all" | "sessions" | "work" | "links" | "files" | "messages";

/** What each type asks the host for. "All" is sessions, PRs and issues, links and files; messages only on request. */
export const TAB_KINDS: Record<SearchScopeTab, readonly SearchResultKind[]> = {
  all: ["conversation", "pr", "ticket", "link", "file"],
  sessions: ["conversation"],
  work: ["pr", "ticket"],
  links: ["link"],
  files: ["file"],
  messages: ["message"],
};

const VALID_LINK_ICONS = new Set<string>([
  "github",
  "gitlab",
  "jira",
  "confluence",
  "linear",
  "figma",
  "notion",
  "slack",
  "discord",
  "googleDrive",
  "gmail",
  "youtube",
  "x",
  "dropbox",
  "airtable",
  "trello",
  "stripe",
  "supabase",
  "vercel",
  "feishu",
  "spreadsheet",
  "pdf",
  "document",
  "slides",
  "archive",
  "code",
  "image",
]);

export function normalizeIconKind(raw?: string): LinkIconKind | undefined {
  if (!raw) return undefined;
  if (raw === "doc") return "document";
  if (raw === "sheet") return "spreadsheet";
  if (raw === "slide") return "slides";
  return VALID_LINK_ICONS.has(raw) ? (raw as LinkIconKind) : undefined;
}

/** The Badge tones a PR state takes (a subset of the Badge component's). */
type PrTone = "info" | "success" | "neutral" | "danger";

export type PrBadgeKey = "session.prMerged" | "session.prOpen" | "session.prDraft" | "session.prClosed";

export function prBadge(state: string | undefined, translate: (key: PrBadgeKey) => string): { label: string; tone: PrTone } | undefined {
  if (!state) return undefined;
  if (state === "MERGED") return { label: translate("session.prMerged"), tone: "info" };
  if (state === "OPEN") return { label: translate("session.prOpen"), tone: "success" };
  if (state === "DRAFT") return { label: translate("session.prDraft"), tone: "neutral" };
  if (state === "CLOSED") return { label: translate("session.prClosed"), tone: "danger" };
  return undefined;
}

/** Where a conversation stands, in words for its second line: running, preparing, failed, or its PR. */
export function conversationState(
  info: Pick<ConversationInfo, "running" | "setup" | "pr"> | undefined,
  labels: { running: string; preparing: string; failed: string },
): string | undefined {
  if (!info) return undefined;
  if (info.running) return labels.running;
  if (info.setup === "preparing") return labels.preparing;
  if (info.setup === "failed") return labels.failed;
  return info.pr ? `PR #${info.pr.number}` : undefined;
}

/** An answer for another project or type, cut down to what the current filters would have returned. */
export function narrowResponse<T extends SearchResponse>(data: T, project: string | undefined, tab: SearchScopeTab): T {
  const kinds = new Set<string>(TAB_KINDS[tab]);
  const inProject = (p?: string) => !project || p === project;
  return {
    ...data,
    conversations: kinds.has("conversation") ? data.conversations.filter((c) => inProject(c.project)) : [],
    entities: data.entities.filter((e) => kinds.has(e.kind) && inProject(e.project)),
    messages: kinds.has("message") ? data.messages.filter((m) => inProject(m.project)) : [],
  };
}
