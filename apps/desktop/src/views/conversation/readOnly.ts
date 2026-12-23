// Which conversations are only looked at. No React.
import type { ConversationInfo } from "../../client.ts";
import { isRunConversation } from "../../navigation.ts";

/** A routine's run, and what is left of a removed assistant. A finished task is not one: writing in it goes on with it. */
export const isReadOnly = (id: string, info: Pick<ConversationInfo, "kind" | "setup"> | undefined): boolean =>
  isRunConversation(id) || (info?.kind === "assistant" && info.setup === "archived");
