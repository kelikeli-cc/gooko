// The THIRD_PARTY_NOTICES.txt that scripts/package.mjs puts in Gooko.app/Contents/Resources: for every package the
// app ships, its name, version, license and the license texts the package carries. What ships: the desktop app's
// production dependencies (bundled into the window's code or kept beside the main process), the server's kept
// node_modules and what Pi's bundle inlines (scripts/server-bundle.mjs), Electron, the bundled Node, ripgrep and fd,
// and the MIT material kept in the repository itself (VENDORED).
// `renderNotices` is the pure part (packages in, text out); the rest reads the installed packages.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { READ_BY_HAND } from "../../../scripts/licenses.mjs";
import { dependencyDirs, serverPackageDirs, TOOLS } from "./server-bundle.mjs";

export const NOTICES_FILE = "THIRD_PARTY_NOTICES.txt";

/**
 * Packages that ship no license or notice file of their own: their entry carries the license their package.json
 * states and where the source is. test/third-party-notices.test.ts fails on one that is not listed here.
 */
export const WITHOUT_LICENSE_FILE = new Set([
  "@aws-sdk/credential-provider-http",
  "@aws-sdk/credential-provider-login",
  "@aws-sdk/nested-clients",
  "@earendil-works/chord",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-ai",
  "@earendil-works/pi-codemode",
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-durable",
  "@earendil-works/pi-env",
  "@earendil-works/pi-mcp",
  "@earendil-works/pi-schema",
  "@earendil-works/pi-telemetry",
  "@earendil-works/pi-tui",
  "@stylexjs/stylex",
  "data-uri-to-buffer",
  "fastdom",
  "proxy-agent-negotiate",
  "standardwebhooks",
  "strictdom",
]);

const RULE = "-".repeat(80);

