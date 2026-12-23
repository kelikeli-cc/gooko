import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { commitsSettled, ensureAssistantHome } from "../src/assistant.ts";
import type { GookoHome } from "../src/home.ts";
import { secretCommand } from "../src/mcp/agent.ts";
import {
  deleteMcpServer,
  ensureNoBrowserShimDir,
  listMcpServers,
  mcpConfigPath,
  mcpLaunchArgs,
  parseCodexTomlMcp,
  parseMcpImport,
  parseProbeMcpJson,
  saveMcpServer,
  toggleMcpServer,
  validateLoopbackRedirect,
} from "../src/mcp.ts";
import { personGookoDir } from "../src/people.ts";
import { deleteSkill, disabledSkillFilePaths, getSkill, listSkills, makeSkillId, parseSkillMarkdown, saveSkill } from "../src/skills.ts";
import { TEST_USER, zhError } from "./helpers.ts";

function tempHome(): { home: GookoHome; assistantDir: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "gooko-skills-mcp-"));
  const home: GookoHome = { root, piDir: join(root, "pi"), sessionsDir: join(root, "sessions"), httpProxy: "" };
  mkdirSync(home.piDir, { recursive: true });
  const assistantDir = ensureAssistantHome(home, personGookoDir(home, TEST_USER));
  return {
    home,
    assistantDir,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("skills: CRUD across assistant/shared scopes, disable-model-invocation, progressive assets, and disabled path filtering", async () => {
  const { home, assistantDir, cleanup } = tempHome();
  try {
    await commitsSettled();
    const created = saveSkill(home, assistantDir, {
      scope: "shared",
      name: "release-check",
      description: "Verify release checklist before tagging",
      body: "# Release check\n\n1. Run verify.",
      disableModelInvocation: true,
    });
    assert.equal(created.id, "shared:release-check");
    assert.equal(created.existed, false);
    await commitsSettled();

    // Add optional scripts/ directory (L3 progressive disclosure asset)
    mkdirSync(join(home.root, "shared", "skills", "release-check", "scripts"), { recursive: true });

    const all = listSkills(home, assistantDir, [], [makeSkillId("shared", "release-check")]);
    const found = all.find((s) => s.id === "shared:release-check");
    assert.ok(found);
    assert.equal(found.enabled, false);
    assert.equal(found.disableModelInvocation, true);
    assert.equal(found.hasScripts, true);
    assert.equal(found.editable, true);

    const detail = getSkill(home, assistantDir, [], [], "shared:release-check");
    assert.equal(detail.body, "# Release check\n\n1. Run verify.");
    const rawParsed = parseSkillMarkdown(readFileSync(detail.filePath, "utf8"));
    assert.equal(rawParsed.disableModelInvocation, true);

    const disabledPaths = disabledSkillFilePaths(home, assistantDir, [], ["shared:release-check"]);
    assert.deepEqual(disabledPaths, [detail.filePath]);

    // Rename & move from shared to assistant scope (preserves scripts/ assets!)
    const moved = saveSkill(home, assistantDir, {
      scope: "assistant",
      name: "release-check-v2",
      description: "Updated release checklist",
      body: "# Release v2",
      previousId: "shared:release-check",
    });
    assert.equal(moved.id, "assistant:release-check-v2");
    assert.equal(existsSync(join(home.root, "shared", "skills", "release-check", "SKILL.md")), false);
    assert.equal(existsSync(join(assistantDir, "skills", "release-check-v2", "SKILL.md")), true);
    assert.equal(existsSync(join(assistantDir, "skills", "release-check-v2", "scripts")), true);

    // Path traversal in previousId is refused before writing anything to disk
    assert.throws(
      () =>
        saveSkill(home, assistantDir, {
          scope: "assistant",
          name: "clean-name",
          description: "desc",
          body: "body",
          previousId: "assistant:../../etc",
        }),
      zhError(/找不到这个技能/),
    );
    assert.equal(existsSync(join(assistantDir, "skills", "clean-name", "SKILL.md")), false);

    // Built-in skills cannot be deleted
    assert.throws(() => deleteSkill(home, assistantDir, "builtin:device-testing"), zhError(/内置技能/));

    deleteSkill(home, assistantDir, "assistant:release-check-v2");
    await commitsSettled();
    assert.equal(existsSync(join(assistantDir, "skills", "release-check-v2", "SKILL.md")), false);
  } finally {
    cleanup();
  }
});

test("mcp: save, toggle, role scopes, launch args, and collision validation", async () => {
  const { home, cleanup } = tempHome();
  try {
    await commitsSettled();
    const slack = saveMcpServer(home, {
      name: "slack",
      transport: "http",
      url: "https://mcp.slack.com/mcp",
      description: "Search Slack messages",
    });
    assert.equal(slack.exposure, "codemode");
    assert.equal(slack.enabled, true);
    assert.deepEqual(slack.scopes, { main: true, session: true, run: false });
    assert.ok(existsSync(mcpConfigPath(home)));

    saveMcpServer(home, {
      name: "my-jira",
      transport: "http",
      url: "https://mcp.atlassian.com/v1/mcp",
      exposure: "codemode",
      description: "Read Jira issues",
    });

    // `-` and `_` collide per Pi's MCP naming rules
    assert.throws(() => saveMcpServer(home, { name: "my_jira", transport: "http", url: "https://example.com/mcp" }), zhError(/冲突/));

    // Renaming onto an existing server name is rejected instead of clobbering it
    assert.throws(() => saveMcpServer(home, { previousName: "my-jira", name: "slack", transport: "http", url: "https://example.com/mcp" }), zhError(/已存在/));

    // OAuth presence matches Pi's normalized hyphen -> underscore key in mcp-auth.json
    writeFileSync(join(home.piDir, "mcp-auth.json"), JSON.stringify({ "mcp__my_jira|https://mcp.atlassian.com/v1/mcp": { tokens: { access_token: "tok" } } }));
    assert.equal(listMcpServers(home, {}).find((s) => s.name === "my-jira")?.hasOAuthToken, true);

    const scopes = {
      slack: { main: true, session: false, run: false },
      "my-jira": { main: true, session: true, run: false },
    };
    assert.deepEqual(mcpLaunchArgs(home, "main", scopes), []);
    assert.deepEqual(mcpLaunchArgs(home, "session", scopes), ["--exclude-tools", "mcp__slack__*"]);
    assert.deepEqual(mcpLaunchArgs(home, "run", scopes), ["--no-mcp"]);

    // Enable my-jira for run -> slack excluded, my_jira allowed
    assert.deepEqual(mcpLaunchArgs(home, "run", { ...scopes, "my-jira": { main: true, session: true, run: true } }), ["--exclude-tools", "mcp__slack__*"]);

    assert.equal(toggleMcpServer(home, "slack", false), true);
    assert.equal(listMcpServers(home, scopes).find((s) => s.name === "slack")?.enabled, false);
    assert.equal(deleteMcpServer(home, "slack"), true);
    assert.equal(listMcpServers(home, scopes).length, 1);
  } finally {
    cleanup();
  }
});

test("mcp: an edit keeps the hand-set protocol and provider auth the form does not show", async () => {
  const { home, cleanup } = tempHome();
  try {
    await commitsSettled();
    writeFileSync(
      mcpConfigPath(home),
      JSON.stringify({ mcpServers: { internal: { url: "https://mcp.example.com/mcp", protocol: "2026-07-28", auth: { provider: "acme" } } } }),
    );
    saveMcpServer(home, { name: "internal", transport: "http", url: "https://mcp.example.com/mcp", description: "Internal tools" });
    const read = () => JSON.parse(readFileSync(mcpConfigPath(home), "utf8")).mcpServers;
    assert.equal(read().internal.protocol, "2026-07-28");
    assert.deepEqual(read().internal.auth, { provider: "acme" });

    // A new URL does not take the provider token along.
    saveMcpServer(home, { name: "internal", transport: "http", url: "https://elsewhere.example.com/mcp" });
    assert.equal(read().internal.protocol, "2026-07-28");
    assert.equal(read().internal.auth, undefined);

    // Renamed and turned into a stdio server: the protocol stays.
    saveMcpServer(home, { previousName: "internal", name: "internal-local", transport: "stdio", command: "internal-mcp" });
    assert.equal(read().internal, undefined);
    assert.equal(read()["internal-local"].protocol, "2026-07-28");
    assert.equal(read()["internal-local"].auth, undefined);
  } finally {
    cleanup();
  }
});

test("mcp import takes pasted JSON only, reads Codex TOML for discovery, and rejects SSE", () => {
  // 1. Standard mcpServers JSON
  const fromJson = parseMcpImport(
    JSON.stringify({
      mcpServers: {
        slack: { url: "https://mcp.slack.com/mcp" },
        fs: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "."] },
      },
    }),
  );
  assert.equal(fromJson.length, 2);
  assert.equal(fromJson[0]!.exposure, "codemode");
  assert.equal(fromJson[1]!.transport, "stdio");

  // 2. Codex TOML
  const fromToml = parseCodexTomlMcp(`
[mcp_servers.context7]
url = "https://mcp.context7.com/mcp"

[mcp_servers.lokalise]
command = "npx"
args = ["-y", "lokalise-mcp"]

[mcp_servers.lokalise.env]
API_TOKEN = "\${LOKALISE_TOKEN}"
`);
  assert.equal(fromToml.length, 2);
  assert.equal(fromToml[0]!.name, "context7");
  assert.equal(fromToml[0]!.transport, "http");
  assert.equal(fromToml[1]!.env?.API_TOKEN, "$" + "{LOKALISE_TOKEN}");

  // 3. VS Code `servers`; anything that is not an mcpServers / servers JSON object is refused
  const fromVsCode = parseMcpImport(JSON.stringify({ servers: { docs: { type: "http", url: "https://mcp.docs.example/mcp" } } }));
  assert.equal(fromVsCode[0]!.name, "docs");
  assert.equal(fromVsCode[0]!.transport, "http");
  for (const text of [
    "claude mcp add --transport http -s user atlassian https://mcp.atlassian.com/v1/mcp",
    "npx -y @modelcontextprotocol/server-github",
    "https://mcp.linear.app/mcp",
    '[mcp_servers.context7]\nurl = "https://mcp.context7.com/mcp"',
  ]) {
    assert.throws(() => parseMcpImport(text), zhError(/JSON 格式无效/), text);
  }
  assert.throws(() => parseMcpImport(JSON.stringify({ url: "https://mcp.linear.app/mcp" })), zhError(/mcpServers 或 servers/));

  // 4. pi-mcp-adapter JSON (bearerToken !cmd, excludeTools, includeTools)
  const fromAdapter = parseMcpImport(
    JSON.stringify({
      mcpServers: {
        rc: {
          url: "https://mcp.revenuecat.ai/mcp",
          bearerToken: "!security find-generic-password -s com.example.shared -a REVENUECAT_API_KEY -w",
          excludeTools: ["delete-app"],
        },
        ph: {
          url: "https://mcp.posthog.com/mcp",
          includeTools: ["exec", "read_hogql"],
        },
      },
    }),
  );
  assert.equal(
    fromAdapter[0]!.headers?.Authorization,
    `!t=$(security find-generic-password -s com.example.shared -a REVENUECAT_API_KEY -w) && [ -n "$t" ] && printf 'Bearer %s' "$t"`,
  );
  assert.equal(fromAdapter[0]!.exposure, "codemode");
  assert.deepEqual(fromAdapter[0]!.toolExposure, { "delete-app": "hidden" });
  assert.equal(fromAdapter[1]!.exposure, "hidden");
  assert.deepEqual(fromAdapter[1]!.toolExposure, { exec: "codemode", read_hogql: "codemode" });

  // 5. Rejects legacy SSE clearly
  assert.throws(() => parseMcpImport(JSON.stringify({ mcpServers: { old: { type: "sse", url: "https://example.com/sse" } } })), /SSE/);

  // 6. Codex TOML preserves ` #` inside quoted strings and strips real trailing comments
  const fromQuotedToml = parseCodexTomlMcp(
    `[mcp_servers.demo]\ncommand = "sh"\nargs = ["-c", "echo # hello"] # trailing comment\n[mcp_servers.demo.env]\nTAG = "v1 # beta" # note\n`,
  );
  assert.deepEqual(fromQuotedToml[0]!.args, ["-c", "echo # hello"]);
  assert.equal(fromQuotedToml[0]!.env?.TAG, "v1 # beta");

  // 7. Codex TOML supports top-level dotted keys, multiline arrays, inline tables, and quoted dotted server names
  const fromRichToml = parseCodexTomlMcp(`
mcp_servers.remote.url = "https://mcp.example.com/mcp"
mcp_servers.remote.http_headers = { "X-Team" = "core" }
mcp_servers.remote.bearer_token_env_var = "EXAMPLE_TOKEN"

[mcp_servers."my.server"]
command = "npx"
args = [
  "-y",
  "@scope/my-mcp@1.0.0",
]
env = { API_KEY = "secret-val", MODE = "prod" }
`);
  assert.equal(fromRichToml.length, 2);
  const mySrv = fromRichToml.find((s) => s.name === "my-server");
  assert.ok(mySrv);
  assert.deepEqual(mySrv.args, ["-y", "@scope/my-mcp@1.0.0"]);
  assert.deepEqual(mySrv.env, { API_KEY: "secret-val", MODE: "prod" });
  const remoteSrv = fromRichToml.find((s) => s.name === "remote");
  assert.ok(remoteSrv);
  assert.equal(remoteSrv.url, "https://mcp.example.com/mcp");
  assert.deepEqual(remoteSrv.headers, { "X-Team": "core", Authorization: `Bearer ${"$"}{EXAMPLE_TOKEN}` });

  // 8. Malformed TOML throws (discovery skips the file)
  assert.throws(() => parseCodexTomlMcp(`[mcp_servers.broken]\nargs = ["unterminated\n`));

  // 9. Skill frontmatter supports YAML multiline block scalars
  const parsedSkill = parseSkillMarkdown(`---
name: multi-line-skill
description: >
  First line of description
  continued on second line
disable-model-invocation: true
---

# Body
`);
  assert.equal(parsedSkill.name, "multi-line-skill");
  assert.equal(parsedSkill.description, "First line of description continued on second line");
  assert.equal(parsedSkill.disableModelInvocation, true);
  assert.equal(parsedSkill.body, "# Body");
});

