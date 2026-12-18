import assert from "node:assert/strict";
import { test } from "node:test";
import { CuaSessions } from "../src/computer-sessions.ts";

function fakeClient() {
  const calls: [string, Record<string, unknown>][] = [];
  let endedOnce = false;
  return {
    calls,
    endNext: () => {
      endedOnce = true;
    },
    listTools: async () => [
      { name: "click", inputSchema: { properties: { pid: {}, session: {} } } },
      { name: "get_screen_size", inputSchema: { properties: {} } },
    ],
    callTool: async (name: string, args: Record<string, unknown>) => {
      calls.push([name, args]);
      if (endedOnce && name === "click") {
        endedOnce = false;
        return { isError: true, content: [{ type: "text", text: "session_ended" }] };
      }
      return { isError: false };
    },
  };
}

test("each conversation acts in its own named cua-driver session, which the agent cannot pick", async () => {
  const labels: Record<string, string> = { a: "Alice · 修登录页", b: "Alice · 修登录页", c: "Bob · Mochi" };
  const sessions = new CuaSessions((id) => labels[id] ?? id);
  const client = fakeClient();
  await sessions.call(client, "a", "click", { pid: 1, session: "theirs" });
  await sessions.call(client, "b", "click", { pid: 1 });
  await sessions.call(client, "c", "get_screen_size", {});
  const clicks = client.calls.filter(([name]) => name === "click").map(([, args]) => args.session);
  assert.deepEqual(clicks, ["Alice · 修登录页", "Alice · 修登录页 2"]);
  assert.deepEqual(client.calls.find(([name]) => name === "get_screen_size")?.[1], {});
  assert.equal(client.calls.filter(([name]) => name === "start_session").length, 2);

  // The driver ended it (idle): started again and the call retried once.
  client.endNext();
  await sessions.call(client, "a", "click", { pid: 2 });
  assert.deepEqual(
    client.calls.slice(-3).map(([name]) => name),
    ["click", "start_session", "click"],
  );

  await sessions.end("a");
  assert.deepEqual(client.calls.at(-1), ["end_session", { session: "Alice · 修登录页" }]);
});
