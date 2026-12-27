import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";

const repoRoot = join(import.meta.dirname, "..");
const { keptServerPackages }: { keptServerPackages(serverDir: string): Set<string> } = await import(
  new URL("../apps/desktop/scripts/server-bundle.mjs", import.meta.url).href
);
const kept = keptServerPackages(repoRoot);

function* sourceFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(path);
    else if (/\.(ts|mts|cts|js|mjs|cjs)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) yield path;
  }
}

/**
 * The bare specifiers a file loads at run time: `import`/`export … from`, `import "x"`, `import()` and `require()`.
 * Types are stripped first, so `import type` and `export type` drop out; comment lines are skipped.
 */
function runtimeSpecifiers(file: string): string[] {
  const code = stripTypeScriptTypes(readFileSync(file, "utf8"), { mode: "strip" })
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
    .join("\n");
  const found = [...code.matchAll(/(?:\bfrom\s*|(?<!\.)\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`]([^"'`\n]+)["'`]/g)].map((match) => match[1] ?? "");
  return found.filter((spec) => !spec.startsWith("node:") && !spec.startsWith(".") && !spec.startsWith("/"));
}

const packageName = (spec: string) =>
  spec
    .split("/")
    .slice(0, spec.startsWith("@") ? 2 : 1)
    .join("/");

/** Where Node finds `name` from `fromDir` (independent of the bundle script's own lookup). */
function packageDir(name: string, fromDir: string): string | undefined {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name, "package.json");
    if (existsSync(candidate)) return realpathSync(dirname(candidate));
    if (dirname(dir) === dir) return undefined;
  }
}

describe("server bundle: kept node_modules", () => {
  it("keeps every package src/ and extensions/ load at run time", () => {
    const missing = new Map<string, string>();
    for (const root of ["src", "extensions"]) {
      for (const file of sourceFiles(join(repoRoot, root))) {
        for (const spec of runtimeSpecifiers(file)) {
          const name = packageName(spec);
          if (!kept.has(name)) missing.set(name, file.slice(repoRoot.length + 1));
        }
      }
    }
    assert.deepEqual(Object.fromEntries(missing), {}, "imported by the server but dropped from the app's node_modules");
  });

  it("keeps the runtime dependencies of every kept package (those of Pi and pi-ai are inlined in Pi's bundle)", () => {
    const piDir = packageDir("@earendil-works/pi-coding-agent", repoRoot);
    assert.ok(piDir);
    // Walked the way Node resolves: a dependency is looked up from the directory of the package that needs it, since a
    // package manager need not hoist it to the repository's node_modules (pnpm's isolated layout does not).
    const own = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
    const queue: [string, string, string][] = [
      ...Object.keys(own.dependencies ?? {}).map((name): [string, string, string] => [name, repoRoot, "the server"]),
      ...["@silvia-odwyer/photon-node", "jiti", "quickjs-wasi", "undici"].map((name): [string, string, string] => [name, piDir, "Pi"]),
    ];
    const unwalked = new Set(["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai"]);
    const seen = new Set<string>();
    const missing: string[] = [];
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [name, from, by] = next;
      if (!kept.has(name)) missing.push(`${by} -> ${name}`);
      const dir = packageDir(name, from);
      assert.ok(dir, `${name} (needed by ${by}) is not installed`);
      if (seen.has(dir) || unwalked.has(name)) continue;
      seen.add(dir);
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      for (const dep of Object.keys(pkg.dependencies ?? {})) queue.push([dep, dir, name]);
    }
    assert.deepEqual(missing, []);
  });

  it("still keeps what the hand-written list kept", () => {
    for (const name of [
      "@earendil-works/pi-coding-agent",
      "@earendil-works/pi-mcp",
      "@silvia-odwyer/photon-node",
      "croner",
      "cross-spawn",
      "isexe",
      "jiti",
      "path-key",
      "quickjs-wasi",
      "shebang-command",
      "shebang-regex",
      "smol-toml",
      "typebox",
      "undici",
      "which",
      "ws",
      "yaml",
    ]) {
      assert.ok(kept.has(name), name);
    }
  });

  it("keeps what pi-durable loads when it starts, pi-ai's side included", () => {
    // Asked of Node itself: pi-ai's own list also names the provider SDKs, which are not shipped.
    const code = `
      import { registerHooks } from "node:module";
      const loaded = new Set();
      registerHooks({ load: (url, context, next) => (loaded.add(url), next(url, context)) });
      await import("@earendil-works/pi-durable");
      await import("@earendil-works/pi-durable/storage/sqlite/node");
      await import("@earendil-works/pi-ai");
      console.log(JSON.stringify([...loaded].filter((url) => url.startsWith("file:"))));`;
    const urls = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: repoRoot, encoding: "utf8" })) as string[];
    const names = new Set(urls.map((url) => /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(url)?.[1] ?? url));
    assert.deepEqual(
      [...names].filter((name) => !kept.has(name)),
      [],
    );
  });

  it("drops Pi's inlined provider SDKs", () => {
    for (const name of ["@anthropic-ai/sdk", "openai", "@google/genai", "@aws-sdk/client-bedrock-runtime"]) assert.ok(!kept.has(name), name);
  });
});
