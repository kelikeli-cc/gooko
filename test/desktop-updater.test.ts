// The desktop updater (apps/desktop/electron/updater.ts, updater-stage.ts, delta-update.ts): which release is newer,
// release addresses, the signature and archive checks, the delta update and the atomic swap. The public feed it reads:
// test/desktop-public-release.test.ts.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { parseByteRange } from "../src/files/http-range.ts";

const require = createRequire(import.meta.url);
const {
  isNewerDesktopRelease,
  releaseAssetUrl,
  inspectInstallTarget,
  parseDesignatedRequirement,
  validateZipEntries,
  validateAaEntries,
  buildAtomicSwapScript,
} = require("../apps/desktop/electron/updater.ts");
const { applyDeltaUpdate, buildDeltaPack } = require("../apps/desktop/electron/delta-update.ts");

/** Where the tests' release files are said to be; `serveFiles` answers for it. */
const RELEASE_HOST = "https://releases.example.com";

/**
 * The files in `dir` over plain HTTP on loopback, with byte ranges (206, 416), standing in for `RELEASE_HOST`: `rewrite`
 * turns an address there into one here.
 */
async function serveFiles(dir: string): Promise<{ base: string; rewrite: (url: string) => string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    let data: Buffer;
    try {
      data = readFileSync(join(dir, basename(new URL(req.url ?? "/", "http://localhost").pathname)));
    } catch {
      res.writeHead(404).end();
      return;
    }
    const range = parseByteRange(typeof req.headers.range === "string" ? req.headers.range : undefined, data.length);
    if (range === "invalid") {
      res.writeHead(416, { "Content-Range": `bytes */${data.length}` }).end();
    } else if (range === "none") {
      res.writeHead(200, { "Content-Length": data.length }).end(data);
    } else {
      res
        .writeHead(206, { "Content-Range": `bytes ${range.start}-${range.end}/${data.length}`, "Content-Length": range.end - range.start + 1 })
        .end(data.subarray(range.start, range.end + 1));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  return {
    base,
    rewrite: (url) => url.replace(RELEASE_HOST, base),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

describe("desktop updater", () => {
  it("compares semver + build + architecture and adds the release to an https address", () => {
    const cur = { version: "0.1.0", build: 2, arch: "arm64", platform: "darwin" };
    assert.equal(isNewerDesktopRelease(cur, { version: "0.1.0", build: 2, arch: "arm64", platform: "darwin" }), false);
    assert.equal(isNewerDesktopRelease(cur, { version: "0.1.0", build: 3, arch: "arm64", platform: "darwin" }), true);
    assert.equal(isNewerDesktopRelease(cur, { version: "0.1.1", build: 1, arch: "arm64", platform: "darwin" }), true);
    assert.equal(isNewerDesktopRelease(cur, { version: "0.1.0", build: 5, arch: "x64", platform: "darwin" }), false);
    // A prerelease comes before its release, whatever the builds: a beta tester gets the release, a hotfix of the
    // version before is not offered over the next one's beta.
    const beta = { version: "0.2.0-beta.1", build: 204, arch: "arm64", platform: "darwin" };
    assert.equal(isNewerDesktopRelease(beta, { version: "0.2.0", build: 205, arch: "arm64", platform: "darwin" }), true);
    assert.equal(isNewerDesktopRelease(beta, { version: "0.2.0-beta.2", build: 205, arch: "arm64", platform: "darwin" }), true);
    assert.equal(isNewerDesktopRelease(beta, { version: "0.1.2", build: 208, arch: "arm64", platform: "darwin" }), false);
    assert.equal(isNewerDesktopRelease({ ...beta, version: "0.2.0" }, { version: "0.2.0-beta.3", build: 209, arch: "arm64", platform: "darwin" }), false);

    assert.equal(
      releaseAssetUrl("https://releases.example.com/Gooko-darwin-arm64.zip", "0.1.0-3"),
      "https://releases.example.com/Gooko-darwin-arm64.zip?v=0.1.0-3",
    );
    // A path or a plain-http address is no download.
    assert.equal(releaseAssetUrl("/desktop/Gooko-darwin-arm64.zip", "0.1.0-3"), undefined);
    assert.equal(releaseAssetUrl("http://releases.example.com/Gooko-darwin-arm64.zip", "0.1.0-3"), undefined);
  });

  it("enforces Designated Requirement pinning and rejects unsafe zip archive entries", () => {
    const validDr = parseDesignatedRequirement(
      'Executable=/Applications/Gooko.app/Contents/MacOS/Gooko\ndesignated => identifier "com.example.gooko" and certificate leaf[subject.CN] = "Gooko Local Signing"\n',
    );
    assert.ok(validDr.includes("certificate leaf"));
    assert.throws(() => parseDesignatedRequirement('designated => cdhash H"0123456789abcdef0123456789abcdef01234567"\n'));
    assert.throws(() => parseDesignatedRequirement('designated => identifier "com.example.gooko"\n'));

    assert.doesNotThrow(() => validateZipEntries("Gooko.app/\nGooko.app/Contents/Info.plist\n__MACOSX/._Gooko.app\n"));
    assert.throws(() => validateZipEntries(""));
    assert.throws(() => validateZipEntries("/etc/passwd\n"));
    assert.throws(() => validateZipEntries("Gooko.app/../../evil\n"));
    assert.throws(() => validateZipEntries("Evil.app/Contents/MacOS/Evil\n"));

    assert.doesNotThrow(() => validateAaEntries("\nGooko.app\nGooko.app/Contents/Info.plist\n"));
    assert.throws(() => validateAaEntries(""));
    assert.throws(() => validateAaEntries("__MACOSX/._Gooko.app\n"));
    assert.throws(() => validateAaEntries("Gooko.app/../evil\n"));
  });

  it("reconstructs delta updates byte-for-byte over https Range requests, and downloads nothing over plain http", async () => {
    const deltaRoot = mkdtempSync(join(tmpdir(), "gooko-delta-e2e-"));
    try {
      const appV1 = join(deltaRoot, "v1", "Gooko.app");
      const appV2 = join(deltaRoot, "v2", "Gooko.app");
      const stagedV2 = join(deltaRoot, "staged", "Gooko.app");
      const feedDir = join(deltaRoot, "feed");
      mkdirSync(join(appV1, "Contents", "Frameworks"), { recursive: true });
      mkdirSync(join(appV1, "Contents", "Resources"), { recursive: true });
      mkdirSync(join(appV2, "Contents", "Frameworks"), { recursive: true });
      mkdirSync(join(appV2, "Contents", "Resources"), { recursive: true });
      mkdirSync(feedDir, { recursive: true });

      // Simulate a >256 KB binary whose prefix stays identical while only the trailing signature block changes.
      const sharedPrefix = Buffer.alloc(300_000, 0x41);
      const v1Binary = Buffer.concat([sharedPrefix, Buffer.from("sig-v1")]);
      const v2Binary = Buffer.concat([sharedPrefix, Buffer.from("sig-v2")]);
      writeFileSync(join(appV1, "Contents", "Frameworks", "CoreBin"), v1Binary);
      chmodSync(join(appV1, "Contents", "Frameworks", "CoreBin"), 0o755);
      writeFileSync(join(appV2, "Contents", "Frameworks", "CoreBin"), v2Binary);
      chmodSync(join(appV2, "Contents", "Frameworks", "CoreBin"), 0o755);
      writeFileSync(join(appV1, "Contents", "Resources", "app.asar"), "old-asar");
      writeFileSync(join(appV2, "Contents", "Resources", "app.asar"), "new-asar-payload");
      const { symlinkSync, readlinkSync } = await import("node:fs");
      symlinkSync("CoreBin", join(appV2, "Contents", "Frameworks", "CoreLink"));

      const packPath = join(feedDir, "Gooko-darwin-arm64.pack");
      const manifestPath = join(feedDir, "Gooko-darwin-arm64.delta.json");
      const meta = buildDeltaPack(appV2, packPath, manifestPath);

      const server = await serveFiles(feedDir);
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        const net = { fetch: (url: string, init?: RequestInit) => fetch(server.rewrite(url), init) };
        await assert.rejects(
          applyDeltaUpdate({
            manifest,
            currentAppDir: appV1,
            stagedAppDir: join(deltaRoot, "staged-http", "Gooko.app"),
            packUrl: `${server.base}/Gooko-darwin-arm64.pack`,
            signal: new AbortController().signal,
            net,
          }),
          /https/,
        );
        const res = await applyDeltaUpdate({
          manifest,
          currentAppDir: appV1,
          stagedAppDir: stagedV2,
          packUrl: `${RELEASE_HOST}/Gooko-darwin-arm64.pack`,
          signal: new AbortController().signal,
          net,
        });
        // First 256 KB block of CoreBin must be reused locally, leaving only the tail + new app.asar to download.
        assert.equal(res.missingBlocks, 2);
        assert.ok(res.missingDownloadBytes < meta.packSize);
        assert.deepEqual(readFileSync(join(stagedV2, "Contents", "Frameworks", "CoreBin")), v2Binary);
        assert.equal(readFileSync(join(stagedV2, "Contents", "Resources", "app.asar"), "utf8"), "new-asar-payload");
        assert.equal(readlinkSync(join(stagedV2, "Contents", "Frameworks", "CoreLink")), "CoreBin");
      } finally {
        await server.close();
      }
    } finally {
      rmSync(deltaRoot, { recursive: true, force: true });
    }
  });

  it("goes on answering the window while a delta update copies the installed app", async () => {
    const root = mkdtempSync(join(tmpdir(), "gooko-delta-loop-"));
    try {
      const app = join(root, "Gooko.app");
      mkdirSync(app);
      for (let i = 0; i < 40; i++) writeFileSync(join(app, `lib-${i}`), Buffer.alloc(1024 * 1024, i));
      const manifestPath = join(root, "Gooko.delta.json");
      buildDeltaPack(app, join(root, "Gooko.pack"), manifestPath);
      // An unchanged app downloads nothing, so nothing but the file work can let other events in.
      let turns = 0;
      let next: NodeJS.Immediate;
      const count = () => {
        turns += 1;
        next = setImmediate(count);
      };
      next = setImmediate(count);
      await applyDeltaUpdate({
        manifest: JSON.parse(readFileSync(manifestPath, "utf8")),
        currentAppDir: app,
        stagedAppDir: join(root, "staged", "Gooko.app"),
        packUrl: `${RELEASE_HOST}/Gooko.pack`,
        signal: new AbortController().signal,
        net: { fetch: () => assert.fail("an unchanged app downloads nothing") },
      }).finally(() => clearImmediate(next));
      assert.ok(turns >= 40, `the main process handled other events ${turns} times while 40 files were copied`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("packages only Gooko.app in LZMA .aar archives so validateAaEntries accepts them", { skip: process.platform !== "darwin" }, () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-aa-pack-"));
    try {
      const pkgDir = join(dir, "Gooko-darwin-arm64");
      const appDir = join(pkgDir, "Gooko.app");
      mkdirSync(join(appDir, "Contents"), { recursive: true });
      writeFileSync(join(appDir, "Contents", "Info.plist"), "<plist/>", "utf8");
      writeFileSync(join(pkgDir, "LICENSE"), "MIT", "utf8");
      writeFileSync(join(pkgDir, "LICENSES.chromium.html"), "<html></html>", "utf8");
      writeFileSync(join(pkgDir, "version"), "v0.0.0", "utf8");

      const goodAar = join(dir, "good.aar");
      execFileSync("/usr/bin/aa", ["archive", "-D", appDir, "-o", goodAar, "-a", "lzma"]);
      const goodList = execFileSync("/usr/bin/aa", ["list", "-i", goodAar], { encoding: "utf8" });
      assert.doesNotThrow(() => validateAaEntries(goodList));
      assert.equal(goodList.includes("LICENSE"), false);
      assert.equal(goodList.includes("LICENSES.chromium.html"), false);
      assert.equal(goodList.includes("version"), false);

      const extractDir = join(dir, "extract");
      mkdirSync(extractDir, { recursive: true });
      execFileSync("/usr/bin/aa", ["extract", "-i", goodAar, "-d", extractDir]);
      assert.equal(readFileSync(join(extractDir, "Gooko.app", "Contents", "Info.plist"), "utf8"), "<plist/>");

      const badAar = join(dir, "bad.aar");
      execFileSync("/usr/bin/aa", ["archive", "-d", pkgDir, "-o", badAar, "-a", "lzma"]);
      const badList = execFileSync("/usr/bin/aa", ["list", "-i", badAar], { encoding: "utf8" });
      assert.throws(() => validateAaEntries(badList));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const electronBin = join(process.cwd(), "apps", "desktop", "node_modules", ".bin", "electron");
  const execFileAsync = promisify(execFile);
  it("reconstructs app.asar byte-for-byte under real Electron main-process ASAR fs hooks", {
    skip: process.platform !== "darwin" || !existsSync(electronBin),
  }, async () => {
    const makeTestAsar = (payload: Buffer): Buffer => {
      const jsonBuf = Buffer.from(JSON.stringify({ files: { "data.bin": { size: payload.length, offset: "0" } } }), "utf8");
      const alignedLen = (jsonBuf.length + 3) & ~3;
      const header = Buffer.alloc(16 + alignedLen);
      header.writeUInt32LE(4, 0);
      header.writeUInt32LE(alignedLen + 8, 4);
      header.writeUInt32LE(alignedLen + 4, 8);
      header.writeUInt32LE(jsonBuf.length, 12);
      jsonBuf.copy(header, 16);
      return Buffer.concat([header, payload]);
    };

    const deltaRoot = mkdtempSync(join(tmpdir(), "gooko-electron-asar-"));
    try {
      const appV1 = join(deltaRoot, "v1", "Gooko.app");
      const appV2 = join(deltaRoot, "v2", "Gooko.app");
      const stagedV2 = join(deltaRoot, "staged", "Gooko.app");
      const feedDir = join(deltaRoot, "feed");
      mkdirSync(join(appV1, "Contents", "Resources"), { recursive: true });
      mkdirSync(join(appV2, "Contents", "Resources"), { recursive: true });
      mkdirSync(feedDir, { recursive: true });

      const sharedPrefix = Buffer.alloc(300_000, 0x42);
      const v1Asar = makeTestAsar(Buffer.concat([sharedPrefix, Buffer.from("v1")]));
      const v2Asar = makeTestAsar(Buffer.concat([sharedPrefix, Buffer.from("v2")]));
      const unchangedAsar = makeTestAsar(Buffer.from("same"));
      writeFileSync(join(appV1, "Contents", "Resources", "app.asar"), v1Asar);
      writeFileSync(join(appV2, "Contents", "Resources", "app.asar"), v2Asar);
      writeFileSync(join(appV1, "Contents", "Resources", "unchanged.asar"), unchangedAsar);
      writeFileSync(join(appV2, "Contents", "Resources", "unchanged.asar"), unchangedAsar);

      const packPath = join(feedDir, "Gooko-darwin-arm64.pack");
      const manifestPath = join(feedDir, "Gooko-darwin-arm64.delta.json");
      buildDeltaPack(appV2, packPath, manifestPath);

      const server = await serveFiles(feedDir);
      try {
        const driverPath = join(deltaRoot, "electron-delta-driver.cjs");
        // Electron loads CommonJS: the module is bundled the way the app's main process is (scripts/build-electron.mjs),
        // with rolldown from the desktop app's own dependencies.
        const deltaModulePath = join(deltaRoot, "delta-update.cjs");
        const desktopRoot = join(process.cwd(), "apps", "desktop");
        const { build } = createRequire(join(desktopRoot, "package.json"))("rolldown");
        await build({
          input: join(desktopRoot, "electron", "delta-update.ts"),
          platform: "node",
          logLevel: "warn",
          external: ["original-fs", /^node:/],
          output: { file: deltaModulePath, format: "cjs" },
        });
        writeFileSync(
          driverPath,
          `const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const patchedFs = require("node:fs");
const { join } = require("node:path");
const { app, net } = require("electron");
const { applyDeltaUpdate } = require(${JSON.stringify(deltaModulePath)});

app.dock?.hide?.();
app.whenReady().then(async () => {
  try {
    const v1AsarPath = join(${JSON.stringify(appV1)}, "Contents", "Resources", "app.asar");
    assert.equal(patchedFs.lstatSync(v1AsarPath).isDirectory(), true);
    const manifest = JSON.parse(readFileSync(${JSON.stringify(manifestPath)}, "utf8"));
    const res = await applyDeltaUpdate({
      manifest,
      currentAppDir: ${JSON.stringify(appV1)},
      stagedAppDir: ${JSON.stringify(stagedV2)},
      packUrl: ${JSON.stringify(`${RELEASE_HOST}/Gooko-darwin-arm64.pack`)},
      signal: new AbortController().signal,
      net: { fetch: (url, init) => net.fetch(url.replace(${JSON.stringify(RELEASE_HOST)}, ${JSON.stringify(server.base)}), init) },
    });
    console.log(JSON.stringify(res));
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    app.quit();
  }
});
`,
          "utf8",
        );
        const childEnv = { ...process.env };
        delete childEnv.ELECTRON_RUN_AS_NODE;
        const { stdout } = await execFileAsync(electronBin, [driverPath], { env: childEnv, encoding: "utf8", timeout: 30_000 });
        const jsonLine = stdout
          .trim()
          .split(/\r?\n/)
          .findLast((line) => line.startsWith("{"));
        assert.ok(jsonLine, `expected JSON output from Electron driver; got: ${stdout}`);
        const res = JSON.parse(jsonLine) as { missingBlocks: number; missingDownloadBytes: number; spanCount: number };
        assert.equal(res.missingBlocks, 1);
        assert.deepEqual(readFileSync(join(stagedV2, "Contents", "Resources", "app.asar")), v2Asar);
        assert.deepEqual(readFileSync(join(stagedV2, "Contents", "Resources", "unchanged.asar")), unchangedAsar);
      } finally {
        await server.close();
      }
    } finally {
      rmSync(deltaRoot, { recursive: true, force: true });
    }
  });

  it("inspectInstallTarget blocks dev mode, App Translocation, mounted DMG volumes, and read-only paths", () => {
    assert.deepEqual(inspectInstallTarget({ isPackaged: false, platform: "darwin", execPath: "/Applications/Gooko.app/Contents/MacOS/Gooko" }), {
      canInstallInPlace: false,
      reason: "not_packaged",
    });
    assert.equal(
      inspectInstallTarget({
        isPackaged: true,
        platform: "darwin",
        execPath: "/private/var/folders/xx/AppTranslocation/ABC/d/Gooko.app/Contents/MacOS/Gooko",
      }).reason,
      "translocated",
    );
    assert.equal(
      inspectInstallTarget({
        isPackaged: true,
        platform: "darwin",
        execPath: "/Volumes/Gooko/Gooko.app/Contents/MacOS/Gooko",
      }).reason,
      "mounted_volume",
    );
    assert.equal(
      inspectInstallTarget({
        isPackaged: true,
        platform: "darwin",
        execPath: "/Applications/Gooko.app/Contents/MacOS/Gooko",
        checkWritable: () => false,
      }).reason,
      "not_writable",
    );
    assert.deepEqual(
      inspectInstallTarget({
        isPackaged: true,
        platform: "darwin",
        execPath: "/Applications/Gooko.app/Contents/MacOS/Gooko",
        checkWritable: () => true,
      }),
      { canInstallInPlace: true, appBundlePath: "/Applications/Gooko.app" },
    );
  });

  it("atomic swap script swaps the bundle, refreshes LaunchServices, then relaunches (app names with spaces and brackets too)", {
    skip: process.platform !== "darwin",
  }, () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-swap-test-"));
    try {
      const appName = "Gooko [1].app";
      const targetApp = join(dir, appName);
      const stageRoot = join(dir, "stage");
      const stagedApp = join(stageRoot, appName);
      const mockOpen = join(dir, "mock-open");
      const mockLsregister = join(dir, "mock-lsregister");
      const callsLog = join(dir, "calls.log");
      const scriptPath = join(dir, "swap.sh");
      const deadPid = 999999; // Deterministically above macOS PID_MAX (99999).
      const backupApp = `${targetApp}.prev.${deadPid}`;

      mkdirSync(targetApp, { recursive: true });
      writeFileSync(join(targetApp, "marker.txt"), "old\n");
      mkdirSync(stagedApp, { recursive: true });
      writeFileSync(join(stagedApp, "marker.txt"), "new\n");
      writeFileSync(mockOpen, `#!/bin/sh\nprintf 'open %s\\n' "$*" >> "${callsLog}"\n`);
      chmodSync(mockOpen, 0o755);
      writeFileSync(mockLsregister, `#!/bin/sh\nprintf 'lsregister %s\\n' "$*" >> "${callsLog}"\n`);
      chmodSync(mockLsregister, 0o755);

      writeFileSync(scriptPath, buildAtomicSwapScript({ openPath: mockOpen, lsregisterPath: mockLsregister }), { mode: 0o700 });
      execFileSync("/bin/sh", [scriptPath, String(deadPid), stagedApp, targetApp, stageRoot, scriptPath]);

      assert.equal(readFileSync(join(targetApp, "marker.txt"), "utf8").trim(), "new");
      assert.equal(existsSync(backupApp), false, "backup app must be deleted after the swap");
      assert.equal(existsSync(stageRoot), false);
      assert.equal(existsSync(scriptPath), false);
      const calls = readFileSync(callsLog, "utf8").trim().split("\n");
      assert.deepEqual(calls, [`lsregister -f ${targetApp}`, `open ${targetApp}`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
