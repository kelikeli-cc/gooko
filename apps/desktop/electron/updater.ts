// macOS self-updater for packaged Electron builds (works with persistent self-signed "Gooko Local Signing"
// as well as future Apple Developer ID certificates, without Squirrel.Mac's Developer-ID-only lock-in).
//
// Security & reliability invariants:
// 1. Release metadata + SHA-256 come from the public release feed over https (public-release.ts).
// 2. Downloads stream over https:// (GitHub Releases, a CDN), verified against exact byte size and SHA-256 before
//    extraction.
// 3. Extraction uses Apple `ditto -x -k`, validates CFBundleIdentifier + `codesign --verify --deep --strict`,
//    strips quarantine only after verification passes, and swaps the .app bundle atomically with rollback.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { App, Shell } from "electron";
import { compareReleases } from "../../../src/shared/version.ts";
import type { DesktopInstallBlockReason, DesktopReleaseInfo, DesktopUpdateChannel, DesktopUpdatePhase, DesktopUpdateState } from "../src/clientTypes.ts";
import type { UpdateNet } from "./http-download.ts";
import { openDownload } from "./http-download.ts";
import identity from "./identity.json" with { type: "json" };
import type { IpcRegistrar, Trusted } from "./ipc-main.ts";
import { handleIpc } from "./ipc-main.ts";
import { say } from "./main-text.ts";
import { betaFeedUrl, fetchPublicRelease, releaseFeedUrl } from "./public-release.ts";
import type { DownloadWithSha256, FullArchiveAttempt } from "./updater-stage.ts";
import { stageUpdateBundle, validateAaEntries, validateZipEntries } from "./updater-stage.ts";

export { validateAaEntries, validateZipEntries };

const execFileAsync = promisify(execFile);
const BUNDLE_ID = identity.appId;
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const LSREGISTER_PATH = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

/**
 * Returns true when `latest` is strictly newer than `current` (`compareReleases`: the version by SemVer precedence,
 * prereleases included, then the build) and matches macOS + CPU architecture.
 */
export function isNewerDesktopRelease(
  current: { version: string; build: number; arch: string; platform?: string },
  latest: { version?: string; build?: number; arch?: string; platform?: string } | null | undefined,
): boolean {
  if (!latest || typeof latest !== "object") return false;
  if (latest.platform && latest.platform !== (current.platform ?? "darwin")) return false;
  if (latest.arch && latest.arch !== current.arch) return false;
  const order = compareReleases({ version: latest.version ?? "", build: latest.build ?? 0 }, current);
  return order !== undefined && order > 0;
}

/**
 * Extracts and validates the Designated Requirement from `codesign -d -r-` output.
 * Refuses ad-hoc signatures (`cdhash` or missing certificate/anchor trust).
 */
export function parseDesignatedRequirement(output: string): string {
  const match = /designated\s*=>\s*(.+)/.exec(String(output ?? ""));
  const dr = match?.[1]?.trim();
  if (!dr || /\bcdhash\b/i.test(dr) || (!/\bcertificate\s+leaf\b/i.test(dr) && !/\banchor\s+apple\s+generic\b/i.test(dr))) {
    throw new Error(say("adHocSigned"));
  }
  return dr;
}

/** A release file's https:// address with the release as its cache-busting `v`; undefined for anything else. */
export function releaseAssetUrl(assetPath: string | undefined, cacheBust?: string | undefined): string | undefined {
  if (typeof assetPath !== "string" || !assetPath.trim()) return undefined;
  const trimmed = assetPath.trim();
  if (!/^https:\/\//i.test(trimmed)) return undefined;
  try {
    const u = new URL(trimmed);
    if (cacheBust) u.searchParams.set("v", cacheBust);
    return u.toString();
  } catch {
    return undefined;
  }
}

/**
 * Inspects whether the currently running `.app` bundle can be replaced in place safely.
 */
export function inspectInstallTarget({
  isPackaged,
  platform,
  execPath,
  checkWritable,
}: {
  isPackaged: boolean;
  platform: string;
  execPath: string;
  checkWritable?: (dir: string) => boolean;
}): { canInstallInPlace: boolean; appBundlePath?: string; reason?: DesktopInstallBlockReason } {
  if (platform !== "darwin") return { canInstallInPlace: false, reason: "unsupported_platform" };
  if (!isPackaged) return { canInstallInPlace: false, reason: "not_packaged" };
  const match = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath || "");
  const appBundlePath = match?.[1];
  if (!appBundlePath) return { canInstallInPlace: false, reason: "not_writable" };
  if (appBundlePath.includes("/AppTranslocation/")) {
    return { canInstallInPlace: false, appBundlePath, reason: "translocated" };
  }
  if (appBundlePath.startsWith("/Volumes/")) {
    return { canInstallInPlace: false, appBundlePath, reason: "mounted_volume" };
  }
  const parentDir = path.dirname(appBundlePath);
  const writable = checkWritable
    ? checkWritable(parentDir)
    : (() => {
        try {
          fs.accessSync(parentDir, fs.constants.W_OK);
          fs.accessSync(appBundlePath, fs.constants.W_OK);
          return true;
        } catch {
          return false;
        }
      })();
  if (!writable) return { canInstallInPlace: false, appBundlePath, reason: "not_writable" };
  return { canInstallInPlace: true, appBundlePath };
}

