// The THIRD_PARTY_NOTICES.txt the packaged app carries (apps/desktop/scripts/third-party-notices.mjs): how it is
// written, and that this checkout's install gives every shipped package its license text.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, it } from "node:test";
import { scratch } from "./helpers.ts";

interface NoticePackage {
  name: string;
  version: string;
  license?: string;
  source?: string;
  note?: string;
  parts: string[];
  texts: { file: string; text: string }[];
}

const repoRoot = join(import.meta.dirname, "..");
const desktopDir = join(repoRoot, "apps", "desktop");
const notices: {
  renderNotices(input: { product: string; version: string; packages: NoticePackage[] }): string;
  licenseFiles(dir: string): string[];
  sourceUrl(pkg: Record<string, unknown>): string | undefined;
  readPackage(dir: string, part: string): NoticePackage;
  installedPackages(input: { repoRoot: string; desktopDir: string }): NoticePackage[];
  vendoredMaterial(repoRoot: string): NoticePackage[];
  declarationsOnly(name: string): boolean;
  WITHOUT_LICENSE_FILE: Set<string>;
} = await import(new URL("../apps/desktop/scripts/third-party-notices.mjs", import.meta.url).href);
const bundle: {
  keptServerPackages(serverDir: string): Set<string>;
  dependencyDirs(fromDir: string, names: [string, string | undefined, string][]): Map<string, Set<string>>;
  TOOLS: { download: string; version: string }[];
} = await import(new URL("../apps/desktop/scripts/server-bundle.mjs", import.meta.url).href);

const fixture: NoticePackage[] = [
  {
    name: "zeta",
    version: "1.0.0",
    license: "MIT",
    source: "https://github.com/acme/zeta",
    parts: ["server"],
    texts: [{ file: "LICENSE", text: "Zeta MIT text\r\n" }],
  },
  { name: "alpha", version: "2.0.0", license: "ISC", parts: ["app"], texts: [] },
  {
    name: "@acme/app",
    version: "0.1.0",
    license: "Apache-2.0",
    parts: ["app"],
    texts: [
      { file: "NOTICE", text: "Acme notice" },
      { file: "LICENSE", text: "Apache text  " },
    ],
  },
  { name: "zeta", version: "1.0.0", license: "MIT", parts: ["app"], texts: [{ file: "LICENSE", text: "Zeta MIT text" }] },
  { name: "zeta", version: "0.9.0", license: "MIT", parts: ["app"], texts: [{ file: "COPYING", text: "Old zeta" }] },
];

