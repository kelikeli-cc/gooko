// The person's own messages that no agent got come back into the conversation's composer: what a Stop took out of the
// queue (from whichever button), and what a conversation shows as unsent. The host keeps each until this app says it has
// it (`dismissUnsent`), so the draft is written first.
import type { GookoClient, QueuedMessage } from "./client.ts";
import { draftStore } from "./drafts.ts";

export function takeBack(client: GookoClient, conversation: string, messages: readonly QueuedMessage[]): void {
  // One the draft has no room for stays with the host, shown as unsent.
  const taken = draftStore.putBack(conversation, messages);
  if (taken.length === 0) return;
  client.dismissUnsent(
    conversation,
    taken.map((message) => message.id),
  );
}

/** Resolves with the messages that came back. */
export async function stopConversation(client: GookoClient, conversation: string): Promise<readonly QueuedMessage[]> {
  const result = await client.command(conversation, { type: "abort" });
  if (result.status === "failed" || result.status === "unknown") client.showError(result.error);
  const back = result.status === "accepted" ? (result.dropped ?? []) : [];
  takeBack(client, conversation, back);
  return back;
}
