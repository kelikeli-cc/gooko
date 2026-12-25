// The contract between the window and the main process: every IPC channel with what it carries, and the bridge the
// preload builds from them. Types only, and nothing of Electron's, so the renderer can import it too.
import type { FoundServer } from "../../../src/pairing-beacon.ts";
import type {
  AssistantInfo,
  ClientMessage,
  ClientPresenceState,
  ClientSelfInfo,
  ConversationInfo,
  DraftRecord,
  FileObject,
  HostInfo,
  OnlineDeviceInfo,
  ProjectedEntry,
  ProjectInfo,
  ServerMessage,
  SuggestionInfo,
  TaskCounts,
  TaskInfo,
} from "../../../src/protocol.ts";
import type {
  CachedHistorySlice,
  ConnectionInfo,
  ConnectionStatus,
  DesktopUpdateState,
  LinkPreview,
  LocalCacheSearchResult,
  LocalInstallStep,
  LocalServerStatus,
  PairByCode,
  SafePairLink,
  UnpairResult,
} from "../src/clientTypes.ts";
import type { SystemClock } from "../src/systemClock.ts";
import type { ErrorReport } from "./error-log.ts";
import type { FileAppInfo } from "./file-apps.ts";
import type { MacAppIcons } from "./mac-app-icons.ts";
import type { OpenInAppInfo, OpenInAppKey } from "./open-in-apps.ts";

export interface UploadBinaryPayload {
  readonly uploadKey: string;
  readonly conversation: string;
  readonly name: string;
  readonly mimeType?: string;
  readonly purpose?: "attachment" | "avatar";
  readonly bytes?: Uint8Array;
  readonly filePath?: string;
}

/** A file the main process fetches itself: its `gooko-file://` addresses, best first. */
export interface RemoteFileTarget {
  readonly name: string;
  readonly urls: readonly string[];
  /** Names the transfer, for its progress and to stop it. */
  readonly job: string;
}

/** A file for Quick Look or an app: its path when the server is on this Mac, else where to copy it from. */
export type FileTarget = { readonly path: string } | RemoteFileTarget;

/** How far a transfer is; `total` is unknown for a file of unknown size. */
export interface FileProgress {
  readonly job: string;
  readonly received: number;
  readonly total?: number;
}

export interface UploadProgress {
  readonly uploadKey: string;
  readonly progress: number;
}

/** The pages of Privacy & Security the app opens (os-bridge.ts). */
export type SystemSettingsPane = "accessibility" | "screenRecording" | "reminders" | "calendar" | "shortcuts";