test("parseProbeMcpJson handles Pi 1.7.0 string[] tools and toolExposure overrides", () => {
  const parsed = parseProbeMcpJson(
    JSON.stringify({
      servers: [
        {
          name: "lokalise",
          state: "connected",
          enabled: true,
          exposure: "deferred",
          transport: "npx -y @acme/lokalise-mcp@1.0.2",
          tools: ["list_keys", "delete_key"],
          toolExposure: { delete_key: "hidden" },
        },
      ],
      errors: [],
    }),
  );
  assert.equal(parsed.servers.length, 1);
  assert.deepEqual(parsed.servers[0]!.tools, [{ name: "list_keys" }, { name: "delete_key", exposure: "hidden" }]);
});

test("a server that does not connect says why, for the errors Pi gives", () => {
  const secret = `from shell command: ${secretCommand("u1", { secret: "MCP_DOCS_KEY", prefix: "Bearer " }).slice(1)}`;
  const cases: readonly (readonly [string, string, string?])[] = [
    ["spawn nope-mcp ENOENT", "command-missing", "nope-mcp"],
    ["write EPIPE\nbad token", "stopped"],
    ["fetch failed", "unreachable"],
    ["MCP server requires authentication", "key-refused"],
    ["MCP HTTP request failed with status 403: nope", "key-refused"],
    ["MCP HTTP request failed with status 404: nope", "wrong-address"],
    ["Unsupported MCP response content type: text/html", "wrong-address"],
    ["MCP HTTP request failed with status 500: nope", "server-error"],
    [`Failed to resolve MCP server "docs" header "Authorization" ${secret}`, "secret-missing", "MCP_DOCS_KEY"],
    ['Failed to resolve MCP server "docs" header "Authorization" from environment variable: NOPE_VAR', "env-missing", "NOPE_VAR"],
    ['Failed to resolve MCP server "docs" env "K" from shell command: exit 3', "value-failed", "K"],
  ];
  const probed = parseProbeMcpJson(JSON.stringify({ servers: cases.map(([error], i) => ({ name: `s${i}`, state: "failed", transport: "http", error })) }));
  assert.deepEqual(
    probed.servers.map((s) => [s.problem?.kind, s.problem?.name]),
    cases.map(([, kind, name]) => [kind, name]),
  );
});

