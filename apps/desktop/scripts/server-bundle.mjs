// Lays out the Gooko server with everything it runs on, for a machine with no Node, git checkout or package manager: in
// `Gooko Server.app/Contents/Resources` for the app (docs/install.md), or as the server's own package for Linux
// (scripts/server-package.mjs, docs/server.md):
//   node       a Node binary: GOOKO_NODE_BINARY or the one running this script, for the target; on a Mac only system
//              libraries, stripped of local symbols before signing; the version package.json's engines asks for
//   server/    src extensions skills templates package.json release.json, and node_modules: only the runtime
//              packages needed when @earendil-works/pi-coding-agent runs from its prebuilt dist/bundle (dropping
//              duplicated provider SDKs already bundled inside Pi), without source maps, type declarations and
//              the native files of other systems
//   bin/       rg and fd for Pi's search tools (pinned releases, SHA-256 checked), so Pi never downloads them
//   licenses/  Node's, ripgrep's and fd's
// It is built on a machine of the target's kind: its parts are run to check them. Returns the native files inside,
// which the app signs one by one before the bundle (codesign does not sign code kept in Resources by itself).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

const SERVER_PARTS = ["src", "extensions", "skills", "templates", "package.json", "LICENSE", "NOTICE"];

/** What a bundle is built for, by Node's names, and what its native files are (`binaryKind`). */
const NATIVE = { "darwin-arm64": "macho-arm64", "linux-x64": "elf-x64", "linux-arm64": "elf-arm64" };
/** What Gooko's agents can work on over SSH: the server sends pi-env's daemon there, so these stay in every bundle. */
const DAEMONS = new Set(Object.keys(NATIVE).map((target) => `pi-env-${target}`));
export const HOST_TARGET = `${process.platform}-${process.arch}`;

/** Pi's search tools (Pi would otherwise download the latest from GitHub on first use). */
export const TOOLS = [
  {
    name: "rg",
    title: "ripgrep",
    version: "16.0.0",
    spdx: "Unlicense OR MIT",
    source: "https://github.com/BurntSushi/ripgrep",
    download: "https://github.com/BurntSushi/ripgrep/releases/download/16.0.0/",
    builds: {
      "darwin-arm64": { file: "ripgrep-16.0.0-aarch64-apple-darwin.tar.gz", sha256: "5a145656d5067144001bfce6648767fd3254599aa736f1ffdb7fb907760b8ca1" },
      "linux-x64": { file: "ripgrep-16.0.0-x86_64-unknown-linux-musl.tar.gz", sha256: "54268ab4643c00a290a29b0086066d64b3f56236dd805ec64629a86f9bd29fd0" },
      "linux-arm64": { file: "ripgrep-16.0.0-aarch64-unknown-linux-gnu.tar.gz", sha256: "0b0bddcfaf42be1f3c56bf929d70defd1a2d96f2577aecbd7029a3734ddb4740" },
    },
    licenses: ["LICENSE-MIT", "UNLICENSE", "COPYING"],
  },
  {
    name: "fd",
    title: "fd",
    version: "10.5.2",
    spdx: "MIT OR Apache-2.0",
    source: "https://github.com/sharkdp/fd",
    download: "https://github.com/sharkdp/fd/releases/download/v10.5.2/",
    builds: {
      "darwin-arm64": { file: "fd-v10.5.2-aarch64-apple-darwin.tar.gz", sha256: "81bf98a16d3d7230e4a9123fcede243d71ea31a577113476ed43f1cdf4773162" },
      "linux-x64": { file: "fd-v10.5.2-x86_64-unknown-linux-musl.tar.gz", sha256: "7e2d07fa2b8807642aaec67b7e2972a9fbe4db26fcb340a7372392db42b26694" },
      "linux-arm64": { file: "fd-v10.5.2-aarch64-unknown-linux-musl.tar.gz", sha256: "63ea52cb31586e6d98efa2f06d73d542f16c7d0c4af0f07b579aaf9714cf907a" },
    },
    licenses: ["LICENSE-MIT", "LICENSE-APACHE"],
  },
];