/** Reads packaged desktop version & build metadata from the app's own package.json. */
function readCurrentDesktopInfo(appPath: string): DesktopUpdateState["current"] {
  let version = "0.0.0";
  let build = 1;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(appPath, "package.json"), "utf8"));
    if (typeof pkg.version === "string" && pkg.version.trim()) version = pkg.version.trim();
    if (Number.isInteger(pkg.gookoBuild) && pkg.gookoBuild >= 1) build = pkg.gookoBuild;
  } catch {}
  return { version, build, arch: process.arch === "x64" ? "x64" : "arm64", platform: process.platform };
}

/** Streams a download to `destPath` (http-download.ts), computing SHA-256 on the fly and reporting byte progress. */
const downloadWithSha256: DownloadWithSha256 = async ({ url, destPath, expectedSize, signal, net, onProgress }) => {
  if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0 || expectedSize > MAX_DOWNLOAD_BYTES) {
    throw new Error(say("badSize"));
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const { length, chunks } = await openDownload({
    url,
    net,
    signal,
    status: 200,
    statusError: (status) => new Error(say("downloadFailed", status)),
  });
  const total = length || expectedSize;
  const hash = createHash("sha256");
  let bytes = 0;
  let lastEmit = 0;
  // `pipeline` keeps the file's errors, backpressure and teardown (a partial file is closed, not left open).
  await pipeline(
    chunks,
    async function* (source: AsyncIterable<Buffer>) {
      for await (const chunk of source) {
        bytes += chunk.length;
        if (bytes > expectedSize) throw new Error(say("tooLarge"));
        hash.update(chunk);
        const now = Date.now();
        if (now - lastEmit >= 120) {
          lastEmit = now;
          onProgress(bytes, total);
        }
        yield chunk;
      }
    },
    fs.createWriteStream(destPath),
  );
  onProgress(bytes, total);
  return { bytes, sha256: hash.digest("hex") };
};

/**
 * Builds the detached POSIX helper script that waits for `pid` to exit, atomically swaps the app bundle
 * with automatic rollback on failure, refreshes LaunchServices, relaunches Gooko and cleans itself up. Runtime target paths are passed via positional arguments ($1..$5); `opts` only overrides
 * system tool binaries in tests.
 */
export function buildAtomicSwapScript(opts: { openPath?: string; lsregisterPath?: string } = {}): string {
  const openPath = opts.openPath || "/usr/bin/open";
  const lsregisterPath = opts.lsregisterPath || LSREGISTER_PATH;
  return `#!/bin/sh
set -eu
OLD_PID="$1"
STAGED_APP="$2"
TARGET_APP="$3"
STAGE_ROOT="$4"
SELF_SCRIPT="$5"
BACKUP_APP="\${TARGET_APP}.prev.\${OLD_PID}"

cleanup() {
  rm -f "$SELF_SCRIPT" 2>/dev/null || true
}
trap cleanup EXIT

i=0
while kill -0 "$OLD_PID" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -ge 100 ]; then
    rm -rf "$STAGE_ROOT" 2>/dev/null || true
    exit 1
  fi
  sleep 0.2
done

rm -rf "$BACKUP_APP" 2>/dev/null || true
if ! mv "$TARGET_APP" "$BACKUP_APP" 2>/dev/null; then
  rm -rf "$STAGE_ROOT" 2>/dev/null || true
  "${openPath}" "$TARGET_APP" 2>/dev/null || true
  exit 1
fi
if ! mv "$STAGED_APP" "$TARGET_APP" 2>/dev/null; then
  if ! /usr/bin/ditto "$STAGED_APP" "$TARGET_APP" 2>/dev/null; then
    rm -rf "$TARGET_APP" 2>/dev/null || true
    mv "$BACKUP_APP" "$TARGET_APP" 2>/dev/null || true
    "${openPath}" "$TARGET_APP" 2>/dev/null || true
    exit 1
  fi
fi

rm -rf "$STAGE_ROOT" 2>/dev/null || true
if [ -x "${lsregisterPath}" ]; then
  "${lsregisterPath}" -f "$TARGET_APP" >/dev/null 2>&1 || true
fi
OPEN_RC=0
"${openPath}" "$TARGET_APP" || OPEN_RC=$?
rm -rf "$BACKUP_APP" 2>/dev/null || true
exit "$OPEN_RC"
`;
}

