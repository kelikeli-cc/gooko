// The app icon's number as the connected apps are told it (src/server-badges.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { appBadges } from "../src/server-badges.ts";

type Client = Parameters<ReturnType<typeof appBadges<object>>["first"]>[1];

test("each app is told the count when it moves, without what it has on screen, and nothing when it does not", async () => {
  const unread = new Map([
    ["alice", new Set(["main", "pip"])],
    ["bob", new Set<string>()],
  ]);
  const mac = { name: "mac" };
  const phone = { name: "phone" };
  const bobs = { name: "bobs" };
  const live = new Map<object, Client>([
    [mac, { userId: "alice", state: "focused", activeConversationId: "main" }],
    [phone, { userId: "alice", state: "away", activeConversationId: "main" }],
    [bobs, { userId: "bob", state: "focused", activeConversationId: null }],
  ]);
  const sent: [object, number][] = [];
  const badges = appBadges<object>({
    live,
    count: (userId, onScreen) => [...unread.get(userId)!].filter((id) => id !== onScreen).length,
    send: (socket, badge) => sent.push([socket, badge]),
    delayMs: 1,
  });
  const settle = () => new Promise((r) => setTimeout(r, 15));
  // Focused on one of the two: only the other counts. Away with it open: both do.
  assert.deepEqual(
    [mac, phone, bobs].map((socket) => badges.first(socket, live.get(socket)!)),
    [1, 2, 0],
  );
  badges.changed();
  await settle();
  assert.deepEqual(sent, [], "the welcome said it already");

  unread.get("alice")!.delete("pip");
  badges.changed();
  badges.changed();
  await settle();
  assert.deepEqual(sent.splice(0), [
    [mac, 0],
    [phone, 1],
  ]);

  // Turned away with the reply still unread: it counts again.
  live.set(mac, { userId: "alice", state: "present", activeConversationId: "main" });
  badges.changed();
  await settle();
  assert.deepEqual(sent.splice(0), [[mac, 1]]);

  unread.get("alice")!.clear();
  badges.changed();
  badges.stop();
  await settle();
  assert.deepEqual(sent, [], "stopped with the server");
});
