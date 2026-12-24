// Search without the server: the conversations the app knows, and the messages its history cache holds.
import type { ConversationInfo, SearchConversationHit, SearchMessageHit, SearchResponse } from "../../../src/protocol.ts";
import type { LocalCacheSearchResult, SearchRequestParams } from "./clientTypes.ts";

/** What a search finds on this device. `local`: the history cache's answer, when messages were asked for. */
export function offlineSearch(
  params: SearchRequestParams,
  known: readonly ConversationInfo[],
  local: LocalCacheSearchResult | undefined,
): SearchResponse & { readonly offline: true } {
  const wantMessages = !params.kinds || params.kinds.includes("message");
  const inProject = (project: string | undefined) => !params.project || project === params.project;
  const convById = new Map(known.map((c) => [c.id, c]));
  const terms = params.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const wantConversations = params.scope !== "conversation" && (!params.kinds || params.kinds.includes("conversation"));
  const conversations: SearchConversationHit[] =
    wantConversations && terms.length > 0
      ? known
          .filter((c) => {
            if (!inProject(c.project)) return false;
            const hay = `${c.title} ${c.branch ?? ""} ${c.project ?? ""} ${c.preview ?? ""}`.toLowerCase();
            return terms.every((term) => hay.includes(term));
          })
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, 10)
          .map((c) => ({
            id: c.id,
            kind: c.kind === "assistant" ? "assistant" : c.kind === "session" ? "session" : "main",
            title: c.title || c.id,
            ...(c.project ? { project: c.project } : {}),
            ...(c.branch ? { branch: c.branch } : {}),
            archived: Boolean(c.doneAt),
            updatedAt: c.updatedAt,
            ...(c.preview ? { preview: c.preview } : {}),
            ...(c.pr ? { pr: c.pr } : {}),
          }))
      : [];
  const messages: SearchMessageHit[] = wantMessages
    ? (local?.messages ?? []).flatMap((m) => {
        const conv = convById.get(m.conversationId);
        if (!inProject(conv?.project)) return [];
        return {
          conversationId: m.conversationId,
          conversationTitle: conv?.title || m.conversationId,
          conversationKind: conv?.kind === "assistant" ? "assistant" : conv?.kind === "session" ? "session" : "main",
          ...(conv?.project ? { project: conv.project } : {}),
          archived: Boolean(conv?.doneAt),
          seq: m.seq,
          entryId: m.entryId,
          role: m.role,
          timestampMs: m.timestampMs,
          snippet: m.snippet,
          highlights: m.highlights,
        };
      })
    : [];
  return {
    query: params.query.trim(),
    tookMs: local?.tookMs ?? 0,
    conversations,
    entities: [],
    messages: messages.slice(0, params.limit),
    ...(local?.totalMessages !== undefined ? { totalMessages: local.totalMessages } : {}),
    offline: true,
  };
}
