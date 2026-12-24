// A stdio MCP server for the parity scenarios (test/parity): one tool that looks, one that changes something outside,
// one that answers with a picture and one that fails, and `PARITY_MCP_ITEMS` more that only look.
import { createInterface } from "node:readline";

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
const query = { type: "object", properties: { query: { type: "string", description: "What to look up" } } };
const tools = [
  { name: "search_notes", description: "Finds notes.", inputSchema: query, annotations: { readOnlyHint: true } },
  { name: "send_note", description: "Sends a note to people.", inputSchema: query, annotations: { readOnlyHint: false } },
  { name: "get_picture", description: "A picture.", inputSchema: query, annotations: { readOnlyHint: true } },
  { name: "get_trouble", description: "Fails.", inputSchema: query, annotations: { readOnlyHint: true } },
  ...Array.from({ length: Number(process.env.PARITY_MCP_ITEMS ?? 0) }, (_, i) => ({
    name: `get_item_${i + 1}`,
    description: `Reads item ${i + 1}.`,
    inputSchema: query,
    annotations: { readOnlyHint: true },
  })),
];
const answers = {
  get_picture: {
    content: [
      { type: "text", text: "a picture" },
      { type: "image", data: PIXEL, mimeType: "image/png" },
    ],
  },
  get_trouble: { content: [{ type: "text", text: "the notes are locked" }], isError: true },
};
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    const result = { protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "notes", version: "1" } };
    send({ jsonrpc: "2.0", id: msg.id, result });
  } else if (msg.method === "tools/list") send({ jsonrpc: "2.0", id: msg.id, result: { tools } });
  else if (msg.method === "tools/call") {
    const { name, arguments: input } = msg.params;
    send({ jsonrpc: "2.0", id: msg.id, result: answers[name] ?? { content: [{ type: "text", text: `${name} found "${input?.query ?? ""}"` }] } });
  } else if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, result: {} });
});
