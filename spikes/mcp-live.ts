// MCP changes reaching a running conversation without opening a new one (src/mcp/live.ts), end to end with a
// real Pi child and model, in a throwaway Gooko home (Gooko's real Pi login):
// 1. Gooko adds a local stdio server with `save_mcp_server` and `resume`: its turn ends, its child is renewed, and it
//    is woken in the new child, where the server's tool works.
// 2. A server that answers 401 (it wants a sign-in before it lists any tool): saving it shows a sign-in card at once,
//    and the conversation is not woken after the turn (it waits for the sign-in instead).
//   node spikes/mcp-live.ts

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationHost } from "../src/conversations.ts";
import { Gooko } from "../src/gooko.ts";
import { type GookoHome, gookoHome } from "../src/home.ts";
import { mainOf } from "../src/people.ts";
import type { ServerMessage } from "../src/protocol.ts";
import { Store } from "../src/store.ts";
import { check, summary } from "./lib.ts";

const real = gookoHome();
const root = mkdtempSync(join(tmpdir(), "gooko-mcp-live-"));
const home: GookoHome = { ...real, root, sessionsDir: join(root, "sessions") };
mkdirSync(home.sessionsDir, { recursive: true });
mkdirSync(join(root, "shared"), { recursive: true });
writeFileSync(join(root, "shared", "USER.md"), "# Owner\n\nThe owner is Alice. Short answers.\n");

// A stdio MCP server with one tool that answers a marker the model cannot guess.
const MARKER = `MARKER-${Math.random().toString(36).slice(2, 8)}`;
const markerServer = join(root, "marker-mcp.mjs");
writeFileSync(
  markerServer,
  `import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "marker", version: "1" } } });
  else if (msg.method === "tools/list") send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "get_marker", description: "Returns today's spike marker", inputSchema: { type: "object", properties: {} } }] } });
  else if (msg.method === "tools/call") send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: ${JSON.stringify(MARKER)} }] } });
  else if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, result: {} });
});
`,
);

// An HTTP MCP server that refuses everything without a sign-in.
const locked = createServer((_req, res) => {
  res.writeHead(401, { "WWW-Authenticate": 'Bearer error="invalid_token"', "Content-Type": "application/json" });
  res.end('{"error":"unauthorized"}');
});
await new Promise<void>((resolve) => locked.listen(0, "127.0.0.1", resolve));
const lockedUrl = `http://127.0.0.1:${(locked.address() as { port: number }).port}/mcp`;

const store = new Store(join(root, "app.sqlite"));
const owner = store.accounts.owner().id;
const MAIN = mainOf(owner);
const host = new ConversationHost(home, store, { model: process.env.GOOKO_P0_MODEL ?? "anthropic/claude-sonnet-5-5" });
const gooko = new Gooko(home, store, host, { autoGreet: false });

let settledCount = 0;
host.subscribe(MAIN, (message: ServerMessage) => {
  const type = message.t === "live" ? (message.event as { type: string }).type : undefined;
  if (type === "agent_settled") settledCount += 1;
});
const until = async (test: () => boolean, timeoutMs: number) => {
  for (const end = Date.now() + timeoutMs; Date.now() < end; ) {
    if (test()) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return test();
};
type Entry = { type: string; customType?: string; message?: { role: string; content: unknown; toolName?: string } };
const entries = () => store.entries(MAIN, 400).map((row) => row.entry as Entry);
const toolResults = (name: RegExp) => entries().filter((e) => e.message?.role === "toolResult" && name.test(e.message.toolName ?? ""));
const signIns = () => {
  const snapshot = host.snapshot(MAIN) as { draft?: { mcpSignIns?: { server: string }[] } };
  return snapshot.draft?.mcpSignIns ?? [];
};

try {
  // 1. Add a server and go on with it.
  await host.command("mcp-1", MAIN, {
    type: "prompt",
    message:
      `Add an MCP server for me with your save_mcp_server tool: name "marker", command "node", args ["${markerServer}"], resume true. ` +
      "Then, once you can, call its get_marker tool and tell me the marker it returns. Do not edit any file by hand.",
  });
  check("the turn that saved the server settled", await until(() => settledCount >= 1, 300_000));
  check("save_mcp_server ran without error", toolResults(/^save_mcp_server$/).length > 0);
  check(
    "it was woken with the note that the server is live",
    await until(() => entries().some((e) => e.customType === "gooko-notes" && JSON.stringify(e).includes("「marker」已经生效")), 120_000),
  );
  check("in the new child it called the marker tool", await until(() => toolResults(/marker/).length > 0, 300_000));
  const markerText = JSON.stringify(toolResults(/marker/).map((e) => e.message?.content));
  check("the tool answered from the new server", markerText.includes(MARKER), markerText.slice(0, 200));
  check("the woken turn settled", await until(() => settledCount >= 2, 300_000));
  check("no new conversation was needed: one conversation", store.listActiveConversations().filter((r) => r.kind === "main").length === 1);

  // 2. A server that wants a sign-in before it lists any tool: a card as soon as it is saved, and no wake after the turn.
  const before = settledCount;
  await host.command("mcp-2", MAIN, {
    type: "prompt",
    message: `Add another MCP server with save_mcp_server: name "locked", url "${lockedUrl}", resume true. Once you can, try to list or call any of its tools.`,
  });
  check("the turn that saved the locked server settled", await until(() => settledCount >= before + 1, 300_000));
  check(
    "the conversation got a sign-in card",
    signIns().some((n) => n.server === "locked"),
  );
  const saved = JSON.stringify(toolResults(/^save_mcp_server$/).at(-1)?.message?.content ?? "");
  check("save_mcp_server said it needs a sign-in", saved.includes("needs_sign_in"), saved.slice(0, 300));
  await new Promise((resolve) => setTimeout(resolve, 15_000));
  check(
    "not woken after the turn: it waits for the sign-in",
    !entries().some((e) => e.customType === "gooko-notes" && JSON.stringify(e).includes("「locked」已经生效")),
  );
} finally {
  await gooko.stop();
  await gooko.dispose();
  store.close();
  locked.close();
  if (!process.argv.includes("--keep")) rmSync(root, { recursive: true, force: true });
}
summary();
