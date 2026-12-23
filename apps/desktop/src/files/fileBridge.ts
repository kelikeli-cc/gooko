// What the main process does with a file for the window (electron/os-bridge.ts); without the desktop shell, nothing.
import type { FileAppInfo } from "../../electron/file-apps.ts";
import type { DesktopBridge, FileTarget } from "../../electron/ipc-contract.ts";

export interface FileBridge {
  /** The apps this Mac has for "Open with"; also with the server on another machine, where they get a copy. */
  readonly apps: () => Promise<readonly FileAppInfo[]>;
  readonly openInApp: (target: FileTarget, app: string) => Promise<boolean>;
  /** Shows the file in macOS Quick Look; false where there is none. */
  readonly quickLook: (target: FileTarget) => Promise<boolean>;
  /** Opens a copy of the bytes in the default app; only formats that are safe to open (safe-preview-exts.json). */
  readonly openCopy: (name: string, bytes: Uint8Array) => Promise<boolean>;
}

export const fileBridge = (bridge: DesktopBridge | undefined): FileBridge => ({
  apps: async () => (await bridge?.fileApps?.()) ?? [],
  openInApp: async (target, app) => (await bridge?.openFileInApp?.(target, app)) ?? false,
  quickLook: async (target) => (await bridge?.quickLook?.(target)) ?? false,
  openCopy: async (name, bytes) => (await bridge?.openMediaInApp?.({ name, bytes })) ?? false,
});