/** What a file is, from its first bytes: code for one of the targets, code for another system, or anything else. */
function binaryKind(file) {
  const head = Buffer.alloc(20);
  const fd = openSync(file, "r");
  let read;
  try {
    read = readSync(fd, head, 0, 20, 0);
  } finally {
    closeSync(fd);
  }
  if (read < 8) return "other";
  const magic = head.readUInt32BE(0);
  // 64-bit Mach-O little-endian: CPU type 0x0100000c is arm64.
  if (magic === 0xcffaedfe) return head.readUInt32LE(4) === 0x0100000c ? "macho-arm64" : "foreign";
  // A universal file (also a Java class's magic: lipo tells them apart).
  if (magic === 0xcafebabe) return "macho-fat";
  if (magic === 0xfeedface || magic === 0xcefaedfe || magic === 0xfeedfacf) return "macho-other";
  if (magic === 0x7f454c46) {
    // ELF: 64-bit little-endian, then the machine (62 x86-64, 183 AArch64).
    const machine = head[4] === 2 && head[5] === 1 ? head.readUInt16LE(18) : 0;
    return machine === 62 ? "elf-x64" : machine === 183 ? "elf-arm64" : "foreign";
  }
  if (head.toString("latin1", 0, 2) === "MZ") return "foreign";
  return "other";
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield { path, entry };
  }
}

/** Only system libraries: a Homebrew Node links its own, which a Mac without Homebrew does not have. */
function systemLinkedOnly(file) {
  if (process.platform !== "darwin") return;
  const libs = execFileSync("otool", ["-L", file], { encoding: "utf8" })
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(" ")[0])
    .filter(Boolean);
  const foreign = libs.filter((lib) => !lib.startsWith("/usr/lib/") && !lib.startsWith("/System/Library/"));
  if (foreign.length) throw new Error(`${file} links libraries a clean Mac lacks: ${foreign.join(", ")}`);
}

const meetsEngines = (version, range) => {
  const min = /^>=\s*(\d+)\.(\d+)/.exec(range ?? "");
  if (!min) return true;
  const [major, minor] = version.replace(/^v/, "").split(".").map(Number);
  return major > Number(min[1]) || (major === Number(min[1]) && minor >= Number(min[2]));
};

/**
 * Only the runtime packages needed by Gooko (`src/`, `extensions/`) and `@earendil-works/pi-coding-agent/dist/bundle`:
 * Pi's bundle already inlines provider SDKs (openai, @google/genai, @anthropic-ai/sdk, @aws-sdk, zod, etc.), so
 * keeping them in node_modules would ship ~50 MB of unused duplicates. What is kept is derived, not listed: the server's
 * own `dependencies` (what `src/` and `extensions/` import, test/desktop-server-bundle.test.ts checks) and the pieces
 * Pi's bundle loads from node_modules instead of inlining (found from Pi's package), each with the packages it depends
 * on, and theirs. Pi's own dependency list is not walked: that is what its bundle inlines. Nor is pi-ai's, which
 * pi-durable needs beside it: its provider SDKs load only when it talks to a provider itself, and Pi's bundle does that.
 */
const PI_BUNDLE_EXTERNALS = ["@silvia-odwyer/photon-node", "jiti", "quickjs-wasi", "undici"];
const PI_PACKAGE = "@earendil-works/pi-coding-agent";
const PI_AI_PACKAGE = "@earendil-works/pi-ai";
const PI_AI_PARTS = ["@earendil-works/pi-telemetry", "partial-json"];
const UNWALKED_PACKAGES = new Set([PI_PACKAGE, PI_AI_PACKAGE]);

/** The directory of package `name` as Node finds it from `fromDir`: `node_modules/<name>` there or in a parent, up to `top`. */
function findPackageDir(name, fromDir, top) {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dir === top || dirname(dir) === dir) return undefined;
  }
}

/**
 * The installed packages `names` (looked up from `fromDir`) and everything they depend on, as name → the real
 * directories it is installed in (one per version). A dependency that is missing is an error; optional and peer
 * dependencies are taken when installed. The dependencies of a package in `unwalked` are not followed.
 */