test("a refused key of a server's own is a wrong key, never a sign-in to do", () => {
  const listed = JSON.stringify({ servers: ["keyed", "open"].map((name) => ({ name, state: "needs-auth", transport: "http", error: "unauthorized" })) });
  const { servers } = parseProbeMcpJson(listed, { keyed: { headers: { authorization: "!cmd" } }, open: {} });
  assert.deepEqual(
    servers.map((s) => [s.state, s.problem?.kind]),
    [
      ["failed", "key-refused"],
      ["needs-auth", undefined],
    ],
  );
});

test("validateLoopbackRedirect accepts matching loopback callback and blocks non-loopback or mismatched targets", () => {
  const authUrl = "https://slack.com/oauth/v2_user/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A3118%2Fcallback&state=abc";
  assert.deepEqual(validateLoopbackRedirect("http://localhost:3118/callback?code=xyz&state=abc", authUrl), {
    port: 3118,
    path: "/callback?code=xyz&state=abc",
  });
  assert.deepEqual(validateLoopbackRedirect("http://127.0.0.1:3118/callback?code=xyz", authUrl), {
    port: 3118,
    path: "/callback?code=xyz",
  });
  assert.throws(() => validateLoopbackRedirect("https://evil.example/callback?code=xyz", authUrl), zhError(/本机地址/));
  assert.throws(() => validateLoopbackRedirect("http://localhost:9999/callback?code=xyz", authUrl), zhError(/不匹配/));
  assert.throws(() => validateLoopbackRedirect("http://localhost:3118/other?code=xyz", authUrl), zhError(/不匹配/));
  // Fails closed when authUrl is missing or has no redirect_uri (prevents localhost SSRF).
  assert.throws(() => validateLoopbackRedirect("http://127.0.0.1:18800/json/version"), zhError(/尚未就绪/));
  assert.throws(() => validateLoopbackRedirect("http://127.0.0.1:18800/json/version", "https://example.com/authorize"), zhError(/无法校验/));
});

test("ensureNoBrowserShimDir creates executable no-op open/xdg-open shims to prevent server-side browser popups", async () => {
  const { home, cleanup } = tempHome();
  try {
    await commitsSettled();
    const dir = ensureNoBrowserShimDir(home);
    assert.equal(existsSync(join(dir, "open")), true);
    assert.equal(existsSync(join(dir, "xdg-open")), true);
    execFileSync(join(dir, "open"), ["https://example.com"], { stdio: "ignore" });
  } finally {
    cleanup();
  }
});
