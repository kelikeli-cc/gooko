// What the main process does with a file for the window (electron/os-bridge.ts); without the desktop shell, nothing.
import type { FileAppInfo } from "../../electron/file-apps.ts";
import type { DesktopBridge, FileProgress, FileTarget, RemoteFileTarget } from "../../electron/ipc-contract.ts";

export interface FileBridge {
  /** The apps this Mac has for "Open with"; also with the server on another machine, where they get a copy. */
  readonly apps: () => Promise<readonly FileAppInfo[]>;
  readonly openInApp: (target: FileTarget, app: string) => Promise<boolean>;
  /** Shows the file in macOS Quick Look; false where there is none. */
  readonly quickLook: (target: FileTarget) => Promise<boolean>;
  /** Opens a copy in the default app; only formats that are safe to open (safe-preview-exts.json). */
  readonly openCopy: (target: RemoteFileTarget) => Promise<boolean>;
  /** Asks where to save the file and saves it there; the name it got, or undefined when the person cancelled. */
  readonly download: (target: RemoteFileTarget) => Promise<string | undefined>;
  readonly stop: (job: string) => void;
  readonly onProgress: (listener: (progress: FileProgress) => void) => () => void;
}

export const fileBridge = (bridge: DesktopBridge | undefined): FileBridge => ({
  apps: async () => (await bridge?.fileApps?.()) ?? [],
  openInApp: async (target, app) => (await bridge?.openFileInApp?.(target, app)) ?? false,
  quickLook: async (target) => (await bridge?.quickLook?.(target)) ?? false,
  openCopy: async (target) => (await bridge?.openMediaInApp?.(target)) ?? false,
  download: async (target) => await bridge?.downloadFile?.(target),
  stop: (job) => bridge?.stopFileTransfer?.(job),
  onProgress: (listener) => bridge?.onFileProgress?.(listener) ?? (() => undefined),
});