export function dependencyDirs(fromDir, names, { unwalked = new Set(), what = "the app" } = {}) {
  const top = realpathSync(fromDir);
  const found = new Map();
  const visited = new Set();
  const visit = (name, from, required, by) => {
    const dir = findPackageDir(name, from, top);
    if (!dir) {
      if (required) throw new Error(`${what}: ${name} (needed by ${by}) is not in node_modules`);
      return;
    }
    if (!found.has(name)) found.set(name, new Set());
    found.get(name).add(dir);
    if (visited.has(dir) || unwalked.has(name)) return;
    visited.add(dir);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    for (const dep of Object.keys(pkg.dependencies ?? {})) visit(dep, dir, true, name);
    for (const dep of Object.keys(pkg.optionalDependencies ?? {})) visit(dep, dir, false, name);
    for (const dep of Object.keys(pkg.peerDependencies ?? {})) visit(dep, dir, false, name);
  };
  for (const [name, from, by] of names) visit(name, from === undefined ? top : realpathSync(from), true, by);
  return found;
}

/**
 * The server's packages found from `serverDir` (its `package.json` and the `node_modules` beside it or above it): the
 * roots above and everything they depend on, as name → directories. With `inlinedByPi`, also the packages Pi's bundle
 * inlines (its own dependency tree), whose code ships inside Pi's `dist/bundle` though their directories are dropped.
 */
export function serverPackageDirs(serverDir, { inlinedByPi = false } = {}) {
  const own = JSON.parse(readFileSync(join(serverDir, "package.json"), "utf8"));
  const [pi, piAi] = [PI_PACKAGE, PI_AI_PACKAGE].map((name) => {
    const dir = findPackageDir(name, realpathSync(serverDir), realpathSync(serverDir));
    if (!dir) throw new Error(`server bundle: ${name} is not in node_modules`);
    return dir;
  });
  const roots = [
    ...Object.keys(own.dependencies ?? {}).map((name) => [name, undefined, "the server"]),
    ...PI_BUNDLE_EXTERNALS.map((name) => [name, pi, PI_PACKAGE]),
    ...PI_AI_PARTS.map((name) => [name, piAi, PI_AI_PACKAGE]),
  ];
  return dependencyDirs(serverDir, roots, { unwalked: inlinedByPi ? new Set() : UNWALKED_PACKAGES, what: "server bundle" });
}

/** The names of the packages the server needs at run time (see `serverPackageDirs`): what its node_modules keeps. */
export function keptServerPackages(serverDir) {
  return new Set(serverPackageDirs(serverDir).keys());
}

function dirBytes(dir) {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const { path, entry } of walk(dir)) {
    if (entry.isFile()) total += statSync(path).size;
  }
  return total;
}

function bundleNode(repoRoot, resources) {
  const node = realpathSync(process.env.GOOKO_NODE_BINARY || process.execPath);
  const engines = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).engines?.node;
  const version = execFileSync(node, ["--version"], { encoding: "utf8" }).trim();
  if (!meetsEngines(version, engines)) throw new Error(`${node} is Node ${version}; the server needs ${engines}`);
  if (binaryKind(node) !== NATIVE[HOST_TARGET]) throw new Error(`${node} is not a ${HOST_TARGET} binary`);
  systemLinkedOnly(node);
  const license = join(dirname(dirname(node)), "LICENSE");
  if (!existsSync(license)) throw new Error(`Node's LICENSE is not beside ${node} (expected ${license}); use an official Node build`);
  const dest = join(resources, "node");
  cpSync(node, dest);
  chmodSync(dest, 0o755);
  // Strip local symbols (~23 MB saved) and, on a Mac, apply a temporary ad-hoc signature so Apple Silicon lets
  // bundleServer execute it for smoke checks before package.mjs signs all Mach-O files with the final certificate.
  execFileSync("strip", ["-x", dest], { stdio: "inherit" });
  if (process.platform === "darwin") execFileSync("codesign", ["--force", "--sign", "-", dest], { stdio: "inherit" });
  cpSync(license, join(resources, "licenses", "node.txt"));
  return version;
}

/**
 * Deduplicates @earendil-works/pi-coding-agent onto its prebuilt `dist/bundle/` and drops transitive SDK packages
 * that `dist/bundle` already inlines.
 */
