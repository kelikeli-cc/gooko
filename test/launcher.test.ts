// Verifies the embedded macOS C supervisor (gooko-server-launcher.c): spawns node as a child (preserving parent
// .app TCC attribution), loads gooko.env, checks GOOKO_REQUIRE_MOUNT, and forwards SIGTERM cleanly.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { tmpRoot } from "./helpers.ts";

const isMac = process.platform === "darwin";

test("gooko-server-launcher loads env, stays parent of node, checks mount, and forwards SIGTERM", { skip: !isMac }, async () => {
  const dir = mkdtempSync(join(tmpRoot(), "gooko-launcher-"));
  const repoDir = join(dir, "repo");
  const envFile = join(dir, "gooko.env");
  const binPath = join(dir, "gooko-server");
  const srcPath = resolve("apps/desktop/scripts/gooko-server-launcher.c");

  try {
    execFileSync("mkdir", ["-p", repoDir]);
    execFileSync("xcrun", ["clang", "-O2", "-Wall", "-Wextra", "-Werror", "-o", binPath, srcPath]);

    // 1. Loads env file, chdirs to repo, keeps launcher alive as parent PID (does NOT exec over itself).
    writeFileSync(
      envFile,
      [
        "# comment line",
        "PLAIN_VAR=hello # a comment",
        'QUOTED_VAR="with spaces" # a comment',
        "export EXPORTED_VAR='single-quoted'",
        'UNCLOSED_VAR="no end',
        "GOOKO_REQUIRE_MOUNT=/",
        "",
      ].join("\n"),
    );

    const out = execFileSync(
      binPath,
      [
        repoDir,
        envFile,
        process.execPath,
        "-e",
        "console.log(JSON.stringify({ cwd: process.cwd(), ppid: process.ppid, plain: process.env.PLAIN_VAR, quoted: process.env.QUOTED_VAR, exported: process.env.EXPORTED_VAR, unclosed: process.env.UNCLOSED_VAR ?? null }))",
      ],
      { encoding: "utf8" },
    );
    const parsed = JSON.parse(out.trim()) as { cwd: string; ppid: number; plain: string; quoted: string; exported: string; unclosed: string | null };
    assert.equal(realpathSync(parsed.cwd), realpathSync(repoDir));
    assert.equal(parsed.plain, "hello");
    assert.equal(parsed.quoted, "with spaces");
    assert.equal(parsed.exported, "single-quoted");
    assert.equal(parsed.unclosed, null);
    assert.notEqual(parsed.ppid, process.pid, "node must run as a child of gooko-server, not exec-replaced directly under test process");

    // 2. Reports waiting for missing mount with exit code 1 (matches electron/local.ts parser).
    writeFileSync(envFile, "GOOKO_REQUIRE_MOUNT=/Volumes/__gooko_definitely_not_mounted__\n");
    let failed: { status?: number; stderr?: string } | undefined;
    try {
      execFileSync(binPath, [repoDir, envFile, process.execPath, "-e", "process.exit(0)"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      failed = err as { status?: number; stderr?: string };
    }
    assert.equal(failed?.status, 1);
    assert.match(failed?.stderr ?? "", /^waiting for \/Volumes\/__gooko_definitely_not_mounted__\n$/);

    // 3. Forwards SIGTERM to child and returns child's graceful exit code.
    writeFileSync(envFile, "");
    const child = spawn(
      binPath,
      [
        repoDir,
        envFile,
        process.execPath,
        "-e",
        "process.on('SIGTERM', () => { console.log('GOT_SIGTERM'); process.exit(42); }); console.log('READY'); setInterval(() => {}, 1000);",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    const code = await new Promise<number | null>((resolveExit, reject) => {
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
        if (stdout.includes("READY")) child.kill("SIGTERM");
      });
      child.on("error", reject);
      child.on("exit", (c) => resolveExit(c));
    });
    assert.match(stdout, /GOT_SIGTERM/);
    assert.equal(code, 42);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scripts/launchd.sh install copies Gooko Server.app into GOOKO_HOME/server after bootout", { skip: !isMac }, () => {
  const dir = mkdtempSync(join(tmpRoot(), "gooko-launchd-test-"));
  const fakeHome = join(dir, "home");
  const gookoHome = join(fakeHome, ".gooko");
  const sourceHelper = join(dir, "Gooko.app", "Contents", "Helpers", "Gooko Server.app");
  const installedHelper = join(gookoHome, "server", "Gooko Server.app");
  const fakeBin = join(dir, "bin");
  const launchctlLog = join(dir, "launchctl.log");
  const targetsLog = join(dir, "launchctl-targets.log");
  const heldLog = join(dir, "lock-held.log");
  const updateLock = join(gookoHome, "server", "update", "update.lock");
  const identity = JSON.parse(readFileSync(resolve("apps/desktop/electron/identity.json"), "utf8"));
  const agents = join(fakeHome, "Library", "LaunchAgents");

  try {
    // Seed a source helper bundle (v2) and a pre-existing installed helper bundle (v1).
    mkdirSync(join(sourceHelper, "Contents", "MacOS"), { recursive: true });
    writeFileSync(join(sourceHelper, "Contents", "MacOS", "gooko-server"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(sourceHelper, "Contents", "MacOS", "gooko-server"), 0o755);
    writeFileSync(join(sourceHelper, "Contents", "version.txt"), "v2\n");

    mkdirSync(join(installedHelper, "Contents", "MacOS"), { recursive: true });
    writeFileSync(join(installedHelper, "Contents", "MacOS", "gooko-server"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(installedHelper, "Contents", "MacOS", "gooko-server"), 0o755);
    writeFileSync(join(installedHelper, "Contents", "version.txt"), "v1\n");

    // Stub launchctl records calls and asserts helper version at bootout (still v1) vs bootstrap (now v2).
    mkdirSync(fakeBin, { recursive: true });
    const stubLaunchctl = join(fakeBin, "launchctl");
    writeFileSync(
      stubLaunchctl,
      `#!/bin/sh
set -eu
cmd="$1"
ver="missing"
if [ -f "${installedHelper}/Contents/version.txt" ]; then
  ver="$(cat "${installedHelper}/Contents/version.txt")"
fi
printf '%s %s\\n' "$cmd" "$ver" >> "${launchctlLog}"
printf '%s %s\\n' "$cmd" "\${2:-}" >> "${targetsLog}"
# Whether the update lock is held while the service is swapped.
if [ "$cmd" = "bootstrap" ] && ! /usr/bin/lockf -k -s -t 0 "${updateLock}" true; then
  echo "bootstrap" >> "${heldLog}"
fi
if [ "$cmd" = "print" ]; then
  exit 1
fi
exit 0
`,
    );
    chmodSync(stubLaunchctl, 0o755);

    const runInstall = (envOverrides: Record<string, string>) =>
      execFileSync("/bin/bash", [resolve("scripts/launchd.sh"), "install"], {
        env: {
          ...process.env,
          HOME: fakeHome,
          GOOKO_HOME: gookoHome,
          GOOKO_SERVER_HELPER_APP: sourceHelper,
          GOOKO_SERVER_LAUNCHER: "",
          PATH: `${fakeBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
          ...envOverrides,
        },
        encoding: "utf8",
      });

    // The stand-in must be the launchctl the script finds: otherwise it would change this Mac's own service.
    const found = execFileSync("/bin/bash", ["-c", "command -v launchctl"], {
      env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? "/usr/bin:/bin"}` },
      encoding: "utf8",
    }).trim();
    assert.equal(found, stubLaunchctl);

    // 1. Copies Gooko Server.app into GOOKO_HOME/server after bootout completes, leaving no staging/backup debris.
    runInstall({});

    const plistPath = join(agents, `${identity.launchdLabel}.plist`);
    const plist = readFileSync(plistPath, "utf8");
    const expectedLauncher = join(installedHelper, "Contents", "MacOS", "gooko-server");
    assert.ok(plist.includes(`<string>${expectedLauncher}</string>`), "plist must launch the decoupled helper inside GOOKO_HOME/server");
    assert.ok(!plist.includes(sourceHelper), "plist must not point inside /Applications/Gooko.app");
    assert.equal(readFileSync(join(installedHelper, "Contents", "version.txt"), "utf8").trim(), "v2");

    const logLines = readFileSync(launchctlLog, "utf8").trim().split("\n");
    const bootoutIdx = logLines.indexOf("bootout v1");
    const printIdx = logLines.indexOf("print v1");
    const bootstrapIdx = logLines.indexOf("bootstrap v2");
    assert.ok(
      bootoutIdx >= 0 && printIdx > bootoutIdx && bootstrapIdx > printIdx,
      `expected bootout v1 -> print v1 -> bootstrap v2; got: ${logLines.join(", ")}`,
    );
    // It held the update lock meanwhile (no update starts, and the app does not load the old one back mid-swap), and gave it back.
    assert.equal(readFileSync(heldLog, "utf8"), "bootstrap\n");
    execFileSync("/usr/bin/lockf", ["-k", "-s", "-t", "0", updateLock, "true"]);
    assert.deepEqual(readdirSync(agents), [`${identity.launchdLabel}.plist`]);
    const serverEntries = readdirSync(join(gookoHome, "server"));
    assert.equal(
      serverEntries.some((name) => name.includes(".staging.") || name.includes(".prev.")),
      false,
      `no staging or backup helper debris should remain; got: ${serverEntries.join(", ")}`,
    );

    // 2. Deleting the source Gooko.app leaves the decoupled helper intact; re-running install keeps it.
    rmSync(join(dir, "Gooko.app"), { recursive: true, force: true });
    assert.equal(existsSync(expectedLauncher), true);
    runInstall({});
    assert.ok(readFileSync(plistPath, "utf8").includes(`<string>${expectedLauncher}</string>`));

    // 3. Explicit GOOKO_SERVER_LAUNCHER override is respected without copying; missing override falls back to bash+node.
    const customBin = join(dir, "custom-launcher");
    writeFileSync(customBin, "#!/bin/sh\nexit 0\n");
    chmodSync(customBin, 0o755);
    runInstall({ GOOKO_SERVER_LAUNCHER: customBin });
    assert.ok(readFileSync(plistPath, "utf8").includes(`<string>${customBin}</string>`));

    runInstall({ GOOKO_SERVER_LAUNCHER: join(dir, "does-not-exist") });
    assert.ok(readFileSync(plistPath, "utf8").includes("<string>/bin/bash</string>"));

    // 4. When both source and installed helpers are absent, falls back cleanly to /bin/bash + node.
    rmSync(installedHelper, { recursive: true, force: true });
    runInstall({});
    assert.ok(readFileSync(plistPath, "utf8").includes("<string>/bin/bash</string>"));

    // 5. While an update holds the lock, it changes nothing.
    const calls = readFileSync(launchctlLog, "utf8");
    const holder = spawn("/usr/bin/lockf", ["-k", updateLock, "sleep", "30"], { stdio: "ignore" });
    try {
      for (let i = 0; i < 100; i += 1) {
        try {
          execFileSync("/usr/bin/lockf", ["-k", "-s", "-t", "0", updateLock, "true"]);
          execFileSync("/bin/sleep", ["0.05"]);
        } catch {
          break;
        }
      }
      assert.throws(
        () => runInstall({}),
        (error: { stderr?: string }) => /an update or another install is running/.test(String(error.stderr)),
      );
      assert.equal(readFileSync(launchctlLog, "utf8"), calls);
    } finally {
      holder.kill("SIGKILL");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
