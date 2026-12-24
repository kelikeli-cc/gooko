// What the server and the extensions hear of new entries.
import { type SessionEntry, sessionEntryToContextMessages } from "@earendil-works/pi-coding-agent";
import type { Core } from "./core.ts";

export interface Announced {
  /** An answer that did not fail. */
  answered(): void;
  /** A message of the person's, or one that counts as such. */
  asked(): void;
}

/** `entries`: in the order the conversation has them. */
export function announce(entries: readonly SessionEntry[], core: Core, { answered, asked }: Announced): void {
  for (const entry of entries) {
    if (entry.type === "message" && entry.message.role === "assistant") {
      // Its start and its text were told while it streamed.
      core.emit({ type: "message_end", message: entry.message });
      const { stopReason } = entry.message;
      if (stopReason !== "error" && stopReason !== "aborted") answered();
    } else if (entry.type === "message" || entry.type === "custom_message") {
      const [message] = sessionEntryToContextMessages(entry);
      if (!message) continue;
      if (message.role === "user") asked();
      core.emit({ type: "message_start", message });
      core.emit({ type: "message_end", message });
      void core.tell(async (runner) => {
        await runner.emit({ type: "message_start", message });
        await runner.emitMessageEnd({ type: "message_end", message });
      });
    } else if (entry.type === "custom" || entry.type === "usage" || entry.type === "context_edit") {
      core.emit({ type: "entry_appended", entry });
    }
  }
}
