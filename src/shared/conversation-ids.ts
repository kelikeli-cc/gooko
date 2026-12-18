// What a conversation id looks like (docs/multi-user.md): lowercase letters, digits, `-` and `_`, nothing else. Ids name
// folders (sessions/, a conversation's TMPDIR) and go into GOOKO_CONVERSATION, so they must be safe in a path
// and in a PATH-like list: a `:` there splits it, and a venv, `npm run` or make in that folder fails. Sessions and runs
// are `[a-z0-9-]` (slugs); `_` marks the long-lived ones, so one is never taken for the other. Shared with the desktop
// app; iOS keeps the same prefixes (apps/ios/Gooko/Store/ConversationIds.swift).

/** Every conversation id. */
export const CONVERSATION_ID = /^[a-z0-9][a-z0-9_-]{0,199}$/;

export const isConversationId = (id: string): boolean => CONVERSATION_ID.test(id);

const MAIN_PREFIX = "main_";
const ASSISTANT_PREFIX = "assistant_";

/** A person's own Gooko conversation: `main_<user>`. */
export const mainOf = (userId: string): string => `${MAIN_PREFIX}${userId}`;

/** Whether a conversation id is someone's own Gooko. */
export const isMainId = (id: string): boolean => id.startsWith(MAIN_PREFIX);

/** An assistant's conversation: `assistant_<user>_<slug>`. */
export const assistantConversationId = (userId: string, slug: string): string => `${ASSISTANT_PREFIX}${userId}_${slug}`;

/** The person and slug of an assistant's conversation id; undefined for any other conversation. */
export function parseAssistantConversationId(conversationId: string): { readonly userId: string; readonly slug: string } | undefined {
  const match = /^assistant_([a-z0-9][a-z0-9-]*)_([a-z0-9][a-z0-9-]*)$/.exec(conversationId);
  return match ? { userId: match[1]!, slug: match[2]! } : undefined;
}

/** Whether a conversation id is a long-lived one (a person's Gooko or an assistant), for when only the id is known. */
export const isLongTermId = (id: string): boolean => isMainId(id) || id.startsWith(ASSISTANT_PREFIX);
