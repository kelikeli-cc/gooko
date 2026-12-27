// The main process's whole behaviour: the window, and the connection to the Gooko server (transport.ts). The pairing
// (addresses, certificate fingerprint, device token) is kept encrypted with safeStorage (macOS keychain) in userData.
// The renderer only sees a small API from preload.ts, and only Gooko's own page may use it.
//
// Electron itself comes in as an argument: this module loads without it, so main.ts hands in the real one and a test
// hands in a recorder.
import fs from "node:fs";
import path from "node:path";
import type * as Electron from "electron";
import type { BrowserWindow } from "electron";
import { findServers } from "../../../src/pairing-beacon.ts";
import type {
  AssistantInfo,
  ClientSelfInfo,
  ConversationInfo,
  DraftRecord,
  HostInfo,
  OnlineDeviceInfo,
  ProjectInfo,
  ServerMessage,
  SuggestionInfo,
  TaskCounts,
  TaskInfo,
} from "../../../src/protocol.ts";
import { withChanged } from "../../../src/shared/changed-rows.ts";
import type { ConnectionInfo, ConnectionStatus, SafePairLink } from "../src/clientTypes.ts";
import { acquireSingleInstance, blockWebviewAttachment, installPermissionPolicy, keepOnOwnPage } from "./desktop-policy.ts";
import { applyDraftUpdate } from "./draft-snapshot.ts";
import { createErrorLog } from "./error-log.ts";
import { createDesktopFileCopies } from "./file-copies.ts";
import { createFileFetch, destroyPinnedAgents, FILE_SCHEME, FileDiskCache, registerFileIpc, registerFileProtocol } from "./file-proxy.ts";
import { createHandoff } from "./handoff.ts";
import { HistoryCache } from "./history-cache.ts";
import {
  createHistoryWriteQueue,
  createInitialSubscribeTracker,
  mirrorHistoryMessage,
  registerHistoryCacheIpc,
  startNetworkWatcher,
} from "./history-mirror.ts";
import { createUpdateNet } from "./http-download.ts";
import { createMessageBatcher } from "./ipc-batch.ts";
import type { IpcEventMap } from "./ipc-contract.ts";
import { handleIpc, type IpcSenderEvent, onIpc, requireEveryChannel, sendIpcEvent } from "./ipc-main.ts";
import { createLinkPreviewFetcher } from "./link-preview.ts";
import { createServerPlace, inspectLocal, localDeviceName, localSecretFor, readLocalCredential } from "./local.ts";
import { macAppIcons } from "./mac-app-icons.ts";
import { createMachineAccess, piEnvDaemon } from "./machine-access.ts";
import { say, setTextLanguage, textLanguage } from "./main-text.ts";
import { createMediaOverlayController } from "./media-overlay.ts";
import { createAppMenu } from "./menu.ts";
import { createNotificationController } from "./notifications.ts";
import { registerOsBridge } from "./os-bridge.ts";
import { createOutgoingHandler } from "./outgoing.ts";
import { createOwnPage, PAGE_SCHEME, refuseFileAddresses, servePage, whenLoaded } from "./own-page.ts";
import { movePageStorage } from "./page-storage.ts";
import { createPairingStore } from "./pairing-store.ts";
import { createMainPresenceTracker, registerPresenceIpc } from "./presence.ts";
import { registerRendererRecovery } from "./renderer-recovery.ts";
import { registerServerInstallIpc, watchServerUpdates } from "./server-install.ts";
import { type RevokeOutcome, requestUpdateProxy, revokeDeviceOnServer } from "./server-requests.ts";
import { pickFolder, registerSetupIpc } from "./setup.ts";
import { registerSystemClockIpc } from "./system-clock.ts";
import * as realTransport from "./transport.ts";
import { type Pairing, PROTOCOL_VERSION } from "./transport.ts";
import { createDesktopUpdater } from "./updater.ts";
import { registerWindowIpc } from "./window-ipc.ts";
import { createKeptWindowState, MIN_HEIGHT, MIN_WIDTH, resolveWindowBounds, type WindowState } from "./window-state.ts";

