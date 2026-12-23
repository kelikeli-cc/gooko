// Local OS/shell IPC handlers extracted from electron/main.ts: Screen Sharing, System Settings,
// LaunchServices path/app opening (with strict executable/bundle blocklists), the apps this Mac has for "Open in",
// Finder reveal, and temporary media preview opening.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Shell } from "electron";
import { CUA_DRIVER_INSTALL } from "../../../src/shared/cua-driver.ts";
import blockedOpenExts from "./blocked-open-exts.json" with { type: "json" };
import { handleIpc, type IpcRegistrar, type Trusted } from "./ipc-main.ts";
import { say } from "./main-text.ts";
import { createOpenInAppsLookup, openInAppBundleId } from "./open-in-apps.ts";
import safePreviewExts from "./safe-preview-exts.json" with { type: "json" };

const SYSTEM_SETTINGS_URLS: Readonly<Record<string, string>> = {
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  screenRecording: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
};

const BLOCKED_OPEN_EXTS = new Set<string>(blockedOpenExts);

// The renderer checks the same list before it hands bytes over (ChatFileChip).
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

/** What Terminal runs: the pinned installer with its permission guide, then a word on where to go next. */
export function computerControlScript(): string {
  const said = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  return `#!/bin/bash
rm -f -- "$0"
rmdir -- "$(dirname -- "$0")" 2>/dev/null
clear
printf '%s\\n\\n' ${said(say("installingCuaDriver"))}
if ${CUA_DRIVER_INSTALL}; then
  printf '\\n%s\\n' ${said(say("cuaDriverDone"))}
else
  printf '\\n%s\\n' ${said(say("cuaDriverFailed"))}
fi
`;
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
}

/** What `gooko:openMediaInApp` reads of its payload, each field checked before use. */
interface MediaPayload {
  readonly name?: unknown;
  readonly dataBase64?: unknown;
  readonly bytes?: unknown;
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
}: OsBridgeDeps) {
  const installedOpenInApps = createOpenInAppsLookup({
    run: (args) =>
      new Promise((resolve) => {
        execFile("/usr/bin/osascript", args, { timeout: 10_000 }, (err, stdout) => resolve(err ? undefined : stdout));
      }),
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

    // A script of the app's own, the same text each time: the window names nothing. Terminal shows what runs.
    "gooko:installComputerControl": async (event) => {
      if (!trusted(event) || !isLocalSession() || process.platform !== "darwin") return false;
      try {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gooko-install-"));
        const file = path.join(dir, "CuaDriver.command");
        fs.writeFileSync(file, computerControlScript(), { mode: 0o700 });
        // Terminal by name: a .command file may belong to an editor, which would open it and say it went well.
        return await new Promise<boolean>((resolve) => {
          execFile("/usr/bin/open", ["-b", "com.apple.Terminal", file], { timeout: 10_000 }, (err) => resolve(!err));
        });
      } catch {
        return false;
      }
    },

    "gooko:openLocalPath": async (event, targetPath) => {
      if (!trusted(event) || !isLocalSession() || typeof targetPath !== "string") return false;
      const trimmed = targetPath.trim();
      if (!path.isAbsolute(trimmed) || !fs.existsSync(trimmed)) return false;
      try {
        const resolved = path.resolve(trimmed);
        const real = fs.realpathSync.native(trimmed);
        // Never allow external apps to open immutable CAS blobs under ~/.gooko/files/.
        if (isInsideGookoFilesCas(resolved) || isInsideGookoFilesCas(real)) {
          return false;
        }
        // Check both the resolved path and realpath without an isFile() gate so macOS .app/.pkg/.workflow bundles,
        // symlinks, and trailing-slash bundle paths cannot be launched.
        if (BLOCKED_OPEN_EXTS.has(path.extname(resolved).toLowerCase()) || BLOCKED_OPEN_EXTS.has(path.extname(real).toLowerCase())) {
          return false;
        }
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
      const trimmed = targetPath.trim();
      if (!path.isAbsolute(trimmed) || !fs.existsSync(trimmed)) return false;
      try {
        const resolved = path.resolve(trimmed);
        const real = fs.realpathSync.native(trimmed);
        if (isInsideGookoFilesCas(resolved) || isInsideGookoFilesCas(real)) {
          return false;
        }
        if (BLOCKED_OPEN_EXTS.has(path.extname(resolved).toLowerCase()) || BLOCKED_OPEN_EXTS.has(path.extname(real).toLowerCase())) {
          return false;
        }
        if (!fs.statSync(real).isDirectory()) return false;
        return await new Promise<boolean>((resolve) => {
          execFile("/usr/bin/open", ["-b", bundleId, real], { timeout: 10_000 }, (err) => resolve(!err));
        });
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
      const trimmed = targetPath.trim();
      if (!path.isAbsolute(trimmed) || !fs.existsSync(trimmed)) return false;
      try {
        const resolved = path.resolve(trimmed);
        const real = fs.realpathSync.native(resolved);
        if (isInsideGookoFilesCas(resolved) || isInsideGookoFilesCas(real)) return false;
        shell.showItemInFolder(real);
        return true;
      } catch {
        return false;
      }
    },

    "gooko:openMediaInApp": async (event, rawPayload) => {
      if (!trusted(event) || !rawPayload || typeof rawPayload !== "object") return false;
      const payload: MediaPayload = rawPayload;
      const rawName = typeof payload.name === "string" ? path.basename(payload.name) : "image.png";
      const dataBase64 = typeof payload.dataBase64 === "string" ? payload.dataBase64 : "";
      // Raw bytes (a file fetched over gooko-file://) may be as large as a kept file; base64 stays small.
      const bytes = payload.bytes instanceof Uint8Array ? payload.bytes : undefined;
      if (bytes ? bytes.byteLength === 0 || bytes.byteLength > 200 * 1024 * 1024 : !dataBase64 || dataBase64.length > 20 * 1024 * 1024) return false;
      const cleaned = rawName.replace(/[^a-zA-Z0-9._\u4e00-\u9fff-]/g, "_") || "image.png";
      const rawExt = path.extname(cleaned).toLowerCase();
      // Strict allowlist: untrusted remote session payloads may only open safe preview formats. A web page opens in the
      // browser, which keeps a file:// page from reading other local files.
      const ext = SAFE_PREVIEW_EXTS.has(rawExt) ? rawExt : "";
      if (!ext) return false;
      const stem = cleaned.slice(0, cleaned.length - rawExt.length).slice(0, Math.max(1, 120 - ext.length)) || "preview";
      const safeName = `${stem}${ext}`;
      try {
        const dir = path.join(os.tmpdir(), "gooko-preview");
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        // Prune stale preview temp files (>24h or >50 files) so temp disk usage stays bounded.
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
            if (i >= 50 || entry.mtimeMs < cutoff) {
              fs.rmSync(entry.full, { force: true });
            }
          }
        } catch {}
        const target = path.join(dir, `${Date.now().toString(36)}-${safeName}`);
        fs.writeFileSync(target, bytes ?? Buffer.from(dataBase64, "base64"), { mode: 0o600 });
        const err = await shell.openPath(target);
        return err === "";
      } catch {
        return false;
      }
    },
  });
}
