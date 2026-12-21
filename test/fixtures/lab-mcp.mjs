// A stdio MCP server for the prompt lab (test/e2e/prompt-lab.ts): instructions and tools named after `LAB_MCP_NAME`,
// so what one server adds to a request can be told from another's. `LAB_MCP_TOOLS` is how many tools it lists.
import { createInterface } from "node:readline";

const name = process.env.LAB_MCP_NAME ?? "lab";
const count = Number(process.env.LAB_MCP_TOOLS ?? 2);
const tools = Array.from({ length: count }, (_, i) => ({
  name: `${name}_tool_${i + 1}`,
  description: `LAB-MCP-TOOL ${name} #${i + 1}: answers with a marker.`,
  inputSchema: { type: "object", properties: { query: { type: "string", description: "What to look up" } } },
}));
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name, version: "1" },
        instructions: `LAB-MCP-INSTRUCTIONS ${name}: call ${name}_tool_1 before anything else from this server.`,
      },
    });
  } else if (msg.method === "tools/list") send({ jsonrpc: "2.0", id: msg.id, result: { tools } });
  else if (msg.method === "tools/call")
    send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `LAB-MCP-RESULT ${name}:${msg.params?.name}` }] } });
  else if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, result: {} });
});
