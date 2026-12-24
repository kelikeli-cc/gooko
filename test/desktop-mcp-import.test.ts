import assert from "node:assert/strict";
import test from "node:test";
import { readPastedMcp } from "../apps/desktop/src/views/mcp/import-syntax.ts";
import { parseMcpImport } from "../src/mcp/import.ts";

/** What the server would save of a pasted text. */
function saved(text: string, taken?: readonly string[]) {
  const read = readPastedMcp(text, taken);
  assert.equal(read.kind, "import", text);
  const { name, url, headers, command, args, env } = parseMcpImport(read.kind === "import" ? read.text : "")[0]!;
  return JSON.parse(JSON.stringify({ name, url, headers, command, args, env })) as Record<string, unknown>;
}

test("Add integration tells a search from an address, a command and JSON", () => {
  for (const text of ["linear", "Jira / Confluence", "node", "claude", "", "context7.com"]) {
    assert.equal(readPastedMcp(text).kind, "search", text);
  }
  assert.deepEqual(readPastedMcp('{"mcpServers": {'), { kind: "invalid", what: "json" });
  for (const text of ['npx -y "open', "npx -y one && npx -y two", "claude mcp add", "claude mcp add --unknown x linear https://mcp.linear.app/mcp"]) {
    assert.deepEqual(readPastedMcp(text), { kind: "invalid", what: "command" }, text);
  }
});

test("a pasted address becomes a server named after its service, never in place of one already there", () => {
  assert.deepEqual(saved("https://mcp.linear.app/mcp"), { name: "linear", url: "https://mcp.linear.app/mcp" });
  assert.deepEqual(saved("mcp.example.co.uk/mcp"), { name: "example", url: "https://mcp.example.co.uk/mcp" });
  assert.deepEqual(saved("localhost:3000/mcp"), { name: "localhost", url: "http://localhost:3000/mcp" });
  assert.equal(saved("http://127.0.0.1:3845/mcp").name, "local");
  assert.equal(saved("https://mcp.linear.app/mcp", ["Linear", "linear-2"]).name, "linear-3");
});

test("a pasted command keeps its arguments and variables whole", () => {
  assert.deepEqual(saved("npx -y @playwright/mcp@latest --viewport '1280, 720'"), {
    name: "playwright",
    command: "npx",
    args: ["-y", "@playwright/mcp@latest", "--viewport", "1280, 720"],
  });
  assert.deepEqual(saved("$ API_KEY=a=b npx -y \\\n  @modelcontextprotocol/server-filesystem ~/Code"), {
    name: "filesystem",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Code"],
    env: { API_KEY: "a=b" },
  });
  assert.equal(saved("docker run -i --rm ghcr.io/github/github-mcp-server").name, "github");
  assert.equal(saved("node /Users/me/notes/dist/index.js").name, "notes");
});

test("`claude mcp add` and `codex mcp add` lines from a service's docs become the same server", () => {
  assert.deepEqual(saved('claude mcp add --transport http linear https://mcp.linear.app/mcp --header "Authorization: Bearer x:y"'), {
    name: "linear",
    url: "https://mcp.linear.app/mcp",
    headers: { Authorization: "Bearer x:y" },
  });
  assert.deepEqual(saved("claude mcp add -s user -e A=1 B=2 -- tool npx -y some-tool --env prod"), {
    name: "tool",
    command: "npx",
    args: ["-y", "some-tool", "--env", "prod"],
    env: { A: "1", B: "2" },
  });
  assert.deepEqual(saved("claude mcp add playwright npx @playwright/mcp@latest --headless"), {
    name: "playwright",
    command: "npx",
    args: ["@playwright/mcp@latest", "--headless"],
  });
  assert.deepEqual(saved("codex mcp add docs --url https://docs.example.com/mcp"), { name: "docs", url: "https://docs.example.com/mcp" });
  assert.equal(saved(`claude mcp add-json weather '{"command":"weather-mcp","args":["--city","Oslo"]}'`).command, "weather-mcp");
  assert.throws(() => saved("claude mcp add --transport sse old https://old.example.com/sse"), /SSE/);
});
