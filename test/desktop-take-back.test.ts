// Stop from any button (the composer, the sidebar's menu) goes through `stopConversation`.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GookoClient } from "../apps/desktop/src/client.ts";
import { draftStore } from "../apps/desktop/src/drafts.ts";
import { stopConversation } from "../apps/desktop/src/takeBack.ts";

test("what a Stop returns is in that conversation's draft before the host is told to let go of it", async () => {
  const dismissed: unknown[] = [];
  const client = {
    command: async () => ({ status: "accepted", key: "s", dropped: [{ id: "k2", mode: "follow_up", text: "one more thing", createdAt: 0 }] }),
    dismissUnsent: (conversation: string, keys: readonly string[]) => dismissed.push([conversation, keys, draftStore.getText(conversation)]),
  } as unknown as GookoClient;
  await stopConversation(client, "c1");
  assert.deepEqual(dismissed, [["c1", ["k2"], "one more thing"]]);
});
