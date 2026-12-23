import { pick } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import { personLanguage } from "../reply-language.ts";
import { SETUP_CUT_OFF } from "../sessions/lifecycle.ts";
import type { ConversationRow, Store } from "../store.ts";
import { reportsToOwner } from "./helpers.ts";

/**
 * Leftover background runs and orphaned assistant conversations are archived. Setups cut off by the restart are not
 * resumed: the half-made worktree is left for the owner to look at, and their owner conversation is told.
 * First prompts nobody sends any more are offered for resending, unless they already reached the conversation.
 */
export function settleAfterRestart(home: GookoHome, store: Store, activeAssistants: ReadonlySet<string>): void {
  const cutOff: ConversationRow[] = [];
  for (const row of store.listConversations()) {
    if ((row.kind === "run" || (row.kind === "assistant" && !activeAssistants.has(row.id))) && row.status !== "archived") {
      store.setStatus(row.id, "archived");
      store.files.replaceAvatarRef(row.id, undefined);
      store.files.deleteTemporaryConversationRefs(row.id);
      continue;
    }
    if (row.status !== "preparing") continue;
    store.setStatus(row.id, "failed", pick(SETUP_CUT_OFF, personLanguage(home, store, row.userId)));
    cutOff.push(row);
    // What was sent to it while its folder was being set up again reaches nobody by itself: shown as not sent.
    for (const command of store.undeliveredCommands(row.id, new Set())) store.setCommandState(command.key, "interrupted");
  }
  for (const pending of store.listConversationsWithFirstMessage()) {
    const trimmed = pending.message.trim();
    const alreadyLanded = trimmed
      ? store.hasUserMessage(pending.id, trimmed)
      : Boolean(pending.files?.length && store.latestUserMessages(pending.id, 1).length > 0);
    if (alreadyLanded) store.clearFirstMessage(pending.id);
  }
  store.markFirstUnsent();
  for (const row of cutOff) {
    if (!reportsToOwner(row)) continue;
    const note = `Session "${row.title}" (${row.id}): Gooko restarted during its setup, which did not finish`;
    store.addNote(row.ownerConversation, note, row.id, row.followUp ? "action" : "info");
    if (row.followUp) store.setFollowUp(row.id, false);
  }
}
