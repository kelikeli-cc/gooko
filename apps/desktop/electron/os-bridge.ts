// Local OS/shell IPC handlers extracted from electron/main.ts: Screen Sharing, System Settings,
// LaunchServices path/app opening (with strict executable/bundle blocklists), the apps this Mac has for "Open in" and
// "Open with", Finder reveal, Quick Look, and copies of files that are not on this Mac.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserWindow, Shell } from "electron";
import { filePreviewKind } from "../../../src/shared/file-preview.ts";
import blockedOpenExts from "./blocked-open-exts.json" with { type: "json" };
import { createFileAppsLookup, fileAppBundleIds } from "./file-apps.ts";
import { handleIpc, type IpcRegistrar, type Trusted } from "./ipc-main.ts";
import { createOpenInAppsLookup, openInAppBundleId } from "./open-in-apps.ts";
import safePreviewExts from "./safe-preview-exts.json" with { type: "json" };

const SYSTEM_SETTINGS_URLS: Readonly<Record<string, string>> = {
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  screenRecording: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
};

const BLOCKED_OPEN_EXTS = new Set<string>(blockedOpenExts);

// The renderer checks the same list before it hands bytes over (src/files/useFileActions.tsx).
const SAFE_PREVIEW_EXTS = new Set<string>(safePreviewExts);

function isInsideGookoFilesCas(candidatePath: string): boolean {
  const gookoHome = process.env.GOOKO_HOME || path.join(os.homedir(), ".gooko");
  const filesRoot = path.join(gookoHome, "files");
  let realRoot: string;
  try {
    realRoot = fs.realpathSync.native(filesRoot);
  } catch {
    realRoot = path.resolve(filesRoot);
  }
  const normalize = (p: string) => (process.platform === "darwin" ? p.toLowerCase() : p);
  const normCandidate = normalize(candidatePath);
  const normRoot = normalize(realRoot);
  const normRawRoot = normalize(path.resolve(filesRoot));
  return (
    normCandidate === normRoot ||
    normCandidate.startsWith(`${normRoot}${path.sep}`) ||
    normCandidate === normRawRoot ||
    normCandidate.startsWith(`${normRawRoot}${path.sep}`)
  );
}

export interface OsBridgeDeps {
  ipcMain: Pick<IpcRegistrar, "handle">;
  shell: Pick<Shell, "openExternal" | "openPath" | "showItemInFolder">;
  trusted: Trusted;
  isLocalSession: () => boolean;
  getActiveConnectionUrl: () => string | undefined;
  getHostInfo: () => { lanAddresses?: readonly string[] } | undefined;
  isLoopbackHost: (host: string) => boolean;
  /** The packaged app's THIRD_PARTY_NOTICES.txt (in Contents/Resources), or undefined when not packaged. */
  thirdPartyNotices: () => string | undefined;
  /** The window Quick Look opens over. */
  getWindow: () => Pick<BrowserWindow, "previewFile"> | undefined;
}

const MAX_COPY_BYTES = 200 * 1024 * 1024;

/**
 * An existing path as named and with its links followed; undefined when either lies in the blob store, whose files no
 * app may open or change. Throws when there is nothing there.
 */
function outsideStore(targetPath: string): { readonly resolved: string; readonly real: string } | undefined {
  const trimmed = targetPath.trim();
  if (!path.isAbsolute(trimmed)) return undefined;
  const resolved = path.resolve(trimmed);
  const real = fs.realpathSync.native(trimmed);
  return isInsideGookoFilesCas(resolved) || isInsideGookoFilesCas(real) ? undefined : { resolved, real };
}

/** Whether a path or what it links to is a kind the system would run or install. */
const isBlocked = ({ resolved, real }: { readonly resolved: string; readonly real: string }) =>
  [resolved, real].some((file) => BLOCKED_OPEN_EXTS.has(path.extname(file).toLowerCase()));

/** Removes copies older than a day and all but the newest 50, so they do not pile up. */
function pruneCopies(dir: string): void {
  try {
    const entries: { full: string; mtimeMs: number }[] = [];
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      try {
        entries.push({ full, mtimeMs: fs.statSync(full).mtimeMs });
      } catch {}
    }
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const [i, entry] of entries.entries()) {
      if (i >= 50 || entry.mtimeMs < cutoff) fs.rmSync(entry.full, { force: true });
    }
  } catch {}
}

