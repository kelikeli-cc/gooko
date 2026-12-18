import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { McpPlace } from "../src/mcp/config.ts";
import { discoverExternalMcpServers, importDiscoveredMcpServers, importPastedMcpServers, mcpConfigPath, previewMcpImport } from "../src/mcp.ts";
import { type SecretBackend, SecretVault } from "../src/vault/secrets.ts";
import { zhError } from "./helpers.ts";

// Built at run time: no token-shaped literal in the repository.
const BEARER = `tok-${"b".repeat(24)}`;
const GITHUB = `ghp_${"a".repeat(36)}`;
const CLIENT_SECRET = `cs-${"c".repeat(20)}`;
/** A `${NAME}` reference, which Pi resolves itself. */
const ref = (name: string) => ["$", "{", name, "}"].join("");

function memoryBackend(failing = false): SecretBackend & { readonly values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    has: (name) => values.has(name),
    get: (name) => values.get(name),
    set: (name, value) => {
      if (failing) throw new Error("the vault's master key is not available");
      values.set(name, value);
    },
    delete: (name) => values.delete(name),
  };
}

function setup(failing = false) {
  const dir = mkdtempSync(join(tmpdir(), "gooko-mcp-import-"));
  const place: McpPlace = { piDir: join(dir, "mcp") };
  mkdirSync(place.piDir, { recursive: true });
  const backend = memoryBackend(failing);
  const vault = new SecretVault({ metaPath: join(dir, "secrets.json"), backend });
  const file = () => readFileSync(mcpConfigPath(place), "utf8");
  return { dir, place, backend, vault, file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const config = {
  mcpServers: {
    docs: {
      url: "https://mcp.docs.example/mcp?key=abc",
      headers: { Authorization: `Bearer ${BEARER}`, "X-Team": ref("TEAM") },
      oauth: { clientId: "app", clientSecret: CLIENT_SECRET },
    },
    gh: {
      command: "npx",
      args: ["-y", "github-mcp"],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: GITHUB, REGION: "eu", API_KEY: ref("API_KEY"), LOGIN: "!gh auth token" },
    },
  },
};

function assertSealed(s: ReturnType<typeof setup>) {
  const text = s.file();
  for (const token of [BEARER, GITHUB, CLIENT_SECRET]) assert.ok(!text.includes(token), `mcp.json holds ${token.slice(0, 4)}…`);
  const servers = JSON.parse(text).mcpServers;
  // The reference the assistant's save writes; the auth scheme is its prefix, not part of the secret.
  assert.match(servers.docs.headers.Authorization, /secret-get" --user u1 --name MCP_DOCS_AUTHORIZATION --prefix='Bearer '$/);
  assert.equal(s.backend.values.get("MCP_DOCS_AUTHORIZATION"), BEARER);
  assert.match(servers.docs.oauth.clientSecret, /--name MCP_DOCS_CLIENTSECRET$/);
  assert.equal(s.backend.values.get("MCP_DOCS_CLIENTSECRET"), CLIENT_SECRET);
  assert.match(servers.gh.env.GITHUB_PERSONAL_ACCESS_TOKEN, /--name MCP_GH_GITHUB_PERSONAL_ACCESS_TOKEN$/);
  assert.equal(s.backend.values.get("MCP_GH_GITHUB_PERSONAL_ACCESS_TOKEN"), GITHUB);
  // References Pi resolves itself, and plain settings, stay as they were.
  assert.equal(servers.docs.headers["X-Team"], ref("TEAM"));
  assert.deepEqual(
    { REGION: servers.gh.env.REGION, API_KEY: servers.gh.env.API_KEY, LOGIN: servers.gh.env.LOGIN },
    { REGION: "eu", API_KEY: ref("API_KEY"), LOGIN: "!gh auth token" },
  );
  // Listed where the person sees and deletes saved secrets (Settings → Secrets), labelled by server and key.
  assert.deepEqual(
    s.vault.listSnapshot().permanent.map((p) => [p.name, p.label]),
    [
      ["MCP_DOCS_AUTHORIZATION", "MCP docs: Authorization"],
      ["MCP_DOCS_CLIENTSECRET", "MCP docs: clientSecret"],
      ["MCP_GH_GITHUB_PERSONAL_ACCESS_TOKEN", "MCP gh: GITHUB_PERSONAL_ACCESS_TOKEN"],
    ],
  );
}

test("pasted JSON: credentials are sealed in the vault, mcp.json and the preview hold none of them", () => {
  const s = setup();
  try {
    const preview = previewMcpImport(JSON.stringify(config));
    const shown = JSON.stringify(preview);
    for (const token of [BEARER, GITHUB, CLIENT_SECRET, "key=abc"]) assert.ok(!shown.includes(token), shown);
    assert.deepEqual(preview[0]!.secretKeys, ["Authorization", "clientSecret"]);
    assert.deepEqual(preview[1]!.secretKeys, ["GITHUB_PERSONAL_ACCESS_TOKEN"]);
    // Arguments cannot read a secret (Pi resolves env and header values only): the preview masks one, the import keeps it.
    const withArg = previewMcpImport(
      JSON.stringify({ mcpServers: { gh: { command: "npx", args: ["github-mcp", "--token", GITHUB, `--api-key=${BEARER}`] } } }),
    );
    assert.equal(withArg[0]!.summary, "npx github-mcp --token … --api-key=…");

    importPastedMcpServers(s.place, JSON.stringify(config), "u1", s.vault);
    assertSealed(s);

    // A second import never overwrites a saved secret: it takes a name of its own.
    importPastedMcpServers(s.place, JSON.stringify({ mcpServers: { docs: config.mcpServers.docs } }), "u1", s.vault);
    assert.match(JSON.parse(s.file()).mcpServers.docs.headers.Authorization, /--name MCP_DOCS_AUTHORIZATION_2 /);
    assert.equal(s.backend.values.get("MCP_DOCS_AUTHORIZATION"), BEARER);
  } finally {
    s.cleanup();
  }
});

test("a discovered config is imported with its credentials sealed, and only the owner is shown the host's files", () => {
  const s = setup();
  const home = process.env.HOME;
  const fakeHome = join(s.dir, "home");
  mkdirSync(fakeHome, { recursive: true });
  writeFileSync(join(fakeHome, ".claude.json"), JSON.stringify(config));
  process.env.HOME = fakeHome;
  try {
    assert.deepEqual(discoverExternalMcpServers(s.place, [], false), []);
    const found = discoverExternalMcpServers(s.place, [], true);
    assert.deepEqual(
      found.map((c) => [c.source, c.name, c.secretKeys]),
      [
        ["Claude Code", "docs", ["Authorization", "clientSecret"]],
        ["Claude Code", "gh", ["GITHUB_PERSONAL_ACCESS_TOKEN"]],
      ],
    );
    const shown = JSON.stringify(found);
    for (const token of [BEARER, GITHUB, CLIENT_SECRET]) assert.ok(!shown.includes(token), shown);

    importDiscoveredMcpServers(
      s.place,
      [],
      true,
      found.map((c) => c.id),
      "u1",
      s.vault,
    );
    assertSealed(s);
  } finally {
    process.env.HOME = home;
    s.cleanup();
  }
});

test("when the vault cannot take a credential, the server is not imported and nothing is written in clear", () => {
  const s = setup(true);
  try {
    assert.throws(() => importPastedMcpServers(s.place, JSON.stringify(config), "u1", s.vault), zhError(/「docs」没有导入/));
    let text = "";
    try {
      text = s.file();
    } catch {}
    assert.ok(!text.includes(BEARER));
    assert.ok(!text.includes("docs"));
  } finally {
    s.cleanup();
  }
});