/** What the preload gives the window as `window.gooko`: the renderer's whole view of the server connection and the Mac. */
export interface DesktopBridge {
  hasFileProtocol?(): boolean;
  /** `select`: a conversation a notification asked to open before this window existed. */
  state(): Promise<
    | {
        status: ConnectionStatus;
        conversations: ConversationInfo[];
        projects: ProjectInfo[];
        assistants?: AssistantInfo[];
        tasks?: TaskInfo[];
        suggestions?: SuggestionInfo[];
        taskCounts?: TaskCounts;
        drafts?: Record<string, DraftRecord>;
        connection?: ConnectionInfo;
        host?: HostInfo;
        self?: ClientSelfInfo;
        isLocal: boolean;
        onlineDevices?: OnlineDeviceInfo[];
        select?: string;
        pairLink?: SafePairLink;
      }
    | undefined
  >;
  /** Redeems a pairing link, or a short code at the server of an address. */
  pair(target: string | PairByCode): Promise<{ deviceId: string }>;
  /** The servers on this Mac's network a short code can be used at now. */
  findServers?(): Promise<readonly FoundServer[]>;
  localStatus?(): Promise<LocalServerStatus | undefined>;
  localConnect?(): Promise<{ deviceId: string }>;
  localInstall?(): Promise<{ release: string }>;
  localUninstall?(): Promise<void>;
  /** The HTTP proxy this Mac's system settings use, if any (first-run setup offers it). */
  systemProxy?(): Promise<string | undefined>;
  /** Opens the system's installer for Apple's command line tools (git). */
  installCommandLineTools?(): Promise<void>;
  onLocalInstallProgress?(listener: (step: LocalInstallStep) => void): () => void;
  unpair?(): Promise<UnpairResult>;
  openScreenSharing?(): Promise<boolean>;
  openSystemSettings?(pane: SystemSettingsPane): Promise<boolean>;
  openLocalPath?(path: string): Promise<boolean>;
  revealInFinder?(path: string): Promise<boolean>;
  /** Asks for a folder with the system's own picker; only when the server is on this Mac (the path must be the host's). */
  pickDirectory?(): Promise<string | undefined>;
  openInApp?(path: string, app: OpenInAppKey): Promise<boolean>;
  /** The apps of the "Open in" menu this Mac has, in menu order; none when the server is on another machine. */
  openInApps?(): Promise<OpenInAppInfo[]>;
  /** The apps this Mac has that open files, in menu order, with the kinds each opens. */
  fileApps?(): Promise<FileAppInfo[]>;
  /** Opens a file with one of `fileApps`; false when the app does not open that kind or could not be started. */
  openFileInApp?(target: FileTarget, app: string): Promise<boolean>;
  /** Shows a file in macOS Quick Look; false where there is none, or for a kind it cannot draw. */
  quickLook?(target: FileTarget): Promise<boolean>;
  /** Opens a copy of the file in the default app; only formats that are safe to open (safe-preview-exts.json). */
  openMediaInApp?(target: RemoteFileTarget): Promise<boolean>;
  /** Asks where to save the file and saves it there; the name it got, or undefined when the person cancelled. */
  downloadFile?(target: RemoteFileTarget): Promise<string | undefined>;
  /** Stops a transfer (`RemoteFileTarget.job`); its call then answers as if refused. */
  stopFileTransfer?(job: string): void;
  onFileProgress?(listener: (progress: FileProgress) => void): () => void;
  /** The icons of Reminders, Calendar and Shortcuts as this Mac shows them; none off a Mac. */
  macAppIcons?(): Promise<MacAppIcons>;
  /** Whether the person's agents may work on this computer (`on` changes it); null where they cannot. */
  machineAccess?(on?: boolean): Promise<boolean | null>;
  /** Opens the packaged app's THIRD_PARTY_NOTICES.txt with the system; false when there is none (a development run). */
  openThirdPartyNotices?(): Promise<boolean>;
  readPairingClipboard?(): Promise<SafePairLink | undefined>;
  consumePairLink?(): void;
  send(message: ClientMessage): Promise<boolean>;
  notifyOnline?(): void;
  /** Brings the window back in front once a sign-in it opened in the browser is done. */
  comeForward?(): void;
  getPathForFile?(file: File): string | undefined;
  uploadBinary?(payload: UploadBinaryPayload): Promise<FileObject>;
  onUploadProgress?(listener: (payload: UploadProgress) => void): () => void;
  /** Stops the upload `uploadBinary` was given this key for; one that is over stays as it is. */
  cancelUpload?(uploadKey: string): void;
  linkPreview?(url: string): Promise<LinkPreview | null>;
  cacheLoadLatest?(conversation: string, limit?: number): Promise<CachedHistorySlice | undefined>;
  cacheLoadOlder?(conversation: string, epoch: number, beforeSeq: number, limit?: number): Promise<ProjectedEntry[] | undefined>;
  cacheSearch?(query: string, options?: { conversationIds?: readonly string[]; limit?: number }): Promise<LocalCacheSearchResult | undefined>;
  onMessage(listener: (message: ServerMessage) => void): () => void;
  onMessages?(listener: (messages: ServerMessage[]) => void): () => void;
  /** `isLocal`: the server paired with is this computer's own. */
  onStatus(listener: (status: ConnectionStatus, isLocal: boolean) => void): () => void;
  onSelect?(listener: (conversation: string) => void): () => void;
  onPairLink?(listener: (payload: SafePairLink) => void): () => void;
  /** An error in the window, for the app's log (electron/error-log.ts). */
  reportError?(report: ErrorReport): void;
  setTheme?(mode: "system" | "light" | "dark"): void;
  setLanguage?(language: string): void;
  /** How this Mac writes clock times (12 or 24 hours) and which day starts its week. */
  systemClock?(): Promise<SystemClock | undefined>;
  /** This Mac's language and region as a BCP 47 tag ("en-DE"), for the region dates and numbers are written in. */
  systemLocale?(): Promise<string | undefined>;
  /** Whether someone is at this Mac and Gooko is in front (`focused`), as the host was last told (electron/presence.ts). */
  presence?(): Promise<ClientPresenceState | undefined>;
  onPresence?(listener: (state: ClientPresenceState) => void): () => void;
  getNotifications?(): Promise<boolean | undefined>;
  setNotifications?(on: boolean): void;
  setMediaOverlayOpen?(depth: number): void;
  onDismissMediaOverlay?(listener: () => void): () => void;
  cacheNotificationAvatar?(key: string, dataUrl: string): void;
  selected?(conversation: string): void;
  getUpdateState?(): Promise<DesktopUpdateState | undefined>;
  /** `quiet`: as the periodic check, with nothing on screen while it runs or when it fails. */
  checkForUpdate?(quiet?: boolean): Promise<DesktopUpdateState | undefined>;
  installUpdate?(): Promise<DesktopUpdateState | undefined>;
  cancelUpdate?(): Promise<DesktopUpdateState | undefined>;
  dismissUpdate?(): Promise<DesktopUpdateState | undefined>;
  openUpdateDmg?(): Promise<boolean>;
  onUpdateState?(listener: (state: DesktopUpdateState) => void): () => void;
  /** The app menu asked for settings: Settings… opens `general`, Check for Updates… opens `about`, where the check shows. */
  onOpenSettings?(listener: (section: MenuSettingsSection) => void): () => void;
}