/**
 * Writes the window's bytes to a private temporary file and returns its path, or undefined when `allowed` refuses the
 * name it would get (what an app does with a file goes by its extension).
 */
async function writeCopy(name: string, bytes: Uint8Array, allowed: (safeName: string) => boolean): Promise<string | undefined> {
  const cleaned = path.basename(name).replace(/[^a-zA-Z0-9._\u4e00-\u9fff-]/g, "_") || "file";
  const ext = path.extname(cleaned).toLowerCase();
  const stem = cleaned.slice(0, cleaned.length - ext.length).slice(0, Math.max(1, 120 - ext.length)) || "preview";
  const safeName = `${stem}${ext}`;
  if (!allowed(safeName)) return undefined;
  const dir = path.join(os.tmpdir(), "gooko-preview");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  pruneCopies(dir);
  const target = path.join(dir, `${Date.now().toString(36)}-${safeName}`);
  await fs.promises.writeFile(target, bytes, { mode: 0o600 });
  return target;
}

/**
 * The file a Quick Look or "Open with" call names: a path when the server is on this Mac, else the file's bytes, kept
 * as a copy. `allowed` is asked about the name whose extension the app will go by.
 */
async function targetFile(raw: unknown, isLocal: boolean, allowed: (name: string) => boolean): Promise<{ file: string; name: string } | undefined> {
  if (!raw || typeof raw !== "object") return undefined;
  const target: { readonly path?: unknown; readonly name?: unknown; readonly bytes?: unknown } = raw;
  if (typeof target.path === "string") {
    const file = isLocal ? outsideStore(target.path)?.real : undefined;
    return file && fs.statSync(file).isFile() && allowed(path.basename(file)) ? { file, name: path.basename(target.path) } : undefined;
  }
  if (typeof target.name !== "string" || !(target.bytes instanceof Uint8Array)) return undefined;
  if (target.bytes.byteLength === 0 || target.bytes.byteLength > MAX_COPY_BYTES) return undefined;
  const file = await writeCopy(target.name, target.bytes, allowed);
  return file ? { file, name: path.basename(target.name) } : undefined;
}