function pruneRedundantServerPackages(modules) {
  let removed = 0;
  const kept = keptServerPackages(dirname(modules));
  const piDir = join(modules, "@earendil-works", "pi-coding-agent");
  const piBundleIndex = join(piDir, "dist", "bundle", "index.js");
  if (!existsSync(piBundleIndex)) return 0;

  // Redirect `@earendil-works/pi-coding-agent` main & `.` export to the bundled entry so `src/` and `extensions/`
  // resolve the self-contained bundle rather than unbundled `dist/index.js`.
  const piPkgPath = join(piDir, "package.json");
  const piPkg = JSON.parse(readFileSync(piPkgPath, "utf8"));
  piPkg.main = "./dist/bundle/index.js";
  piPkg.exports = {
    ".": { import: "./dist/bundle/index.js" },
  };
  writeFileSync(piPkgPath, `${JSON.stringify(piPkg, null, 2)}\n`, "utf8");

  const piRedundant = [
    "dist/extensions",
    "dist/utils",
    "dist/cli",
    "dist/bun",
    "dist/package-manager-cli.js",
    "dist/main.js",
    "dist/config.js",
    "dist/migrations.js",
    "dist/index.js",
    "dist/rpc-entry.js",
    "dist/cli.js",
    "node_modules",
    "CHANGELOG.md",
  ];
  for (const rel of piRedundant) {
    const target = join(piDir, rel);
    if (!existsSync(target)) continue;
    removed += statSync(target).isDirectory() ? dirBytes(target) : statSync(target).size;
    rmSync(target, { recursive: true, force: true });
  }
  // Keep only runtime asset files inside `dist/core/export-html` and `dist/modes/interactive/theme`
  // (`getExportTemplateDir()` / `getThemesDir()`), dropping all unbundled JS modules inside `dist/core` & `dist/modes`.
  const pruneSubtreeExcept = (baseDir, keepRelPaths) => {
    if (!existsSync(baseDir)) return;
    const keepSet = new Set(keepRelPaths.map((rel) => join(baseDir, rel)));
    const keepPrefixes = keepRelPaths.flatMap((rel) => {
      const parts = rel.split("/");
      return parts.slice(0, -1).map((_, idx) => join(baseDir, ...parts.slice(0, idx + 1)));
    });
    const prefixSet = new Set(keepPrefixes);
    const prune = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (keepSet.has(p)) continue;
        if (entry.isDirectory() && prefixSet.has(p)) {
          prune(p);
          continue;
        }
        removed += entry.isDirectory() ? dirBytes(p) : statSync(p).size;
        rmSync(p, { recursive: true, force: true });
      }
    };
    prune(baseDir);
  };
  pruneSubtreeExcept(join(piDir, "dist", "core"), ["export-html/template.html", "export-html/template.css", "export-html/template.js", "export-html/vendor"]);
  pruneSubtreeExcept(join(piDir, "dist", "modes"), ["interactive/theme/dark.json", "interactive/theme/light.json"]);

  for (const entry of readdirSync(modules, { withFileTypes: true })) {
    const name = entry.name;
    if (name === ".bin") {
      const binDir = join(modules, name);
      removed += dirBytes(binDir);
      rmSync(binDir, { recursive: true, force: true });
      continue;
    }
    if (!entry.isDirectory()) {
      if (name !== ".pnpm-workspace-state-v1.json") continue;
      removed += statSync(join(modules, name)).size;
      rmSync(join(modules, name), { force: true });
      continue;
    }
    if (name.startsWith("@")) {
      const scopeDir = join(modules, name);
      for (const sub of readdirSync(scopeDir, { withFileTypes: true })) {
        const fullName = `${name}/${sub.name}`;
        if (!kept.has(fullName)) {
          const target = join(scopeDir, sub.name);
          removed += dirBytes(target);
          rmSync(target, { recursive: true, force: true });
        }
      }
      if (readdirSync(scopeDir).length === 0) rmSync(scopeDir, { recursive: true, force: true });
    } else if (!kept.has(name)) {
      const target = join(modules, name);
      removed += dirBytes(target);
      rmSync(target, { recursive: true, force: true });
    }
  }
  return removed;
}