describe("third-party notices: the text", () => {
  const text = notices.renderNotices({ product: "Gooko", version: "0.1.0 (7)", packages: fixture });

  it("has one entry per name and version, sorted, with the parts that ship it", () => {
    const heads = [...text.matchAll(/^-{80}\n(.+)$/gm)].map((m) => m[1]);
    assert.deepEqual(heads, ["@acme/app 0.1.0", "alpha 2.0.0", "zeta 0.9.0", "zeta 1.0.0"]);
    assert.match(text, /zeta 1\.0\.0\nLicense: MIT\nSource: https:\/\/github\.com\/acme\/zeta\nShips in: app, server\n\n--- LICENSE\n\nZeta MIT text\n/);
    assert.match(text, /^4 packages\./m);
  });

  it("carries every license and notice file, and says when a package has none", () => {
    assert.match(text, /@acme\/app 0\.1\.0\nLicense: Apache-2\.0\nShips in: app\n\n--- LICENSE\n\nApache text\n\n--- NOTICE\n\nAcme notice\n/);
    assert.match(text, /alpha 2\.0\.0\nLicense: ISC\nShips in: app\n\nThe package carries no license file; its license is ISC, as its package\.json says\.\n/);
  });

  it("is the same text whatever the order of the packages", () => {
    assert.equal(notices.renderNotices({ product: "Gooko", version: "0.1.0 (7)", packages: [...fixture].reverse() }), text);
    assert.ok(!text.includes("\r"));
  });

  it("reads license files in any case and the source in npm's forms", () => {
    const dir = scratch("notices-pkg");
    for (const name of ["license", "LICENCE.md", "COPYING.txt", "Notice", "README.md", "licenses.js"]) writeFileSync(join(dir, name), name);
    mkdirSync(join(dir, "LICENSES"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", version: "1.0.0", repository: "github:acme/app" }));
    assert.deepEqual(notices.licenseFiles(dir), ["COPYING.txt", "LICENCE.md", "Notice", "license", "licenses.js"]);
    assert.equal(notices.readPackage(dir, "app").source, "https://github.com/acme/app");
    assert.equal(notices.sourceUrl({ repository: { url: "git+https://github.com/acme/app.git" } }), "https://github.com/acme/app");
    assert.equal(notices.sourceUrl({ repository: "git@github.com:acme/app.git" }), "https://github.com/acme/app");
    assert.equal(notices.sourceUrl({ repository: "acme/app" }), "https://github.com/acme/app");
    assert.equal(notices.sourceUrl({ homepage: "https://example.com" }), "https://example.com");
  });
});

describe("third-party notices: this checkout's install", () => {
  const packages = notices.installedPackages({ repoRoot, desktopDir });
  const byName = new Map<string, NoticePackage[]>();
  for (const p of packages) byName.set(p.name, [...(byName.get(p.name) ?? []), p]);
  const desktop = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8"));
  const desktopNames = bundle.dependencyDirs(
    desktopDir,
    Object.keys(desktop.dependencies).map((name): [string, undefined, string] => [name, undefined, "desktop"]),
  );

  it("has every kept server package and every desktop production dependency, each with its license text or listed", () => {
    const shipped = new Set([...bundle.keptServerPackages(repoRoot), ...desktopNames.keys()].filter((name) => !notices.declarationsOnly(name)));
    const missing = [...shipped].filter((name) => !byName.has(name));
    assert.deepEqual(missing, [], "shipped but not in the notices");
    const withoutText = [...shipped, ...byName.keys()].filter(
      (name) => (byName.get(name) ?? []).some((p) => p.texts.every((t) => !t.text.trim())) && !notices.WITHOUT_LICENSE_FILE.has(name),
    );
    assert.deepEqual([...new Set(withoutText)], [], "no license file: add the package to WITHOUT_LICENSE_FILE once its license is checked");
  });

  it("states a license for every package and lists no package that has a license file", () => {
    assert.deepEqual(
      packages.filter((p) => !p.license).map((p) => p.name),
      [],
    );
    const listedWithText = [...notices.WITHOUT_LICENSE_FILE].filter((name) => byName.get(name)?.every((p) => p.texts.length > 0));
    assert.deepEqual(listedWithText, [], "these carry a license file now: take them off WITHOUT_LICENSE_FILE");
  });

  it("carries the MIT material kept in the repository, with its copyright and license text, as NOTICE names it", () => {
    // The window's code holds components started from affectUI and the logos from models.dev: MIT asks for the
    // copyright line and the license text wherever they ship, the app's notices included.
    const vendored = notices.vendoredMaterial(repoRoot);
    assert.deepEqual(
      vendored.map((p) => p.name),
      ["affectUI", "models.dev"],
    );
    const noticeFile = readFileSync(join(repoRoot, "NOTICE"), "utf8");
    const text = notices.renderNotices({ product: "Gooko", version: "0.1.0 (7)", packages: vendored });
    for (const p of vendored) {
      const license = p.texts[0]!.text;
      assert.match(license, /^MIT License\n\nCopyright \(c\) \d{4} .+\n\nPermission is hereby granted/, p.name);
      assert.ok(noticeFile.includes(`${p.name} (`), `NOTICE names ${p.name}`);
      assert.ok(text.includes(`${p.name} ${p.version}\nLicense: MIT\n`) && text.includes(license), p.name);
      assert.deepEqual(p.parts, ["app"]);
    }
  });

  it("pins each bundled tool's version in its download", () => {
    for (const tool of bundle.TOOLS) assert.ok(tool.download.includes(`/${tool.version}/`) || tool.download.includes(`/v${tool.version}/`), tool.download);
  });
});

describe("third-party notices: Settings opens the app's file", () => {
  const { registerOsBridge } = createRequire(import.meta.url)("../apps/desktop/electron/os-bridge.ts");
  const open = (file: string | undefined, trusted = true) => {
    const handlers = new Map<string, (event: unknown) => Promise<boolean>>();
    const opened: string[] = [];
    registerOsBridge({
      ipcMain: {
        handle: (channel: string, listener: (event: unknown) => Promise<boolean>) => handlers.set(channel, listener),
        on: () => {},
      },
      shell: {
        openPath: async (path: string) => {
          opened.push(path);
          return "";
        },
        openExternal: async () => {},
        showItemInFolder: () => {},
      },
      trusted: () => trusted,
      isLocalSession: () => false,
      getActiveConnectionUrl: () => undefined,
      getHostInfo: () => undefined,
      isLoopbackHost: () => false,
      thirdPartyNotices: () => file,
    });
    const handler = handlers.get("gooko:openThirdPartyNotices");
    assert.ok(handler);
    return handler({}).then((ok) => ({ ok, opened }));
  };

  it("opens the file the main process names, from a remote session too, and nothing for an untrusted sender", async () => {
    const file = join(scratch("notices-open"), "THIRD_PARTY_NOTICES.txt");
    writeFileSync(file, "notices");
    assert.deepEqual(await open(file), { ok: true, opened: [file] });
    assert.deepEqual(await open(file, false), { ok: false, opened: [] });
    assert.deepEqual(await open(undefined), { ok: false, opened: [] });
    assert.deepEqual(await open(join(scratch("notices-none"), "THIRD_PARTY_NOTICES.txt")), { ok: false, opened: [] });
  });
});