/** Registers OS-level IPC handlers for the Electron main process. */
export function registerOsBridge({
  ipcMain,
  shell,
  trusted,
  isLocalSession,
  getActiveConnectionUrl,
  getHostInfo,
  isLoopbackHost,
  thirdPartyNotices,
  getWindow,
}: OsBridgeDeps) {
  const askLaunchServices = (args: string[]) =>
    new Promise<string | undefined>((resolve) => {
      execFile("/usr/bin/osascript", args, { timeout: 10_000 }, (err, stdout) => resolve(err ? undefined : stdout));
    });
  const installedOpenInApps = createOpenInAppsLookup({ run: askLaunchServices });
  const installedFileApps = createFileAppsLookup(askLaunchServices);
  const launch = (bundleId: string, file: string) =>
    new Promise<boolean>((resolve) => {
      execFile("/usr/bin/open", ["-b", bundleId, file], { timeout: 10_000 }, (err) => resolve(!err));
    });
  return handleIpc(ipcMain, {
    // The app's own text file at a path the main process sets: the window names nothing, so no path check applies.
    "gooko:openThirdPartyNotices": async (event) => {
      if (!trusted(event)) return false;
      const file = thirdPartyNotices();
      if (!file || !fs.existsSync(file)) return false;
      try {
        return (await shell.openPath(file)) === "";
      } catch {
        return false;
      }
    },

    "gooko:openScreenSharing": async (event) => {
      if (!trusted(event) || isLocalSession()) return false;
      const active = getActiveConnectionUrl();
      let host: string | undefined;
      if (active) {
        try {
          host = new URL(active).hostname;
        } catch {}
      }
      if (!host || isLoopbackHost(host)) {
        host = getHostInfo()?.lanAddresses?.[0];
      }
      if (typeof host !== "string") return false;
      const cleanHost = host.trim().replace(/^\[|\]$/g, "");
      if (!cleanHost || !/^[a-zA-Z0-9._:-]+$/.test(cleanHost)) return false;
      const formattedHost = cleanHost.includes(":") ? `[${cleanHost}]` : cleanHost;
      try {
        await shell.openExternal(`vnc://${formattedHost}`);
        return true;
      } catch {
        return false;
      }
    },

    "gooko:openSystemSettings": async (event, pane) => {
      if (!trusted(event) || !isLocalSession() || process.platform !== "darwin") return false;
      const url = typeof pane === "string" && Object.hasOwn(SYSTEM_SETTINGS_URLS, pane) ? SYSTEM_SETTINGS_URLS[pane] : undefined;
      if (!url) return false;
      try {
        await shell.openExternal(url);
        return true;
      } catch {
        return false;
      }
    },

    "gooko:openLocalPath": async (event, targetPath) => {
      if (!trusted(event) || !isLocalSession() || typeof targetPath !== "string") return false;
      try {
        const found = outsideStore(targetPath);
        // Without an isFile() gate, so macOS .app/.pkg/.workflow bundles, links to them and paths with a trailing slash
        // cannot be launched either.
        if (!found || isBlocked(found)) return false;
        const { real } = found;
        const stat = fs.statSync(real);
        // Block executable files (e.g., extensionless Mach-O binaries or +x scripts) from running via LaunchServices.
        if (stat.isFile() && (stat.mode & 0o111) !== 0) return false;
        const err = await shell.openPath(real);
        return err === "";
      } catch {
        return false;
      }
    },

    "gooko:openInApp": async (event, targetPath, appKey) => {
      if (!trusted(event) || !isLocalSession() || process.platform !== "darwin" || typeof targetPath !== "string") return false;
      const bundleId = openInAppBundleId(appKey);
      if (!bundleId) return false;
      try {
        const found = outsideStore(targetPath);
        if (!found || isBlocked(found) || !fs.statSync(found.real).isDirectory()) return false;
        return await launch(bundleId, found.real);
      } catch {
        return false;
      }
    },

    // Same conditions as gooko:openInApp: an app is listed only where it could be opened.
    "gooko:openInApps": async (event) => {
      if (!trusted(event) || !isLocalSession() || process.platform !== "darwin") return [];
      return await installedOpenInApps();
    },

    "gooko:revealInFinder": async (event, targetPath) => {
      if (!trusted(event) || !isLocalSession() || typeof targetPath !== "string") return false;
      try {
        const found = outsideStore(targetPath);
        if (!found) return false;
        shell.showItemInFolder(found.real);
        return true;
      } catch {
        return false;
      }
    },

    "gooko:openMediaInApp": async (event, rawPayload) => {
      if (!trusted(event)) return false;
      try {
        // Strict allowlist: untrusted remote session payloads may only open safe preview formats. A web page opens in the
        // browser, which keeps a file:// page from reading other local files.
        const found = await targetFile(rawPayload, false, (name) => SAFE_PREVIEW_EXTS.has(path.extname(name).toLowerCase()));
        return found ? (await shell.openPath(found.file)) === "" : false;
      } catch {
        return false;
      }
    },

    // Also with the server on another machine: the app then opens a copy.
    "gooko:fileApps": async (event) => {
      if (!trusted(event) || process.platform !== "darwin") return [];
      return await installedFileApps();
    },

    // The app is named, not left to the extension, and only opens kinds it reads: a script goes to an editor, never to
    // what would run it. So the checks of gooko:openLocalPath (blocked extensions, execute bits) do not apply.
    "gooko:openFileInApp": async (event, target, appKey) => {
      if (!trusted(event) || process.platform !== "darwin") return false;
      try {
        const found = await targetFile(target, isLocalSession(), (name) => fileAppBundleIds(appKey, name).length > 0);
        if (!found) return false;
        for (const bundleId of fileAppBundleIds(appKey, found.file)) {
          if (await launch(bundleId, found.file)) return true;
        }
        return false;
      } catch {
        return false;
      }
    },

    // Quick Look only draws a file; nothing it shows is run.
    "gooko:quickLook": async (event, target) => {
      if (!trusted(event) || process.platform !== "darwin") return false;
      const win = getWindow();
      if (!win) return false;
      try {
        const found = await targetFile(target, isLocalSession(), (name) => filePreviewKind(name) !== "unknown");
        if (!found) return false;
        win.previewFile(found.file, found.name);
        return true;
      } catch {
        return false;
      }
    },
  });
}