/** A package's license and notice files at its top level: LICENSE*, LICENCE*, COPYING*, NOTICE*, in any case. */
export function licenseFiles(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^(licen[cs]e|copying|notice)/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

const normalizeText = (text) =>
  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();

/** The package's source as an https URL, from `repository` (any of npm's forms) or `homepage`. */
export function sourceUrl(pkg) {
  const repo = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
  if (repo) {
    const shorthand = /^(?:(github|gitlab|bitbucket):)?([\w.-]+\/[\w.-]+)$/.exec(repo);
    if (shorthand) {
      const host = { gitlab: "gitlab.com", bitbucket: "bitbucket.org" }[shorthand[1]] ?? "github.com";
      return `https://${host}/${shorthand[2]}`;
    }
    const url = repo
      .replace(/^git\+/, "")
      .replace(/^git:\/\//, "https://")
      .replace(/^ssh:\/\/git@/, "https://")
      .replace(/^git@([^:]+):/, "https://$1/")
      .replace(/\.git$/, "");
    if (/^https?:\/\//.test(url)) return url;
  }
  return typeof pkg.homepage === "string" ? pkg.homepage : undefined;
}

/** The license id package.json states (`license`, or the older `licenses` list), else the one read by hand. */
function licenseId(pkg) {
  if (typeof pkg.license === "string") return pkg.license;
  if (typeof pkg.license?.type === "string") return pkg.license.type;
  if (Array.isArray(pkg.licenses)) {
    const ids = pkg.licenses.map((l) => (typeof l === "string" ? l : l?.type)).filter(Boolean);
    if (ids.length) return ids.length === 1 ? ids[0] : `(${ids.join(" OR ")})`;
  }
  return READ_BY_HAND.get(`${pkg.name}@${pkg.version}`);
}

/** One installed package as an entry of the notices: `part` says which part of the app ships it. */
export function readPackage(dir, part) {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  return {
    name: pkg.name,
    version: pkg.version,
    license: licenseId(pkg),
    source: sourceUrl(pkg),
    parts: [part],
    texts: licenseFiles(dir).map((file) => ({ file, text: readFileSync(join(dir, file), "utf8") })),
  };
}

/** Type declarations only: nothing of them ships (the server's copy drops `.d.ts` files, bundles never had them). */
export const declarationsOnly = (name) => name.startsWith("@types/");

/** Every directory of every package in `found` (name → directories), read with `part`. */
const readAll = (found, part) => [...found].filter(([name]) => !declarationsOnly(name)).flatMap(([, dirs]) => [...dirs].map((dir) => readPackage(dir, part)));

/** The packages the server ships, with what Pi's bundle inlines. */
export const serverPackages = (repoRoot) => readAll(serverPackageDirs(repoRoot, { inlinedByPi: true }), "server");

/**
 * The installed packages the app ships, read from this checkout's install: the desktop app's production dependencies
 * and the server's (with what Pi's bundle inlines). Node, ripgrep, fd and Electron are added by the packaging, which
 * has their files.
 */
export function installedPackages({ repoRoot, desktopDir }) {
  const desktop = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8"));
  const desktopRoots = Object.keys(desktop.dependencies ?? {}).map((name) => [name, undefined, desktop.name]);
  return [...readAll(dependencyDirs(desktopDir, desktopRoots, { what: "desktop app" }), "app"), ...serverPackages(repoRoot)];
}

/** The server's Node, ripgrep and fd, with the license files scripts/server-bundle.mjs ships in `resources`/licenses. */
export function serverComponents({ resources, nodeVersion }) {
  const licenses = join(resources, "licenses");
  return [
    {
      name: "Node.js",
      version: nodeVersion.replace(/^v/, ""),
      license: "MIT, and the licenses of its bundled parts below",
      source: "https://github.com/nodejs/node",
      parts: ["server"],
      texts: [{ file: "LICENSE", text: readFileSync(join(licenses, "node.txt"), "utf8") }],
    },
    ...TOOLS.map((tool) => ({
      name: tool.title,
      version: tool.version,
      license: tool.spdx,
      source: tool.source,
      parts: ["server"],
      texts: [{ file: `${tool.name}'s ${tool.licenses.join(", ")}`, text: readFileSync(join(licenses, `${tool.name}.txt`), "utf8") }],
    })),
  ];
}

/**
 * What the app's packaging copies in besides npm packages: Electron (from the distribution the packager used), and
 * what the server helper brings.
 */
export function bundledComponents({ electronDir, electronVersion, helperResources, nodeVersion }) {
  return [
    {
      name: "Electron",
      version: electronVersion,
      license: "MIT",
      source: "https://github.com/electron/electron",
      parts: ["app"],
      note: "Chromium's and its parts' licenses: LICENSES.chromium.html beside this file.",
      texts: [{ file: "LICENSE", text: readFileSync(join(electronDir, "LICENSE"), "utf8") }],
    },
    ...serverComponents({ resources: helperResources, nodeVersion }),
  ];
}

/**
 * Material under an open-source license that sits in the repository rather than in a package, and ships in the window's
 * code. Each folder has a LICENSE.md with the license text in a fenced block; NOTICE names each one too.
 */
export const VENDORED = [
  {
    name: "affectUI",
    version: "free components",
    license: "MIT",
    source: "https://github.com/flohoeller/affectui",
    note: "Some components in apps/desktop/src/components/ui/ started from these, since rebuilt.",
    licenseFile: "apps/desktop/src/components/ui/LICENSE.md",
  },
  {
    name: "models.dev",
    version: "51a790d6",
    license: "MIT",
    source: "https://github.com/anomalyco/models.dev",
    note: "The model providers' logos (apps/desktop/src/assets/providers/), their owners' trademarks.",
    licenseFile: "apps/desktop/src/assets/providers/LICENSE.md",
  },
];

/** VENDORED as entries of the notices, each with the license text of its LICENSE.md. */
export function vendoredMaterial(repoRoot) {
  return VENDORED.map(({ licenseFile, ...entry }) => {
    const text = /```\n([\s\S]*?)\n```/.exec(readFileSync(join(repoRoot, licenseFile), "utf8"))?.[1];
    if (!text) throw new Error(`${licenseFile} has no license text in a fenced block`);
    return { ...entry, parts: ["app"], texts: [{ file: "LICENSE", text }] };
  });
}

const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The notices text: one entry per name and version, sorted, with the parts that ship it and every license text it
 * carries. The same packages in any order give the same text.
 */
export function renderNotices({ product, version, packages }) {
  const merged = new Map();
  for (const p of packages) {
    const key = `${p.name}@${p.version}`;
    const seen = merged.get(key);
    if (!seen) {
      merged.set(key, { ...p, parts: new Set(p.parts), texts: new Map(p.texts.map((t) => [t.file, t.text])) });
      continue;
    }
    for (const part of p.parts) seen.parts.add(part);
    for (const t of p.texts) if (!seen.texts.has(t.file)) seen.texts.set(t.file, t.text);
    seen.license ??= p.license;
    seen.source ??= p.source;
    seen.note ??= p.note;
  }
  const entries = [...merged.values()].sort(
    (a, b) => order(a.name.toLowerCase(), b.name.toLowerCase()) || order(a.name, b.name) || order(a.version, b.version),
  );
  const out = [
    `Third-party software in ${product} ${version}`,
    "",
    `${product} is licensed under the Apache License, Version 2.0. It includes the software listed below, each under`,
    ...(entries.some((e) => e.parts.has("app"))
      ? [
          "its own license. Electron's license and Chromium's notices are in LICENSE.electron.txt and LICENSES.chromium.html",
          "beside this file.",
          "",
          `${entries.length} packages. "Ships in" says where: app (the desktop app), server (the server inside it).`,
        ]
      : ["its own license.", "", `${entries.length} packages.`]),
  ];
  for (const e of entries) {
    out.push("", RULE, `${e.name} ${e.version}`, `License: ${e.license ?? "not stated"}`);
    if (e.source) out.push(`Source: ${e.source}`);
    out.push(`Ships in: ${[...e.parts].sort(order).join(", ")}`);
    if (e.note) out.push(e.note);
    const texts = [...e.texts].sort(([a], [b]) => order(a, b));
    if (texts.length === 0) out.push("", `The package carries no license file; its license is ${e.license ?? "not stated"}, as its package.json says.`);
    for (const [file, text] of texts) out.push("", `--- ${file}`, "", normalizeText(text));
  }
  return `${out.join("\n")}\n`;
}