/** The production dependencies as real files, laid out the way Node resolves them. */
function bundleDependencies(repoRoot, server) {
  const deploy = join(tmpdir(), `gooko-server-deploy-${process.pid}`);
  rmSync(deploy, { recursive: true, force: true });
  try {
    execFileSync("pnpm", ["--filter", "gooko", "deploy", "--prod", "--config.node-linker=hoisted", deploy], { cwd: repoRoot, stdio: "inherit" });
    cpSync(join(deploy, "node_modules"), join(server, "node_modules"), { recursive: true, verbatimSymlinks: true });
  } finally {
    rmSync(deploy, { recursive: true, force: true });
  }
  const modules = join(server, "node_modules");
  rmSync(join(modules, ".pnpm"), { recursive: true, force: true });
  rmSync(join(modules, ".modules.yaml"), { force: true });
  let removed = pruneRedundantServerPackages(modules);
  const daemons = join(modules, "@earendil-works", "pi-env", "bin");
  for (const name of readdirSync(daemons)) {
    if (DAEMONS.has(name)) continue;
    removed += dirBytes(join(daemons, name));
    rmSync(join(daemons, name), { recursive: true });
  }
  for (const { path, entry } of [...walk(modules)]) {
    if (!existsSync(path) || path.startsWith(daemons)) continue;
    // `.bin` links (Pi's CLI runs as `node <entry>`), source maps, type declarations.
    if (entry.isSymbolicLink() || /\.(map|d\.ts|d\.mts|d\.cts)$/.test(entry.name)) {
      removed += entry.isSymbolicLink() ? 0 : statSync(path).size;
      rmSync(path);
      continue;
    }
    const kind = binaryKind(path);
    if (kind === "macho-fat") {
      // Without lipo (not on a Mac) a Java class cannot be told apart: neither has a place on Linux.
      let archs;
      try {
        archs = execFileSync("lipo", ["-archs", path], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
          .trim()
          .split(/\s+/);
      } catch {
        continue;
      }
      const before = statSync(path).size;
      // Apple silicon only: the arm64 slice stays; a universal file without one is another system's.
      if (archs.includes("arm64")) execFileSync("lipo", ["-thin", "arm64", path, "-output", path]);
      else rmSync(path);
      removed += before - (existsSync(path) ? statSync(path).size : 0);
      continue;
    }
    // Native files of other systems: they would only be dead weight, and the notary refuses code it cannot sign.
    if (kind !== "other" && kind !== NATIVE[HOST_TARGET]) {
      removed += statSync(path).size;
      rmSync(path);
    }
  }
  for (const { path, entry } of walk(modules)) if (entry.isSymbolicLink()) throw new Error(`a link is left in node_modules: ${path}`);
  return removed;
}

function download(url, file) {
  const proxy = process.env.GOOKO_HTTP_PROXY;
  execFileSync("curl", ["-fsSL", "--retry", "3", ...(proxy ? ["--proxy", proxy] : []), "-o", file, url], { stdio: "inherit" });
}

function bundleTools(cacheDir, resources) {
  mkdirSync(cacheDir, { recursive: true });
  for (const tool of TOOLS) {
    const build = tool.builds[HOST_TARGET];
    const archive = join(cacheDir, build.file);
    const sha = () => createHash("sha256").update(readFileSync(archive)).digest("hex");
    if (!existsSync(archive) || sha() !== build.sha256) download(`${tool.download}${build.file}`, archive);
    if (sha() !== build.sha256) throw new Error(`${archive} does not match its pinned SHA-256`);
    const unpacked = join(cacheDir, `${tool.name}-unpacked`);
    rmSync(unpacked, { recursive: true, force: true });
    mkdirSync(unpacked);
    execFileSync("tar", ["xzf", archive, "-C", unpacked, "--strip-components", "1"]);
    const binary = join(unpacked, tool.name);
    if (binaryKind(binary) !== NATIVE[HOST_TARGET]) throw new Error(`${binary} is not a ${HOST_TARGET} binary`);
    systemLinkedOnly(binary);
    cpSync(binary, join(resources, "bin", tool.name));
    chmodSync(join(resources, "bin", tool.name), 0o755);
    const licenses = tool.licenses.filter((name) => existsSync(join(unpacked, name)));
    writeFileSync(join(resources, "licenses", `${tool.name}.txt`), licenses.map((name) => readFileSync(join(unpacked, name), "utf8")).join("\n\n"));
    rmSync(unpacked, { recursive: true, force: true });
  }
}

const gitHead = (repoRoot) => {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
};

/**
 * Fills `resources` and returns the native files in it (the app signs them before the helper itself). `release` goes
 * into release.json: the app's version and build, or a package's with its `kind`.
 */
export async function bundleServer({ repoRoot, resources, release, cacheDir }) {
  if (!NATIVE[HOST_TARGET]) throw new Error(`no server bundle for ${HOST_TARGET}`);
  const server = join(resources, "server");
  for (const dir of ["server", "bin", "licenses"]) rmSync(join(resources, dir), { recursive: true, force: true });
  rmSync(join(resources, "node"), { force: true });
  mkdirSync(join(resources, "bin"), { recursive: true });
  mkdirSync(join(resources, "licenses"), { recursive: true });
  mkdirSync(server, { recursive: true });

  for (const part of SERVER_PARTS) cpSync(join(repoRoot, part), join(server, part), { recursive: true });
  const commit = gitHead(repoRoot);
  writeFileSync(join(server, "release.json"), `${JSON.stringify({ ...release, ...(commit ? { commit } : {}) }, null, 2)}\n`);
  const removed = bundleDependencies(repoRoot, server);
  const nodeVersion = bundleNode(repoRoot, resources);
  bundleTools(cacheDir, resources);

  // It starts: Pi loads and its command line answers, run by the bundled Node from the bundled tree,
  // model-auth + extensions resolve `@earendil-works/pi-coding-agent` cleanly via `dist/bundle/index.js`, the
  // cua-driver client finds `@earendil-works/pi-mcp`.
  const node = join(resources, "node");
  const pi = execFileSync(node, [join(server, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js"), "--version"], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", HOME: tmpdir() },
  }).trim();
  // src/server.ts, src/conversations.ts and src/gooko.ts load (without starting) nearly everything src/main.ts does.
  const smokeEntries = [
    join(server, "src", "release.ts"),
    join(server, "src", "mcp-stdio.ts"),
    join(server, "src", "server.ts"),
    join(server, "src", "conversations.ts"),
    join(server, "src", "gooko.ts"),
    join(server, "extensions", "subagent", "index.ts"),
  ];
  for (const entry of smokeEntries) {
    execFileSync(node, ["--input-type=module", "-e", `await import(${JSON.stringify(entry)})`], { stdio: "inherit" });
  }
  // Read by the server only once an agent works on another computer; the app runs the daemon of its own kind (electron/machine-access.ts).
  const daemon = `const { Connection, localDaemon } = await import("@earendil-works/pi-env");
    const connection = new Connection({ command: [localDaemon()] });
    await connection.info();
    await connection.close();`;
  execFileSync(node, ["--input-type=module", "-e", daemon], { cwd: server, stdio: "inherit" });
  const smokePiDir = join(tmpdir(), `gooko-bundle-smoke-${process.pid}`);
  rmSync(smokePiDir, { recursive: true, force: true });
  mkdirSync(smokePiDir, { recursive: true });
  try {
    execFileSync(node, [join(server, "src", "model-auth", "worker.ts"), "list"], {
      cwd: server,
      env: { PATH: "/usr/bin:/bin", HOME: tmpdir(), PI_CODING_AGENT_DIR: smokePiDir },
      stdio: "inherit",
    });
    // An MCP sign-in loads Pi's; there is no server to sign in to.
    execFileSync(node, [join(server, "src", "mcp", "login-worker.ts"), "none"], {
      env: { PATH: "/usr/bin:/bin", HOME: tmpdir(), PI_CODING_AGENT_DIR: smokePiDir },
      stdio: ["ignore", "ignore", "inherit"],
    });
    // An agent starts, opens a new conversation's store and ends with its input. It wants a model it could use; none is asked.
    execFileSync(node, [join(server, "src", "agent", "start.ts"), JSON.stringify({ sessionDir: smokePiDir })], {
      cwd: smokePiDir,
      env: { PATH: "/usr/bin:/bin", HOME: smokePiDir, PI_CODING_AGENT_DIR: smokePiDir, ANTHROPIC_API_KEY: "unused" },
      stdio: ["ignore", "inherit", "inherit"],
    });
  } finally {
    rmSync(smokePiDir, { recursive: true, force: true });
  }

  const native = [...walk(resources)].filter(({ entry, path }) => entry.isFile() && binaryKind(path) === NATIVE[HOST_TARGET]).map(({ path }) => path);
  const size = Number(execFileSync("du", ["-sk", resources], { encoding: "utf8" }).split("\t")[0]) * 1024;
  console.log(
    `server bundled for ${HOST_TARGET}: Node ${nodeVersion}, Pi ${pi}, ${(size / 2 ** 20).toFixed(0)} MB (${(removed / 2 ** 20).toFixed(0)} MB of maps, types and other systems' files left out); ${native.length} native files: ${native.map((file) => relative(resources, file)).join(", ")}`,
  );
  return native;
}