/** The settings sections the app menu opens. */
export type MenuSettingsSection = "general" | "about";

/** A bridge method that asks the main process and waits: what it sends and what comes back. */
type Asks<M extends keyof DesktopBridge> = NonNullable<DesktopBridge[M]> extends (...args: infer A) => Promise<infer R> ? { args: A; result: R } : never;
/** A bridge method that only tells the main process. */
type Tells<M extends keyof DesktopBridge> = NonNullable<DesktopBridge[M]> extends (...args: infer A) => void ? A : never;

/** `ipcRenderer.invoke` channels, each answered by one handler in the main process. */
export interface IpcInvokeMap {
  "gooko:state": Asks<"state">;
  "gooko:pair": Asks<"pair">;
  "gooko:findServers": Asks<"findServers">;
  "gooko:localStatus": Asks<"localStatus">;
  "gooko:localConnect": Asks<"localConnect">;
  "gooko:localInstall": Asks<"localInstall">;
  "gooko:localUninstall": Asks<"localUninstall">;
  "gooko:systemProxy": Asks<"systemProxy">;
  "gooko:installCommandLineTools": Asks<"installCommandLineTools">;
  "gooko:unpair": Asks<"unpair">;
  "gooko:openScreenSharing": Asks<"openScreenSharing">;
  "gooko:openSystemSettings": Asks<"openSystemSettings">;
  "gooko:openLocalPath": Asks<"openLocalPath">;
  "gooko:revealInFinder": Asks<"revealInFinder">;
  "gooko:pickDirectory": Asks<"pickDirectory">;
  "gooko:openInApp": Asks<"openInApp">;
  "gooko:openInApps": Asks<"openInApps">;
  "gooko:macAppIcons": Asks<"macAppIcons">;
  "gooko:machineAccess": Asks<"machineAccess">;
  "gooko:openMediaInApp": Asks<"openMediaInApp">;
  "gooko:downloadFile": Asks<"downloadFile">;
  "gooko:fileApps": Asks<"fileApps">;
  "gooko:openFileInApp": Asks<"openFileInApp">;
  "gooko:quickLook": Asks<"quickLook">;
  "gooko:openThirdPartyNotices": Asks<"openThirdPartyNotices">;
  "gooko:readPairingClipboard": Asks<"readPairingClipboard">;
  "gooko:send": Asks<"send">;
  "gooko:uploadBinary": Asks<"uploadBinary">;
  "gooko:linkPreview": Asks<"linkPreview">;
  "gooko:cacheLoadLatest": Asks<"cacheLoadLatest">;
  "gooko:cacheLoadOlder": Asks<"cacheLoadOlder">;
  "gooko:cacheSearch": Asks<"cacheSearch">;
  "gooko:presence": Asks<"presence">;
  "gooko:notifications": Asks<"getNotifications">;
  "gooko:systemClock": Asks<"systemClock">;
  "gooko:systemLocale": Asks<"systemLocale">;
  "gooko:updateState": Asks<"getUpdateState">;
  "gooko:checkForUpdate": Asks<"checkForUpdate">;
  "gooko:installUpdate": Asks<"installUpdate">;
  "gooko:cancelUpdate": Asks<"cancelUpdate">;
  "gooko:dismissUpdate": Asks<"dismissUpdate">;
  "gooko:openUpdateDmg": Asks<"openUpdateDmg">;
}

/** `ipcRenderer.send` channels: one-way, each with one listener in the main process. */
export interface IpcSendMap {
  "gooko:consumePairLink": Tells<"consumePairLink">;
  "gooko:online": Tells<"notifyOnline">;
  "gooko:stopFileTransfer": Tells<"stopFileTransfer">;
  "gooko:cancelUpload": Tells<"cancelUpload">;
  "gooko:comeForward": Tells<"comeForward">;
  "gooko:reportError": Tells<"reportError">;
  "gooko:theme": Tells<"setTheme">;
  "gooko:language": Tells<"setLanguage">;
  "gooko:setNotifications": Tells<"setNotifications">;
  "gooko:mediaOverlay": Tells<"setMediaOverlayOpen">;
  "gooko:cacheAvatar": [payload: { key: string; dataUrl: string }];
  "gooko:selected": Tells<"selected">;
}

/** What the main process pushes to the window (`webContents.send`), by channel. */
export interface IpcEventMap {
  "gooko:message": [message: ServerMessage];
  "gooko:messages": [messages: ServerMessage[]];
  "gooko:status": [status: ConnectionStatus, isLocal: boolean];
  "gooko:presence": [state: ClientPresenceState];
  "gooko:select": [conversation: string];
  "gooko:pairLink": [payload: SafePairLink];
  "gooko:updateState": [state: DesktopUpdateState];
  "gooko:localInstallProgress": [step: LocalInstallStep];
  "gooko:uploadProgress": [payload: UploadProgress];
  "gooko:fileProgress": [progress: FileProgress];
  "gooko:dismissMediaOverlay": [];
  "gooko:openSettings": [section: MenuSettingsSection];
}
