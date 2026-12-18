import assert from "node:assert/strict";
import test from "node:test";
import { hasMalformedMcpImportJson } from "../apps/desktop/src/views/mcp/import-syntax.ts";

test("MCP paste takes JSON only: broken JSON and other formats are flagged before the server is asked", () => {
  for (const text of ['  {"mcpServers": {', '[mcp_servers.example]\nurl = "https://example.com/mcp"', "npx example", "https://example.com/mcp"]) {
    assert.equal(hasMalformedMcpImportJson(text), true, text);
  }
  for (const text of ['{"mcpServers":{"example":{"url":"https://example.com/mcp"}}}', '{"notAnMcpConfig":true}']) {
    assert.equal(hasMalformedMcpImportJson(text), false, text);
  }
});