/** What of Electron the main process uses. */
export type MainElectron = Pick<
  typeof Electron,
  | "app"
  | "BrowserWindow"
  | "clipboard"
  | "dialog"
  | "ipcMain"
  | "Menu"
  | "nativeImage"
  | "nativeTheme"
  | "net"
  | "Notification"
  | "powerMonitor"
  | "protocol"
  | "safeStorage"
  | "screen"
  | "session"
  | "shell"
  | "systemPreferences"
  | "WebContentsView"
>;
type MainTransport = Pick<typeof realTransport, "Connection" | "pair" | "pairLocal" | "parseSafePairingLink">;
type MainConnection = InstanceType<MainTransport["Connection"]>;
interface TaskBoard {
  tasks: readonly TaskInfo[];
  suggestions: readonly SuggestionInfo[];
  taskCounts?: TaskCounts;
}

export interface MainRuntimeDeps {
  electron: MainElectron;
  /** Where the built main process sits: the preload and the preset avatars are beside it, the page one folder up. */
  dirname: string;
  /** The server connection, for a test to replace. */
  transport?: MainTransport;
}

export function createMainRuntime(deps: MainRuntimeDeps) {
  const {
    app,
    BrowserWindow,
    clipboard,
    dialog,
    ipcMain,
    Menu,
    nativeImage,
    nativeTheme,
    net,
    Notification,
    powerMonitor,
    protocol,
    safeStorage,
    screen,
    session,
    shell,
    systemPreferences,
    WebContentsView,
  } = deps.electron;
  const { dirname } = deps;
  const { Connection, pair, pairLocal, parseSafePairingLink } = deps.transport ?? realTransport;

  const { pageUrl, oldPageUrl, isOwnPage } = createOwnPage(app, dirname);
  protocol?.registerSchemesAsPrivileged?.([PAGE_SCHEME, FILE_SCHEME]);

  const pairingStore = createPairingStore(safeStorage, () => path.join(app.getPath("userData"), "pairing.bin"));
  const errorLog = createErrorLog(app);
  const historyCacheFile = () => path.join(app.getPath("userData"), "history-cache.sqlite");
  let historyCache: HistoryCache | undefined;
  let fileCache: FileDiskCache | undefined;
  function getFileCache(): FileDiskCache {
    if (!fileCache) {
      const userData = app.getPath("userData");
      fileCache = new FileDiskCache(path.join(userData, "file-cache"));
      void fs.promises.rm(path.join(userData, "media-cache"), { recursive: true, force: true }).catch(() => undefined);
    }
    return fileCache;
  }
  const fetchFile = createFileFetch(() => connection?.getHttpTarget(), getFileCache);
  const fileCopies = createDesktopFileCopies(app, dialog, () => win, fetchFile);
  let stopNetworkWatcher: (() => void) | undefined;
  const conversationEpochs = new Map<string, number>();
  function getHistoryCache(): HistoryCache {
    if (!historyCache) historyCache = new HistoryCache(historyCacheFile());
    return historyCache;
  }
  let win: BrowserWindow | null = null;
  let quitting = false;
  let showCreatedWindow: (() => void) | undefined;
  /** Set by `start` as it opens the first window. What is to be shown before waits in `pendingSelect` and `pendingPairLink`. */
  let windowsMayOpen = false;
  const windowState = createKeptWindowState(
    () => path.join(app.getPath("userData"), "window-state.json"),
    () => win,
  );
  let connection: MainConnection | undefined;
  // Until the stored pairing is read: not "unpaired", so the pairing screen does not flash on start.
  let status: ConnectionStatus = "connecting";
  let conversations: readonly ConversationInfo[] = [];
  let projects: readonly ProjectInfo[] = [];
  let assistants: readonly AssistantInfo[] = [];
  /** The person's tasks and waiting suggestions as last sent (`welcome`, then `tasks`). */
  let taskBoard: TaskBoard = { tasks: [], suggestions: [] };
  let drafts: Record<string, DraftRecord> = {};
  /** Whether `drafts` is the server's (a welcome came): before that it is no snapshot, and must not clear the renderer's. */
  let draftsKnown = false;
  const pendingHistoryEpochs = new Map<string, number>();
  /** Server-authoritative host & client identity from `welcome` and live `presence` updates. */
  let hostInfo: HostInfo | undefined;
  let selfInfo: ClientSelfInfo | undefined;
  const place = createServerPlace();
  let onlineDevices: readonly OnlineDeviceInfo[] = [];
  /** Safe metadata of the active pairing (never tokens or fingerprints). */
  let connectionInfo: ConnectionInfo | undefined;
  /** A conversation a notification asked to open before a window existed; handed to the next window that asks. */
  let pendingSelect: string | undefined;
  /** A `gooko://pair#...` link opened externally (including cold start); always confirmed in the UI before pairing. */
  let pendingPairLink: SafePairLink | undefined;
  /** True while voluntarily disconnecting & revoking self, so a 4403 close is never surfaced as an error. */
  let unpairing = false;
  /** Prevents overlapping pair / localConnect / unpair operations from racing on pairing.bin. */
  let pairingBusy = false;
  /** The window's language, for the notifications this process shows (their quiet hours and on/off are the controller's). */
  let language = textLanguage();
  /** The conversation on screen: the last one subscribed (as presence reports it, presence.ts). */
  const viewing = () => [...subscribedConversations].at(-1);
  const handoff = createHandoff({ app, paired: () => connection !== undefined, viewing, open: openConversation });
  const notifications = createNotificationController({
    app,
    Notification,
    nativeImage,
    presetDir: path.join(dirname, "avatars"),
    isFocused: () => Boolean(win && !win.isDestroyed() && win.isFocused()),
    viewing,
    onOpenConversation: openConversation,
  });

  function isLoopbackHost(host: string): boolean {
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  }

  /** Brings the window forward and returns it; when there is none it makes one and returns nothing (it is still loading). */
  function revealWindow(): BrowserWindow | undefined {
    if (!win || win.isDestroyed()) {
      if (windowsMayOpen) createWindow();
      return undefined;
    }
    if (win.isMinimized()) win.restore();
    if (showCreatedWindow) showCreatedWindow();
    else win.show();
    win.focus();
    return win;
  }

  /** Opened from outside the window: a notification, or a conversation handed off from the iPhone. */
  function openConversation(conversationId: string): void {
    pendingSelect = conversationId;
    const shown = revealWindow();
    if (shown) whenLoaded(shown, () => pendingSelect && toRenderer("gooko:select", pendingSelect));
  }

  const machineAccess = createMachineAccess({
    ipcMain,
    trusted,
    daemon: () => piEnvDaemon(app),
    isHere: () => place.isHere(),
    saved: () => windowState.get().machine,
    save: (machine) => windowState.remember({ machine }),
  });

  const onTheme = (theme: WindowState["theme"]) => windowState.get().theme !== theme && windowState.remember({ theme });
  const onLanguage = (value: unknown) => {
    language = setTextLanguage(value);
    appMenu.apply();
    if (windowState.get().language !== language) windowState.remember({ language });
  };

  function clearLocalCaches() {
    try {
      historyCache?.clearAll();
    } catch {}
    fileCache?.clearAll();
    try {
      fileCopies.clear();
    } catch {}
    destroyPinnedAgents();
  }

  function clearServerState() {
    hostInfo = undefined;
    selfInfo = undefined;
    place.paired(undefined);
    onlineDevices = [];
    conversations = [];
    projects = [];
    assistants = [];
    taskBoard = { tasks: [], suggestions: [] };
    drafts = {};
    draftsKnown = false;
    pendingSelect = undefined;
    conversationEpochs.clear();
    pendingHistoryEpochs.clear();
    pendingDraftSaves.clear();
    subscribedConversations.clear();
    handoff.sync();
    initialSubscribe.clearAll();
    droppedLiveWhileHidden = false;
    historyWrites.clear();
    notifications.showBadge(0);
  }

  const pendingDraftSaves = new Map<string, string>();
  const subscribedConversations = new Set<string>();
  const presenceTracker = createMainPresenceTracker(
    powerMonitor,
    () => win,
    subscribedConversations,
    notifications,
    () => connection,
    (state) => toRenderer("gooko:presence", state),
  );
  const initialSubscribe = createInitialSubscribeTracker(getHistoryCache);
  const historyWrites = createHistoryWriteQueue();
  let droppedLiveWhileHidden = false;

  function isWindowRenderActive() {
    return Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized());
  }

  function openPairLink(parsed: SafePairLink): void {
    pendingPairLink = parsed;
    const shown = revealWindow();
    if (shown) whenLoaded(shown, () => pendingPairLink && toRenderer("gooko:pairLink", pendingPairLink));
  }

  const pairingLinkFromArgv = (argv: readonly string[]): SafePairLink | undefined =>
    argv.map((arg) => parseSafePairingLink(arg)).find((link) => link !== undefined);

  function handleSecondInstance(argv: readonly string[]): void {
    const parsed = pairingLinkFromArgv(argv);
    if (parsed) openPairLink(parsed);
    else revealWindow();
  }

  function toRenderer<K extends keyof IpcEventMap>(channel: K, ...payload: IpcEventMap[K]): void {
    if (win && !win.isDestroyed() && !win.webContents.isCrashed()) sendIpcEvent(win.webContents, channel, ...payload);
  }

  const messageBatcher = createMessageBatcher<ServerMessage>({
    sendSingle: (message) => toRenderer("gooko:message", message),
    sendBatch: (messages) => toRenderer("gooko:messages", messages),
  });

  function resetWindowRendererState() {
    messageBatcher.clear();
    mediaOverlay.reset();
    if (status === "connected") {
      for (const conv of subscribedConversations) connection?.send({ t: "unsubscribe", conversation: conv });
    }
    subscribedConversations.clear();
    handoff.sync();
    initialSubscribe.clearAll();
    droppedLiveWhileHidden = false;
  }

  function setStatus(next: ConnectionStatus): void {
    if (unpairing && next !== "unpaired") return;
    if (next === "connected") {
      messageBatcher.flush();
    } else {
      messageBatcher.clear();
      subscribedConversations.clear();
      droppedLiveWhileHidden = false;
    }
    status = next;
    toRenderer("gooko:status", status, place.isHere());
  }

  function connect(pairing: Pairing): void {
    const prev = connection;
    connection = undefined;
    prev?.close();
    messageBatcher.clear();
    clearServerState();
    try {
      if (pairing.deviceId) getHistoryCache().bindDevice(pairing.deviceId);
    } catch {}
    connectionInfo = { deviceId: pairing.deviceId, urls: pairing.urls ?? [] };
    place.paired(pairing.fp);
    const conn = new Connection(pairing, {
      getInitialSubscribe: () => initialSubscribe.build(),
      getInitialState: () => presenceTracker.snapshot(),
      getLocalSecret: () => localSecretFor(pairing.fp),
    });
    connection = conn;
    machineAccess.paired({ deviceId: pairing.deviceId, fp: pairing.fp, token: pairing.token, urls: () => conn.candidateUrls });
    conn.on("status", (next) => {
      if (connection !== conn) return;
      if (next === "revoked" || next === "unauthorized" || next === "fingerprint") {
        connection = undefined;
        connectionInfo = undefined;
        machineAccess.paired(undefined);
        clearServerState();
        clearLocalCaches();
      } else if (next !== "connected") {
        initialSubscribe.resetPiggyback();
        presenceTracker.reset();
        selfInfo = undefined;
        onlineDevices = [];
      }
      setStatus(next);
    });
    const mirror = (message: Parameters<typeof mirrorHistoryMessage>[0]) =>
      mirrorHistoryMessage(message, { protocolVersion: PROTOCOL_VERSION, hostInfo, getHistoryCache, historyWrites, conversationEpochs, pendingHistoryEpochs });
    conn.on("message", (message) => {
      if (connection !== conn) return;
      if (message.t === "welcome") hostInfo = message.host;
      const otherVersion = hostInfo !== undefined && hostInfo.protocol !== PROTOCOL_VERSION;
      if (message.t === "welcome") {
        conn.mergeHostUrls(message.host);
        // What the host announced (another network, a mesh VPN, a public name) is kept for the app's next start.
        if (pairingStore.learn(pairing, conn.candidateUrls)) connectionInfo = { deviceId: pairing.deviceId, urls: conn.candidateUrls };
        selfInfo = message.self;
        place.said(message.self?.isLocal);
      }
      // Of a server of another version only who it is and its answers are read: its empty lists are not this person's.
      if (otherVersion) return void (["welcome", "response", "ack"].includes(message.t) && messageBatcher.push(message));
      if (message.t === "welcome") {
        initialSubscribe.reconcileAfterWelcome((conv) => conn.send({ t: "unsubscribe", conversation: conv }));
        machineAccess.reachable();
        onlineDevices = Array.isArray(message.onlineDevices) ? message.onlineDevices : [];
        drafts = message.drafts && typeof message.drafts === "object" ? { ...message.drafts } : {};
        draftsKnown = true;
        presenceTracker.sync(true);
        mirror(message);
      } else if (message.t === "draft") {
        drafts = applyDraftUpdate(drafts, message.conversation, message);
      } else if (message.t === "response" && typeof message.key === "string" && pendingDraftSaves.has(message.key)) {
        const conv = pendingDraftSaves.get(message.key);
        pendingDraftSaves.delete(message.key);
        const res: { applied?: unknown; text?: unknown; updatedAt?: unknown; files?: unknown; quote?: unknown } | null | undefined =
          typeof message.result === "object" ? message.result : undefined;
        if (!message.error && res?.applied) drafts = applyDraftUpdate(drafts, conv, res);
      } else if (message.t === "presence") {
        onlineDevices = Array.isArray(message.onlineDevices) ? message.onlineDevices : [];
      } else if (message.t === "snapshot" || message.t === "entry" || message.t === "entry_updated" || message.t === "history") {
        mirror(message);
      }
      if (message.t === "welcome" || message.t === "projects") projects = message.projects ?? [];
      if (message.t === "welcome" || message.t === "assistants") assistants = message.assistants ?? [];
      if (message.t === "welcome" || message.t === "tasks") {
        taskBoard = { tasks: message.tasks ?? [], suggestions: message.suggestions ?? [], taskCounts: message.taskCounts };
      }
      if (message.t === "welcome" || message.t === "conversations") conversations = message.conversations;
      if (message.t === "conversations_changed") conversations = withChanged(conversations, message.conversations);
      if (message.t === "welcome" || message.t === "badge") notifications.showBadge(message.badge ?? 0);
      if (message.t === "notify") {
        notifications.show(message.notification, { conversations, assistants });
        return;
      }
      // Skip forwarding high-frequency streaming `live` frames when the window is closed, hidden, or minimized.
      if (message.t === "live" && !isWindowRenderActive()) {
        droppedLiveWhileHidden = true;
        return;
      }
      messageBatcher.push(message);
    });
    // Move out of the pairing screen immediately once credentials are saved, before `welcome` arrives.
    setStatus("connecting");
    handoff.openAsked();
  }

  /** Only Gooko's own top-level page may call the bridge. */
  function trusted(event: IpcSenderEvent): boolean {
    const url = event.senderFrame?.url ?? "";
    return win !== null && event.sender === win.webContents && event.senderFrame === event.sender.mainFrame && isOwnPage(url);
  }
  /** One pairing at a time: kept once `redeem` has it, and connected with. */
  async function pairThrough(event: IpcSenderEvent, redeem: () => Promise<Pairing>): Promise<{ deviceId: string }> {
    if (!trusted(event)) throw new Error("untrusted sender");
    if (pairingBusy || unpairing) throw new Error("pairing in progress");
    pairingBusy = true;
    try {
      const pairing = await redeem();
      await pairingStore.save(pairing);
      pendingPairLink = undefined;
      connect(pairing);
      return { deviceId: pairing.deviceId };
    } finally {
      pairingBusy = false;
    }
  }
  const TRAFFIC_LIGHT_POS = { x: 18, y: 17 };
  const mediaOverlay = createMediaOverlayController({
    ipcMain,
    trusted,
    getWindow: () => win,
    isQuitting: () => quitting,
    trafficLightPosition: TRAFFIC_LIGHT_POS,
  });

  const onState = handleIpc(ipcMain, {
    "gooko:state": (event) => {
      if (!trusted(event)) return undefined;
      messageBatcher.flush();
      return {
        status,
        // Copies: what goes over IPC is the window's to change.
        conversations: [...conversations],
        projects: [...projects],
        assistants: [...assistants],
        tasks: [...taskBoard.tasks],
        suggestions: [...taskBoard.suggestions],
        taskCounts: taskBoard.taskCounts,
        drafts: draftsKnown ? drafts : undefined,
        connection: connectionInfo ? { ...connectionInfo, activeUrl: connection?.url } : undefined,
        host: hostInfo,
        self: selfInfo,
        isLocal: place.isHere(),
        onlineDevices: [...onlineDevices],
        select: pendingSelect,
        pairLink: pendingPairLink,
      };
    },
    "gooko:pair": (event, target) => pairThrough(event, () => pair(target, localDeviceName())),
  });
  const serverInstallChannels = registerServerInstallIpc({ ipcMain, app, trusted, inspectLocal, getWindow: () => win });
  const setupChannels = registerSetupIpc({ ipcMain, trusted, session, isLocalSession: place.isHere, chooseFolder: () => pickFolder(dialog, win) });
  const onLocalConnect = handleIpc(ipcMain, {
    "gooko:localConnect": (event) =>
      pairThrough(event, async () => {
        const cred = readLocalCredential();
        if (!cred) throw new Error("local_unavailable");
        return pairLocal(cred.port, cred.fp, cred.secret, localDeviceName());
      }),
    "gooko:unpair": async (event) => {
      if (!trusted(event)) throw new Error("untrusted sender");
      if (unpairing || pairingBusy) throw new Error("already unpairing");
      const activeConn = connection;
      const deviceId = connectionInfo?.deviceId ?? selfInfo?.deviceId;
      const wasConnected = status === "connected";
      unpairing = true;
      let outcome: RevokeOutcome = { kind: "offline" };
      try {
        if (wasConnected && activeConn && deviceId) outcome = await revokeDeviceOnServer(activeConn, deviceId);
        // One from before protocol 20 does not know the request: this device stays in its list, and the window says so.
        if (outcome.kind === "refused" && hostInfo?.protocol === PROTOCOL_VERSION) throw new Error(outcome.error);
        // Detach before closing so late events from the old socket can never revive or surface "revoked".
        connection = undefined;
        activeConn?.close();
        connectionInfo = undefined;
        machineAccess.paired(undefined);
        clearServerState();
        clearLocalCaches();
        pairingStore.clear();
        setStatus("unpaired");
        return { revokedOnServer: outcome.kind === "revoked", deviceId };
      } finally {
        unpairing = false;
      }
    },
    "gooko:findServers": (event) => (trusted(event) ? findServers() : Promise.resolve([])),
    "gooko:readPairingClipboard": async (event) => {
      if (!trusted(event)) return undefined;
      return parseSafePairingLink(await clipboard.readText());
    },
  });
  const onConsumePairLink = onIpc(ipcMain, {
    "gooko:consumePairLink": (event) => {
      if (trusted(event)) pendingPairLink = undefined;
    },
    "gooko:selected": (event, id) => {
      if (trusted(event) && id === pendingSelect) pendingSelect = undefined;
    },
  });
  const notificationChannels = notifications.registerIpc({
    ipcMain,
    trusted,
    rememberWindowState: windowState.remember,
    onNotificationsChanged: () => presenceTracker.sync(),
  });
  const fetchLinkPreview = createLinkPreviewFetcher((url, init) => net.fetch(url, init));

  const onLinkPreview = handleIpc(ipcMain, {
    "gooko:linkPreview": async (event, url) => {
      if (!trusted(event) || typeof url !== "string") return null;
      return fetchLinkPreview(url);
    },
  });
  const onSend = handleIpc(ipcMain, {
    "gooko:send": createOutgoingHandler({
      trusted,
      getConnection: () => connection,
      initialSubscribe,
      subscribedConversations,
      conversationEpochs,
      pendingHistoryEpochs,
      pendingDraftSaves,
      onSubscriptionsChanged: () => {
        presenceTracker.sync();
        handoff.sync();
      },
    }),
  });
  const historyChannels = registerHistoryCacheIpc({ ipcMain, trusted, getHistoryCache, flushHistoryCacheWrites: historyWrites.flush });
  const fileChannels = registerFileIpc({ ipcMain, trusted, getTarget: () => connection?.getHttpTarget(), onOnline: () => connection?.reconnectNow() });
  const osChannels = registerOsBridge({
    ipcMain,
    shell,
    trusted,
    isLocalSession: place.isHere,
    getActiveConnectionUrl: () => connection?.url ?? connectionInfo?.urls?.[0],
    getHostInfo: () => hostInfo,
    isLoopbackHost,
    thirdPartyNotices: () => (app.isPackaged ? path.join(process.resourcesPath, "THIRD_PARTY_NOTICES.txt") : undefined),
    getWindow: () => win ?? undefined,
    copies: fileCopies,
    macAppIcons: () => macAppIcons(nativeImage),
  });
  const { net: updateNet, takeHostProxy } = createUpdateNet({ app, session });
  const updater = createDesktopUpdater({
    app,
    ipcMain,
    net: updateNet,
    shell,
    trusted,
    refreshProxy: () => {
      const activeConn = connection;
      if (!activeConn || status !== "connected") return Promise.reject(new Error(say("notConnected")));
      return requestUpdateProxy(activeConn, takeHostProxy);
    },
    onStateChange: (next) => toRenderer("gooko:updateState", next),
    dismissedRelease: () => windowState.get().dismissedUpdate,
    rememberDismissedRelease: (dismissedUpdate) => windowState.remember({ dismissedUpdate }),
  });

  // The window the menu's Settings… shows: the one there is, brought forward, or a new one (still loading).
  const appMenu = createAppMenu({ Menu, app, shell, updater, language: () => language, showWindow: () => revealWindow() ?? win, toRenderer });

  function createWindow(): void {
    const bounds = resolveWindowBounds(windowState.get(), screen.getAllDisplays(), screen.getPrimaryDisplay()?.workArea);
    const startMaximized = Boolean(windowState.get().maximized);
    const currentWin = new BrowserWindow({
      width: bounds.width,
      height: bounds.height,
      ...(bounds.x !== undefined && bounds.y !== undefined ? { x: bounds.x, y: bounds.y } : {}),
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      show: false,
      // The traffic lights sit on the centerline of the 48px top row (sidebar head and page header).
      titleBarStyle: "hiddenInset",
      trafficLightPosition: TRAFFIC_LIGHT_POS,
      backgroundColor: nativeTheme.shouldUseDarkColors ? "#0e0e10" : "#f8f8f9",
      webPreferences: {
        preload: path.join(dirname, "preload.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webviewTag: false,
      },
    });
    win = currentWin;
    mediaOverlay.attach(currentWin);

    registerRendererRecovery(currentWin, {
      dialog,
      isQuitting: () => quitting,
      resetRendererState: resetWindowRendererState,
      revealWindow,
      getLanguage: () => language,
    });

    let shownOnce = false;
    let showFallbackTimer: NodeJS.Timeout | undefined;
    const revealOnce = () => {
      if (shownOnce || currentWin.isDestroyed()) return;
      shownOnce = true;
      showCreatedWindow = undefined;
      if (showFallbackTimer !== undefined) {
        clearTimeout(showFallbackTimer);
        showFallbackTimer = undefined;
      }
      if (startMaximized && !currentWin.isMaximized()) currentWin.maximize();
      currentWin.show();
    };
    showCreatedWindow = revealOnce;
    currentWin.once("ready-to-show", revealOnce);
    showFallbackTimer = setTimeout(revealOnce, 1500);
    showFallbackTimer.unref?.();

    const onGeometryChange = () => {
      if (win !== currentWin || currentWin.isDestroyed() || !shownOnce) return;
      windowState.frameChanged();
    };
    currentWin.on("resize", onGeometryChange);
    currentWin.on("move", onGeometryChange);
    currentWin.on("maximize", onGeometryChange);
    currentWin.on("unmaximize", onGeometryChange);
    currentWin.on("close", (event) => {
      if (win === currentWin && mediaOverlay.handleClose(currentWin, event)) return;
      if (win === currentWin && shownOnce) {
        windowState.frameChanged();
        windowState.flush();
      }
    });

    keepOnOwnPage(currentWin.webContents, isOwnPage, shell);
    const onWindowReveal = () => {
      if (win !== currentWin || currentWin.isDestroyed() || !droppedLiveWhileHidden) return;
      droppedLiveWhileHidden = false;
      if (status === "connected") {
        for (const conv of subscribedConversations) {
          connection?.send({ t: "subscribe", conversation: conv });
        }
      }
    };
    currentWin.on("show", onWindowReveal);
    currentWin.on("restore", onWindowReveal);
    presenceTracker.attachWindow(currentWin, (focused) => {
      if (focused) connection?.probeIfQuiet(15_000);
    });

    currentWin.on("closed", () => {
      if (showFallbackTimer !== undefined) {
        clearTimeout(showFallbackTimer);
        showFallbackTimer = undefined;
      }
      if (win === currentWin) {
        resetWindowRendererState();
        showCreatedWindow = undefined;
        win = null;
        presenceTracker.sync();
      }
    });
    currentWin.loadURL(pageUrl);
  }

  function start(): void {
    errorLog.watch();
    blockWebviewAttachment(app);
    // Register before app.whenReady() so macOS cold-start `gooko://` launches are captured.
    app.on("open-url", (event, url) => {
      event.preventDefault();
      const parsed = parseSafePairingLink(url);
      if (parsed) openPairLink(parsed);
    });
    pendingPairLink = pairingLinkFromArgv(process.argv.slice(1));

    app.whenReady().then(async () => {
      registerFileProtocol(protocol, fetchFile);
      servePage(protocol, dirname);
      installPermissionPolicy(session.defaultSession, (contents, url) => Boolean(contents && contents === win?.webContents && isOwnPage(url)));
      const kept = windowState.load();
      if (kept.theme) nativeTheme.themeSource = kept.theme;
      if (kept.language) language = setTextLanguage(kept.language);
      notifications.restore(kept);
      appMenu.apply();
      // Decrypt pairing.bin in parallel with BrowserWindow + renderer startup so TLS handshake overlaps first paint.
      const pairingPromise = pairingStore.load();
      if (oldPageUrl && !kept.pageStorageMoved) {
        const moved = await movePageStorage({ WebContentsView, session: session.defaultSession, from: oldPageUrl, to: pageUrl });
        if (moved) windowState.remember({ pageStorageMoved: true });
      }
      refuseFileAddresses(session.defaultSession);
      windowsMayOpen = true;
      createWindow();
      powerMonitor.on("resume", () => connection?.reconnectNow());
      presenceTracker.start();
      stopNetworkWatcher = startNetworkWatcher(() => connection?.reconnectNow());
      app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
      // This app may carry a newer server than the one it installed (it just updated itself): that server updates.
      watchServerUpdates(app, powerMonitor);
      const pairing = await pairingPromise;
      if (!connection && !pairingBusy && !unpairing) pairing ? connect(pairing) : setStatus("unpaired");
    });
    app.on("before-quit", () => {
      quitting = true;
      presenceTracker.stop();
      stopNetworkWatcher?.();
      windowState.flush();
      historyWrites.flush();
      messageBatcher.clear();
      connection?.close();
      machineAccess.stop();
      destroyPinnedAgents();
      historyCache?.close();
    });
    app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());
  }

  // Every channel the preload calls has its handler: a missing one does not compile.
  requireEveryChannel([
    ...onState,
    ...onLocalConnect,
    ...onConsumePairLink,
    ...registerWindowIpc({ ipcMain, trusted, app, nativeTheme, window: () => win, revealWindow, onTheme, onLanguage }),
    ...onLinkPreview,
    ...errorLog.registerIpc({ ipcMain, trusted }),
    ...registerPresenceIpc({ ipcMain, trusted, presence: presenceTracker }),
    ...onSend,
    ...serverInstallChannels,
    ...setupChannels,
    ...registerSystemClockIpc({ ipcMain, trusted, app, systemPreferences }),
    ...notificationChannels,
    ...historyChannels,
    ...fileChannels,
    ...osChannels,
    ...machineAccess.channels,
    ...mediaOverlay.ipcChannels,
    ...updater.ipcChannels,
  ]);

  return {
    createWindow,
    connect,
    /** Starts the app, unless another instance already holds the lock (that one is told of this launch instead). */
    launch: () => {
      if (acquireSingleInstance(app, handleSecondInstance)) start();
    },
  };
}
