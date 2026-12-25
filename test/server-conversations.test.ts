// The list of conversations as the connected apps are told it (src/server-conversations.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationInfo, ServerMessage } from "../src/protocol.ts";
import { conversationLists } from "../src/server-conversations.ts";

const row = (id: string, userId: string, title = id) => ({ id, userId, title }) as ConversationInfo;

test("each app hears only the rows that are not as it was told, and the whole list when one came, went or moved", () => {
  const [mac, old, bobs] = [{ name: "mac" }, { name: "old" }, { name: "bobs" }];
  const live = new Map([
    [mac, { userId: "alice", protocol: 19 }],
    [old, { userId: "alice", protocol: 18 }],
    [bobs, { userId: "bob", protocol: 19 }],
  ]);
  const sent: [string, string, string[]][] = [];
  const lists = conversationLists<{ name: string }>({
    live,
    send: (socket, payload) => {
      const message = JSON.parse(payload) as Extract<ServerMessage, { t: "conversations" }>;
      sent.push([socket.name, message.t, message.conversations.map((c) => c.title)]);
    },
  });
  const [a, b, c] = [row("a", "alice"), row("b", "alice"), row("c", "bob")];
  lists.first(mac, [a, b]);
  lists.first(old, [a, b]);
  lists.first(bobs, [c]);
  const told = (...conversations: ConversationInfo[]) => {
    lists.changed(conversations);
    return sent.splice(0);
  };
  assert.deepEqual(told({ ...a }, b, c), [], "the welcome said it already");

  const named = row("b", "alice", "Fix the header");
  assert.deepEqual(told(a, named, c), [
    ["mac", "conversations_changed", ["Fix the header"]],
    ["old", "conversations", ["a", "Fix the header"]],
  ]);
  assert.deepEqual(told(a, named, c), []);

  assert.deepEqual(told(named, a, c)[0], ["mac", "conversations", ["Fix the header", "a"]], "it moved");
  assert.deepEqual(told(a, c)[0], ["mac", "conversations", ["a"]], "it went");
  assert.deepEqual(told(a, row("d", "bob"), c), [["bobs", "conversations", ["d", "c"]]], "one came");

  // An app that shows a row read which is not is told it again, with the next change of any.
  lists.doubt("alice", "a");
  assert.deepEqual(told(a, row("d", "bob"), c), [
    ["mac", "conversations_changed", ["a"]],
    ["old", "conversations", ["a"]],
  ]);
  assert.deepEqual(told(a, row("d", "bob"), c), []);

  // Two apps that were last told different things each hear what is new to them.
  lists.first(mac, [row("a", "alice", "older")]);
  assert.deepEqual(told(a, row("d", "bob"), c), [["mac", "conversations_changed", ["a"]]]);
});
