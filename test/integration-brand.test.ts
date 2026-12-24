// Which service's logo an integration shows (src/shared/integration-brand.ts), and that each has its file.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { REMOTE_PRESETS } from "../apps/desktop/src/views/mcp/presets.ts";
import { INTEGRATION_BRANDS, integrationBrand } from "../src/shared/integration-brand.ts";

test("an integration shows the logo of its service, however it is named or run", () => {
  const cases: [Parameters<typeof integrationBrand>[0], string | undefined][] = [
    // The address decides, whatever the name; a domain that only ends alike is another one.
    [{ name: "work", url: "https://mcp.linear.app/mcp" }, "linear"],
    [{ name: "notion", url: "https://mcp.linear.app/mcp" }, "linear"],
    [{ name: "files", url: "https://drive.google.com/mcp" }, "google-drive"],
    [{ name: "tools", url: "https://notfigma.com/mcp" }, undefined],
    // Behind a gateway or self-hosted: the name, then the host's own.
    [{ name: "sentry", url: "https://gateway.example.com/mcp" }, "sentry"],
    [{ name: "code", url: "https://gitlab.example.com/api/v4/mcp" }, "gitlab"],
    [{ name: "google-calendar", url: "https://gateway.example.com/mcp" }, "google-calendar"],
    // A command: the package it runs, not the program that runs it, its paths or its options.
    [{ name: "db", command: "npx", args: ["-y", "@modelcontextprotocol/server-postgres"] }, "postgresql"],
    [{ name: "web", command: "npx", args: ["@playwright/mcp@latest"] }, "playwright"],
    [{ name: "work", command: "npx", args: ["-y", "mcp-remote", "https://mcp.notion.com/sse"] }, "notion"],
    [{ name: "code", command: "docker", args: ["run", "-i", "--rm", "ghcr.io/github/github-mcp-server"] }, "github"],
    [{ name: "own", command: "docker", args: ["run", "acme/tools"] }, undefined],
    [{ name: "own", command: "node", args: ["/Users/me/notion/server.js"] }, undefined],
    // Whole words only.
    [{ name: "linearize" }, undefined],
    // A letter or an everyday word is no service by itself.
    [{ name: "x" }, undefined],
    [{ name: "context", url: "https://context.example.com/mcp" }, undefined],
    [{ name: "x_search", command: "python" }, "x"],
    [{ name: "docs", url: "https://docs.example.com/mcp" }, undefined],
    [{ name: "broken", url: "not an address" }, undefined],
  ];
  for (const [server, brand] of cases) assert.equal(integrationBrand(server), brand, JSON.stringify(server));
});

test("every known service has its logo, and every common service on offer is a known one", () => {
  const files = readdirSync(new URL("../apps/desktop/src/assets/brands/", import.meta.url)).filter((name) => name.endsWith(".svg"));
  assert.deepEqual(files.sort(), INTEGRATION_BRANDS.map((brand) => `${brand}.svg`).sort());
  assert.deepEqual(
    REMOTE_PRESETS.filter((preset) => !integrationBrand(preset)).map((preset) => preset.name),
    [],
  );
});