/** Spawns the detached atomic swap helper script and unrefs it so the Electron process can quit immediately. */
function spawnAtomicSwapHelper({ pid, stagedApp, targetApp, stageRoot }: { pid: number; stagedApp: string; targetApp: string; stageRoot: string }): void {
  const scriptPath = path.join(os.tmpdir(), `gooko-update-${pid}-${Date.now().toString(36)}.sh`);
  const script = buildAtomicSwapScript();
  fs.writeFileSync(scriptPath, script, { mode: 0o700 });
  const child = spawn("/bin/sh", [scriptPath, String(pid), stagedApp, targetApp, stageRoot, scriptPath], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
}

/** How often the public feed is read while the app runs (and once shortly after it starts). */
const PUBLIC_CHECK_MS = 6 * 60 * 60 * 1000;
const FIRST_PUBLIC_CHECK_MS = 30_000;

export interface DesktopUpdaterDeps {
  app: Pick<App, "getAppPath" | "getPath" | "isPackaged" | "quit">;
  ipcMain: Pick<IpcRegistrar, "handle">;
  /** Fetches https:// (the public manifest and downloads), through the proxy the main process gives it. */
  net: UpdateNet;
  shell: Pick<Shell, "openExternal">;
  trusted: Trusted;
  /**
   * Asks the connected host which proxy update traffic takes (`update_proxy`, http-download.ts) and puts it in place;
   * rejects when there is no host to ask.
   */
  refreshProxy: () => Promise<void>;
  onStateChange: (state: DesktopUpdateState) => void;
  /** The release ("version-build") the person chose to skip, as kept across restarts (window-state.json). */
  dismissedRelease?: () => string | undefined;
  /** Keeps a skipped release for the next start: it stays skipped until a newer one is published. */
  rememberDismissedRelease?: (key: string) => void;
  /** The channel chosen, as kept across restarts (window-state.json); undefined: Stable. */
  channel?: () => DesktopUpdateChannel | undefined;
  rememberChannel?: (channel: DesktopUpdateChannel) => void;
}

/** Creates the Electron main-process desktop updater controller and registers its IPC handlers. */
export function createDesktopUpdater(deps: DesktopUpdaterDeps) {
  const current = readCurrentDesktopInfo(deps.app.getAppPath());
  const installTarget = inspectInstallTarget({
    isPackaged: deps.app.isPackaged,
    platform: process.platform,
    execPath: process.execPath,
  });

  // The public feed's release, when it is a build for this Mac.
  let latestRelease: DesktopReleaseInfo | undefined;
  const feedUrl = releaseFeedUrl(deps.app.getAppPath());
  // The Beta channel reads the rolling `beta` release beside it too, and offers whichever is newer.
  const betaUrl = betaFeedUrl(feedUrl);
  // The channel chosen here, else the one kept (read when asked: window-state.json is loaded once the app is ready,
  // after this updater is made).
  let chosenChannel: DesktopUpdateChannel | undefined;
  const channel = (): DesktopUpdateChannel => (betaUrl && (chosenChannel ?? deps.channel?.()) === "beta" ? "beta" : "stable");
  // The channel changed while a check was reading the old one's feeds: check again once it ends.
  let checkAgain = false;
  // Each read of the public feed takes a number; only the latest one started changes `latestRelease`.
  let publicReads = 0;
  let phase: DesktopUpdatePhase = "idle";
  let downloadedBytes = 0;
  let totalBytes = 0;
  let errorMessage: string | undefined;
  let dismissedKey: string | undefined;
  let activeAbort: AbortController | undefined;
  let lastCheckedAt: number | undefined;

  const releaseKey = (rel: DesktopReleaseInfo | undefined): string | undefined => (rel ? `${rel.version}-${rel.build}` : undefined);

  const getState = (): DesktopUpdateState => {
    const available = isNewerDesktopRelease(current, latestRelease);
    const key = releaseKey(latestRelease);
    const effectivePhase: DesktopUpdatePhase = phase === "idle" && available ? "available" : phase === "available" && !available ? "idle" : phase;
    return {
      phase: effectivePhase,
      channel: channel(),
      betaOffered: Boolean(betaUrl),
      current,
      release: latestRelease,
      available,
      dismissed: Boolean(available && key && (dismissedKey ?? deps.dismissedRelease?.()) === key),
      downloadedBytes,
      totalBytes,
      canInstallInPlace: installTarget.canInstallInPlace,
      ...(installTarget.reason ? { installBlockReason: installTarget.reason } : {}),
      ...(errorMessage ? { error: errorMessage } : {}),
      ...(lastCheckedAt ? { lastCheckedAt } : {}),
    };
  };

  const emit = () => deps.onStateChange(getState());

  // Only a build for this Mac is offered.
  const fits = (release: DesktopReleaseInfo | undefined): DesktopReleaseInfo | undefined =>
    release && release.platform === current.platform && release.arch === current.arch ? release : undefined;

  const checkForUpdate = async (): Promise<DesktopUpdateState> => {
    if (phase === "checking" || phase === "downloading" || phase === "verifying" || phase === "extracting" || phase === "installing") {
      return getState();
    }
    phase = "checking";
    errorMessage = undefined;
    emit();
    try {
      // The host first: on the host Mac its answer says which proxy the feed's requests take. Without a host, the
      // system's.
      await deps.refreshProxy().catch(() => undefined);
      let feed = await readPublicFeed();
      // The channel changed meanwhile: what was read is the old one's, so the new one's feeds are read before any
      // answer is shown.
      while (checkAgain) {
        checkAgain = false;
        feed = await readPublicFeed();
      }
      lastCheckedAt = Date.now();
      // A feed that could not be read is said; no feed set up is not.
      if (!feed.ok && feed.error) throw new Error(say("feedUnreachable"));
      phase = isNewerDesktopRelease(current, latestRelease) ? "available" : "idle";
      emit();
      return getState();
    } catch (error) {
      phase = "error";
      errorMessage = error instanceof Error ? error.message : String(error);
      emit();
      return getState();
    }
  };

  /**
   * Reads the public feed into `latestRelease` (none published, or not a build for this Mac: undefined). `ok: false`
   * without an error: no feed is set up.
   */
  const readPublicFeed = async (): Promise<{ ok: boolean; error?: unknown }> => {
    if (!feedUrl) return { ok: false };
    const read = ++publicReads;
    const urls = channel() === "beta" && betaUrl ? [feedUrl, betaUrl] : [feedUrl];
    const reads = await Promise.allSettled(urls.map((url) => fetchPublicRelease({ url, fetch: (u, init) => deps.net.fetch(u, init) })));
    const failed = reads.filter((result) => result.status === "rejected");
    for (const result of failed) console.warn("public release feed:", result.reason instanceof Error ? result.reason.message : result.reason);
    let newest: DesktopReleaseInfo | undefined;
    for (const result of reads) {
      const release = result.status === "fulfilled" ? fits(result.value) : undefined;
      if (release && (!newest || (compareReleases(release, newest) ?? 0) > 0)) newest = release;
    }
    // A read the channel's change left behind: its answer is not this channel's.
    if (read !== publicReads) return { ok: true };
    // A feed failed and the others offer nothing newer: said, not "up to date", and what an earlier check found stays.
    // On the Beta channel a newer release from one is enough (a `beta` release not published yet answers 404, which
    // is no release, not a failure).
    if (failed.length && !isNewerDesktopRelease(current, newest)) return { ok: false, error: failed[0]?.reason };
    latestRelease = newest;
    return { ok: true };
  };

  /**
   * Stable or Beta, kept for the next start, then the feed read again (when nothing is being installed). Leaving Beta
   * goes back to nothing: a beta that runs stays until Stable has a newer release.
   */
  const setChannel = async (next: DesktopUpdateChannel): Promise<DesktopUpdateState> => {
    if (next === channel() || (next === "beta" && !betaUrl)) return getState();
    // Not while an update downloads or installs: it is the old channel's, and goes on.
    if (phase !== "checking" && !settled()) return getState();
    chosenChannel = next;
    deps.rememberChannel?.(next);
    // What the old channel offered is not this one's; a read of its feeds still under way is not taken either.
    latestRelease = undefined;
    publicReads += 1;
    if (phase === "checking") {
      checkAgain = true;
      emit();
      return getState();
    }
    return checkForUpdate();
  };

  const settled = (): boolean => phase === "idle" || phase === "available" || phase === "error";

  /**
   * The periodic check, never an error on screen. The host is asked first: on the host Mac its answer says which proxy
   * the feed's requests take.
   */
  const refreshPublic = async (): Promise<void> => {
    if (!settled()) return;
    await deps.refreshProxy().catch(() => undefined);
    if (!settled() || !(await readPublicFeed()).ok || !settled()) return;
    lastCheckedAt = Date.now();
    if (phase !== "error") phase = isNewerDesktopRelease(current, latestRelease) ? "available" : "idle";
    emit();
  };
  if (feedUrl && deps.app.isPackaged) {
    setTimeout(() => {
      void refreshPublic();
      setInterval(() => void refreshPublic(), PUBLIC_CHECK_MS).unref();
    }, FIRST_PUBLIC_CHECK_MS).unref();
  }

  const openDmgDownload = async (): Promise<boolean> => {
    const url = releaseAssetUrl(latestRelease?.dmgPath, releaseKey(latestRelease));
    if (!url) return false;
    await deps.shell.openExternal(url);
    return true;
  };

  const cancelUpdate = (): DesktopUpdateState => {
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = undefined;
    }
    if (phase === "downloading" || phase === "verifying" || phase === "extracting") {
      downloadedBytes = 0;
      totalBytes = 0;
      errorMessage = undefined;
      phase = isNewerDesktopRelease(current, latestRelease) ? "available" : "idle";
      emit();
    }
    return getState();
  };

  const installUpdate = async (): Promise<DesktopUpdateState> => {
    if (phase === "checking" || phase === "downloading" || phase === "verifying" || phase === "extracting" || phase === "installing") {
      return getState();
    }
    const rel = latestRelease;
    if (!rel || !isNewerDesktopRelease(current, rel)) {
      return getState();
    }
    if (!installTarget.canInstallInPlace || !installTarget.appBundlePath) {
      const opened = await openDmgDownload();
      if (!opened) {
        phase = "error";
        errorMessage = say("noInPlace");
        emit();
      }
      return getState();
    }

    const cacheBust = releaseKey(rel);
    const resolveAsset = (assetPath: string | undefined) => releaseAssetUrl(assetPath, cacheBust);

    const aar = rel.aarPath && rel.aarSize && rel.aarSha256 ? { url: resolveAsset(rel.aarPath), size: rel.aarSize, sha256: rel.aarSha256 } : undefined;
    const zipUrl = resolveAsset(rel.zipPath);
    const fullAttempts: FullArchiveAttempt[] = [
      ...(aar?.url ? [{ kind: "aar" as const, url: aar.url, size: aar.size, sha256: aar.sha256 }] : []),
      ...(zipUrl ? [{ kind: "zip" as const, url: zipUrl, size: rel.size, sha256: rel.sha256 }] : []),
    ];
    const deltaManifestUrl = rel.delta ? resolveAsset(rel.delta.manifestPath) : undefined;
    const deltaPackUrl = rel.delta ? resolveAsset(rel.delta.packPath) : undefined;

    if (fullAttempts.length === 0 && !(deltaManifestUrl && deltaPackUrl)) {
      phase = "error";
      errorMessage = say("noDownload");
      emit();
      return getState();
    }

    const stageRoot = path.join(deps.app.getPath("userData"), "updates", `${rel.version}-${rel.build}-${Date.now().toString(36)}`);
    const extractDir = path.join(stageRoot, "extract");
    const stagedApp = path.join(extractDir, "Gooko.app");
    const abort = new AbortController();
    activeAbort = abort;
    downloadedBytes = 0;
    totalBytes = rel.delta?.manifestSize ?? fullAttempts[0]?.size ?? rel.size;
    errorMessage = undefined;
    phase = "downloading";
    emit();

    let handedOff = false;
    try {
      const stagedReady = await stageUpdateBundle({
        rel,
        stageRoot,
        extractDir,
        stagedApp,
        currentAppDir: installTarget.appBundlePath,
        deltaManifestUrl,
        deltaPackUrl,
        fullAttempts,
        signal: abort.signal,
        net: deps.net,
        downloadWithSha256,
        onState: (next) => {
          if (next.phase !== undefined) phase = next.phase;
          if (next.downloadedBytes !== undefined) downloadedBytes = next.downloadedBytes;
          if (next.totalBytes !== undefined) totalBytes = next.totalBytes;
          emit();
        },
      });
      if (!stagedReady || abort.signal.aborted) return getState();

      const plistPath = path.join(stagedApp, "Contents", "Info.plist");
      if (!fs.existsSync(plistPath)) {
        throw new Error(say("noApp"));
      }

      const readPlistKey = async (key: string): Promise<string> => {
        const { stdout } = await execFileAsync("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", plistPath], {
          timeout: 10_000,
          signal: abort.signal,
        });
        return stdout.trim();
      };
      const bundleId = await readPlistKey("CFBundleIdentifier");
      if (bundleId !== BUNDLE_ID) {
        throw new Error(say("bundleIdMismatch", bundleId));
      }
      const stagedVersion = await readPlistKey("CFBundleShortVersionString");
      const stagedBuild = await readPlistKey("CFBundleVersion");
      if (stagedVersion !== rel.version || stagedBuild !== String(rel.build)) {
        throw new Error(say("versionMismatch", `${rel.version} (${rel.build})`, `${stagedVersion} (${stagedBuild})`));
      }

      // Pin the staged bundle to the currently running app's Designated Requirement so an attacker
      // cannot substitute an ad-hoc or differently signed binary even if the feed is compromised.
      const drRes = await execFileAsync("/usr/bin/codesign", ["-d", "-r-", installTarget.appBundlePath], {
        timeout: 15_000,
        signal: abort.signal,
      });
      const expectedDr = parseDesignatedRequirement(`${drRes.stdout}\n${drRes.stderr}`);
      await execFileAsync("/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R", `=${expectedDr}`, stagedApp], {
        timeout: 60_000,
        signal: abort.signal,
      });
      try {
        await execFileAsync("/usr/bin/xattr", ["-dr", "com.apple.quarantine", stagedApp], { timeout: 10_000, signal: abort.signal });
      } catch {
        // Attribute normally absent when downloaded by Electron directly.
      }
      if (abort.signal.aborted) return getState();

      phase = "installing";
      emit();
      spawnAtomicSwapHelper({
        pid: process.pid,
        stagedApp,
        targetApp: installTarget.appBundlePath,
        stageRoot,
      });
      handedOff = true;
      setTimeout(() => deps.app.quit(), 120);
      return getState();
    } catch (error) {
      if (abort.signal.aborted) {
        phase = isNewerDesktopRelease(current, latestRelease) ? "available" : "idle";
        downloadedBytes = 0;
        totalBytes = 0;
        errorMessage = undefined;
      } else {
        phase = "error";
        errorMessage = error instanceof Error ? error.message : String(error);
      }
      emit();
      return getState();
    } finally {
      if (activeAbort === abort) activeAbort = undefined;
      if (!handedOff) {
        fs.rmSync(stageRoot, { recursive: true, force: true });
      }
    }
  };

  const ipcChannels = handleIpc(deps.ipcMain, {
    "gooko:updateState": (event) => {
      if (!deps.trusted(event)) return undefined;
      return getState();
    },
    "gooko:checkForUpdate": async (event) => {
      if (!deps.trusted(event)) return undefined;
      return checkForUpdate();
    },
    "gooko:installUpdate": async (event) => {
      if (!deps.trusted(event)) return undefined;
      return installUpdate();
    },
    "gooko:cancelUpdate": (event) => {
      if (!deps.trusted(event)) return undefined;
      return cancelUpdate();
    },
    "gooko:dismissUpdate": (event) => {
      if (!deps.trusted(event)) return undefined;
      dismissedKey = releaseKey(latestRelease);
      if (dismissedKey) deps.rememberDismissedRelease?.(dismissedKey);
      emit();
      return getState();
    },
    "gooko:setUpdateChannel": async (event, next) => {
      if (!deps.trusted(event) || (next !== "stable" && next !== "beta")) return undefined;
      return setChannel(next);
    },
    "gooko:openUpdateDmg": async (event) => {
      if (!deps.trusted(event)) return false;
      return openDmgDownload();
    },
  });

  return {
    getState,
    cancelUpdate,
    refreshPublic,
    /** The check the window's "Check for updates" button runs, for the app menu's Check for Updates…. */
    checkForUpdate,
    /** Whether there is a feed to check (`gookoReleaseFeed` or `GOOKO_RELEASE_FEED`). */
    feedUrl,
    /** The channels this updater answers, for the main process's check that none is left unanswered. */
    ipcChannels,
  };
}
