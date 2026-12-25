// The renderer's whole view of the server connection (window.gooko). No Node, no tokens. Every call goes over a channel
// of the contract (ipc-contract.ts), so what is sent here is what the main process's handler is typed to answer.
import { contextBridge, type IpcRendererEvent, ipcRenderer, webUtils } from "electron";
import type { DesktopBridge, IpcEventMap, IpcInvokeMap, IpcSendMap, MenuSettingsSection } from "./ipc-contract.ts";

const ask = <K extends keyof IpcInvokeMap>(channel: K, ...args: IpcInvokeMap[K]["args"]): Promise<IpcInvokeMap[K]["result"]> =>
  ipcRenderer.invoke(channel, ...args);
const tell = <K extends keyof IpcSendMap>(channel: K, ...args: IpcSendMap[K]): void => ipcRenderer.send(channel, ...args);
/** Hears what the main process pushes on a channel; returns how to stop. */
function hear<K extends keyof IpcEventMap>(channel: K, listener: (...payload: IpcEventMap[K]) => void): () => void {
  const handler = (_event: IpcRendererEvent, ...payload: unknown[]) => listener(...(payload as IpcEventMap[K]));
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

// The app menu's settings request can come before the window listens (a window the menu opened is still starting): the
// preload hears it from the start and hands the window one that is at most a few seconds old.
let menuSettings: { section: MenuSettingsSection; at: number } | undefined;
let menuSettingsListener: ((section: MenuSettingsSection) => void) | undefined;
hear("gooko:openSettings", (section) => {
  if (menuSettingsListener) menuSettingsListener(section);
  else menuSettings = { section, at: Date.now() };
});

const bridge: Required<DesktopBridge> = {
  hasFileProtocol: () => true,
  /** { status, conversations, projects, connection, select, pairLink } now, for a window that opens after start. */
  state: () => ask("gooko:state"),
  pair: (target) => ask("gooko:pair", target),
  findServers: () => ask("gooko:findServers"),
  localStatus: () => ask("gooko:localStatus"),
  localConnect: () => ask("gooko:localConnect"),
  localInstall: () => ask("gooko:localInstall"),
  localUninstall: () => ask("gooko:localUninstall"),
  systemProxy: () => ask("gooko:systemProxy"),
  installCommandLineTools: () => ask("gooko:installCommandLineTools"),
  onLocalInstallProgress: (listener) => hear("gooko:localInstallProgress", listener),
  unpair: () => ask("gooko:unpair"),
  openScreenSharing: () => ask("gooko:openScreenSharing"),
  openSystemSettings: (pane) => ask("gooko:openSystemSettings", pane),
  openLocalPath: (targetPath) => ask("gooko:openLocalPath", targetPath),
  revealInFinder: (targetPath) => ask("gooko:revealInFinder", targetPath),
  pickDirectory: () => ask("gooko:pickDirectory"),
  openInApp: (targetPath, appName) => ask("gooko:openInApp", targetPath, appName),
  openInApps: () => ask("gooko:openInApps"),
  openMediaInApp: (target) => ask("gooko:openMediaInApp", target),
  downloadFile: (target) => ask("gooko:downloadFile", target),
  stopFileTransfer: (job) => tell("gooko:stopFileTransfer", job),
  onFileProgress: (listener) => hear("gooko:fileProgress", listener),
  fileApps: () => ask("gooko:fileApps"),
  openFileInApp: (target, app) => ask("gooko:openFileInApp", target, app),
  quickLook: (target) => ask("gooko:quickLook", target),
  macAppIcons: () => ask("gooko:macAppIcons"),
  machineAccess: (on) => ask("gooko:machineAccess", on),
  openThirdPartyNotices: () => ask("gooko:openThirdPartyNotices"),
  readPairingClipboard: () => ask("gooko:readPairingClipboard"),
  consumePairLink: () => tell("gooko:consumePairLink"),
  /** Resolves false when the app is not connected: the message was not sent. */
  send: (message) => ask("gooko:send", message),
  notifyOnline: () => tell("gooko:online"),
  comeForward: () => tell("gooko:comeForward"),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || undefined;
    } catch {
      return undefined;
    }
  },
  uploadBinary: (payload) => ask("gooko:uploadBinary", payload),
  onUploadProgress: (listener) => hear("gooko:uploadProgress", listener),
  cancelUpload: (uploadKey) => tell("gooko:cancelUpload", uploadKey),
  linkPreview: (url) => ask("gooko:linkPreview", url),
  cacheLoadLatest: (conversation, limit) => ask("gooko:cacheLoadLatest", conversation, limit),
  cacheLoadOlder: (conversation, epoch, beforeSeq, limit) => ask("gooko:cacheLoadOlder", conversation, epoch, beforeSeq, limit),
  cacheSearch: (query, options) => ask("gooko:cacheSearch", query, options),
  onMessage: (listener) => hear("gooko:message", listener),
  onMessages: (listener) => hear("gooko:messages", listener),
  reportError: (report) => tell("gooko:reportError", report),
  setTheme: (mode) => tell("gooko:theme", mode),
  setLanguage: (language) => tell("gooko:language", language),
  systemClock: () => ask("gooko:systemClock"),
  systemLocale: () => ask("gooko:systemLocale"),
  presence: () => ask("gooko:presence"),
  onPresence: (listener) => hear("gooko:presence", listener),
  /** Whether this Mac shows notification popups (the Dock badge counts unread either way). */
  getNotifications: () => ask("gooko:notifications"),
  setNotifications: (on) => tell("gooko:setNotifications", Boolean(on)),
  setMediaOverlayOpen: (depth) => tell("gooko:mediaOverlay", depth),
  onDismissMediaOverlay: (listener) => hear("gooko:dismissMediaOverlay", listener),
  cacheNotificationAvatar: (key, dataUrl) => tell("gooko:cacheAvatar", { key, dataUrl }),
  /** The window opened the conversation a notification asked for. */
  selected: (id) => tell("gooko:selected", id),
  onSelect: (listener) => hear("gooko:select", listener),
  onPairLink: (listener) => hear("gooko:pairLink", listener),
  onStatus: (listener) => hear("gooko:status", listener),
  getUpdateState: () => ask("gooko:updateState"),
  checkForUpdate: (quiet) => ask("gooko:checkForUpdate", quiet),
  installUpdate: () => ask("gooko:installUpdate"),
  cancelUpdate: () => ask("gooko:cancelUpdate"),
  dismissUpdate: () => ask("gooko:dismissUpdate"),
  openUpdateDmg: () => ask("gooko:openUpdateDmg"),
  onUpdateState: (listener) => hear("gooko:updateState", listener),
  onOpenSettings: (listener) => {
    menuSettingsListener = listener;
    const held = menuSettings;
    menuSettings = undefined;
    if (held && Date.now() - held.at < 10_000) listener(held.section);
    return () => {
      if (menuSettingsListener === listener) menuSettingsListener = undefined;
    };
  },
};

contextBridge.exposeInMainWorld("gooko", bridge);
