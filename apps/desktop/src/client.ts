// The renderer's view of the Gooko server: snapshot + numbered updates per conversation (src/protocol.ts). A gap in
// `seq` or a new `epoch` asks for a fresh snapshot. The connection itself (TLS pinning, device token, reconnects) is
// in Electron's main process; the renderer talks to it through window.gooko (electron/preload.ts).

import type { FoundServer } from "../../../src/pairing-beacon.ts";
import type {
  AssistantInfo,
  BackgroundJobInfo,
  ClientMessage,
  ClientSelfInfo,
  Command,
  ConversationInfo,
  DraftRecord,
  FileInputSpec,
  FileObject,
  HistoryAroundResponse,
  HostInfo,
  LiveDraft,
  MessageQuote,
  OnlineDeviceInfo,
  ProjectInfo,
  QueuedMessage,
  RequestMethod,
  SearchResponse,
  SecretScope,
  SecretsSnapshot,
  ServerMessage,
  SuggestionInfo,
  TaskCounts,
  TaskInfo,
  UploadLimits,
} from "../../../src/protocol.ts";
import { withChanged } from "../../../src/shared/changed-rows.ts";
import { runningParts } from "../../../src/shared/draft-parts.ts";
import { requestFrame } from "../../../src/shared/request-frame.ts";
import type { RequestArgs, RpcParams, RpcResult, VariedMethod, VariedResult } from "../../../src/shared/rpc-contracts.ts";
import type { SystemSettingsPane } from "../electron/ipc-contract.ts";
import type { MacAppIcons } from "../electron/mac-app-icons.ts";
import type { OpenInAppInfo, OpenInAppKey } from "../electron/open-in-apps.ts";
import { NO_LIMITS } from "./attachments.ts";
import type { Bridge } from "./clientBridge.ts";
import { EarlierPages } from "./clientEarlier.ts";
import { reduceClientLiveEvent } from "./clientLive.ts";
import { offlineSearch } from "./clientOfflineSearch.ts";
import type {
  CommandResult,
  ConnectionInfo,
  ConnectionStatus,
  ConversationView,
  LocalInstallStep,
  LocalServerStatus,
  PairByCode,
  SafePairLink,
  SearchRequestParams,
  UnpairResult,
} from "./clientTypes.ts";
import { type Attempt, whileRestarting } from "./commandRetry.ts";
import { fileBridge } from "./files/fileBridge.ts";
import { type UploadOptions, uploadFileViaBridge } from "./files/resolver.ts";
import { applyEntryUpdateToView, coversSeq, mergeSnapshotEntries } from "./historyMerge.ts";
import { language, t } from "./i18n.ts";
import { conversationsFromOlderServer, entriesFromOlderServer, fromOlderServer, taskBoardFromOlderServer } from "./olderServer.ts";

export { useClient, useConversationView } from "./clientHooks.ts";
export * from "./clientTypes.ts";

type Listener = () => void;

const NO_TASKS: TaskCounts = { waiting: 0, news: 0 };

const EMPTY_DRAFT: LiveDraft = { parts: [] };
/** What the model wrote of the draft so far (its thoughts and text), without the running tools. */
const writtenParts = (draft: LiveDraft): LiveDraft["parts"] => draft.parts.filter((part) => part.type !== "tool_call");
const EMPTY: ConversationView = {
  loaded: false,
  entries: [],
  total: 0,
  state: { running: false, streaming: false },
  draft: EMPTY_DRAFT,
  unsent: [],
  loadingHistory: false,
};

const MAX_CACHED_VIEWS = 15;
export class GookoClient {
  readonly #bridge?: Bridge;
  /** What this Mac can do with a file: Quick Look, and other apps. */
  readonly files = fileBridge(window.gooko);
  #listeners = new Set<Listener>();
  #viewListeners = new Map<string, Set<Listener>>();
  #dirtyViews = new Set<string>();
  #rafId: number | undefined;
  #subscribed = new Set<string>();
  /** Followed only to load ahead of being opened (`prefetch`), until its snapshot comes. */
  #prefetching = new Set<string>();
  #awaitingSnapshot = new Set<string>();
  /** Every request for older history, kept until it is answered or the history it was for changes (clientEarlier.ts). */
  readonly #earlier: EarlierPages;
  #cursor = new Map<string, { epoch: number; seq: number }>();
  #draftClearTimers = new Map<string, ReturnType<typeof setTimeout>>();
  #liveFields = new Set<"conversations" | "projects" | "assistants" | "tasks" | "host" | "self" | "onlineDevices" | "drafts">();
  #anchorGen = new Map<string, number>();
  #pendingDrafts?: Readonly<Record<string, DraftRecord>>;
  #receivedLiveStatus = false;
  #disposed = false;
  #unsubs: (() => void)[] = [];
  #pending = new Map<string, (result: Attempt) => void>();
  views = new Map<string, ConversationView>();
  conversations: readonly ConversationInfo[] = [];
  projects: readonly ProjectInfo[] = [];
  assistants: readonly AssistantInfo[] = [];
  tasks: readonly TaskInfo[] = [];
  suggestions: readonly SuggestionInfo[] = [];
  taskCounts: TaskCounts = NO_TASKS;
  connection?: ConnectionInfo;
  /** The server paired with is this computer's own: the main process says (`createServerPlace`), connected or not. */
  isLocal = false;
  hostInfo?: HostInfo;
  selfInfo?: ClientSelfInfo;
  onlineDevices: readonly OnlineDeviceInfo[] = [];
  pendingSelect?: string;
  pendingPairLink?: SafePairLink;
  /** Set while `localConnect` runs: a pairing link must not open a second way in beside it. */
  #whileLocal?: { pairLink?: SafePairLink };
  #onDrafts?: (drafts: Readonly<Record<string, DraftRecord>>) => void;
  #onDraft?: (msg: { conversation: string; text: string; updatedAt: number; files?: readonly FileObject[]; quote?: MessageQuote }) => void;
  #exitingAnchor = new Set<string>();
  #requests = new Map<string, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  status: ConnectionStatus = "connecting";
  error = "";

  setDraftHandlers(
    onDrafts?: (drafts: Readonly<Record<string, DraftRecord>>) => void,
    onDraft?: (msg: { conversation: string; text: string; updatedAt: number; files?: readonly FileObject[]; quote?: MessageQuote }) => void,
  ): void {
    this.#onDrafts = onDrafts;
    this.#onDraft = onDraft;
    if (onDrafts && this.#pendingDrafts) {
      const pending = this.#pendingDrafts;
      this.#pendingDrafts = undefined;
      onDrafts(pending);
    }
  }

  constructor() {
    this.#bridge = window.gooko;
    const cacheLoadOlder = this.#bridge?.cacheLoadOlder;
    this.#earlier = new EarlierPages({
      view: (id) => this.view(id),
      update: (id, change) => this.#update(id, change),
      canAskHost: (id) => this.#subscribed.has(id) && this.status === "connected" && !this.#awaitingSnapshot.has(id),
      ...(cacheLoadOlder
        ? { readCache: (id: string, epoch: number, beforeSeq: number, limit: number) => cacheLoadOlder.call(this.#bridge, id, epoch, beforeSeq, limit) }
        : {}),
      askHost: (id, beforeSeq, limit) => this.#send({ t: "history", conversation: id, beforeSeq, limit }),
    });
    if (!this.#bridge) {
      this.status = "no-bridge";
      return;
    }
    const since = (id: string) => this.conversations.find((c) => c.id === id)?.runStartedAt ?? this.view(id).state.turnStartedAt;
    this.#unsubs.push(
      this.#bridge.onMessage((message) => {
        this.#on(fromOlderServer(message, since));
      }),
    );
    const unsubMessages = this.#bridge.onMessages?.((messages) => {
      for (const message of messages) this.#on(fromOlderServer(message, since));
    });
    if (unsubMessages) this.#unsubs.push(unsubMessages);
    this.#unsubs.push(
      this.#bridge.onStatus((status, isLocal) => {
        this.#receivedLiveStatus = true;
        this.isLocal = isLocal;
        this.#setStatus(status);
      }),
    );
    const unsubSelect = this.#bridge.onSelect?.((id) => {
      this.pendingSelect = id;
      this.#emit();
    });
    if (unsubSelect) this.#unsubs.push(unsubSelect);
    const unsubPairLink = this.#bridge.onPairLink?.((payload) => {
      if (this.#whileLocal) this.#whileLocal.pairLink = payload;
      else this.pendingPairLink = payload;
      this.#emit();
    });
    if (unsubPairLink) this.#unsubs.push(unsubPairLink);
    // The window may open (or reload) after the connection is up: take the current state now,
    // without overwriting fresher live events that arrived before this async IPC resolved.
    void this.#bridge.state().then((state) => {
      if (this.#disposed || !state) return;
      const terminal =
        this.#receivedLiveStatus &&
        (this.status === "unpaired" || this.status === "revoked" || this.status === "unauthorized" || this.status === "fingerprint");
      if (!terminal) {
        if (!this.#liveFields.has("conversations")) this.conversations = conversationsFromOlderServer(state.conversations);
        if (!this.#liveFields.has("projects")) this.projects = state.projects ?? [];
        if (!this.#liveFields.has("assistants")) this.assistants = state.assistants ?? [];
        if (!this.#liveFields.has("tasks")) this.#setTasks(taskBoardFromOlderServer(state));
        if (!this.#liveFields.has("host")) this.hostInfo = state.host;
        if (!this.#liveFields.has("self")) this.selfInfo = state.self;
        if (!this.#liveFields.has("onlineDevices")) this.onlineDevices = state.onlineDevices ?? [];
        if (!this.#liveFields.has("drafts") && state.drafts) {
          if (this.#onDrafts) this.#onDrafts(state.drafts);
          else this.#pendingDrafts = state.drafts;
        }
        this.connection = state.connection;
      }
      if (state.select && !this.pendingSelect) this.pendingSelect = state.select;
      if (state.pairLink && !this.pendingPairLink) this.pendingPairLink = state.pairLink;
      if (!this.#receivedLiveStatus) {
        this.isLocal = state.isLocal;
        this.#setStatus(state.status);
      } else this.#emit();
    });
  }

  get hasFileProtocol(): boolean {
    return Boolean(this.#bridge?.hasFileProtocol?.());
  }

  /** What the server takes as attachments. */
  get uploadLimits(): UploadLimits {
    return this.hostInfo?.uploads ?? NO_LIMITS;
  }

  get serverHost(): string | undefined {
    const raw = this.connection?.activeUrl ?? this.connection?.urls[0];
    if (raw) {
      try {
        const host = new URL(raw).hostname;
        if (host) return host;
      } catch {}
    }
    return this.hostInfo?.name || this.hostInfo?.lanAddresses?.[0];
  }

  onChange(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Subscribes only to updates for one conversation view (isolated from global store churn and RAF-coalesced for streaming). */
  onViewChange(id: string, listener: Listener): () => void {
    let set = this.#viewListeners.get(id);
    if (!set) {
      set = new Set();
      this.#viewListeners.set(id, set);
    }
    set.add(listener);
    return () => {
      const current = this.#viewListeners.get(id);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.#viewListeners.delete(id);
    };
  }

  view(id: string): ConversationView {
    return this.views.get(id) ?? EMPTY;
  }

  consumeSelect(): void {
    const id = this.pendingSelect;
    if (!id) return;
    this.pendingSelect = undefined;
    this.#bridge?.selected?.(id);
    this.#emit();
  }

  async pair(target: string | PairByCode): Promise<void> {
    if (!this.#bridge) throw new Error("not running in the Gooko desktop app");
    await this.#bridge.pair(target);
    this.pendingPairLink = undefined;
    this.#emit();
  }

  async findServers(): Promise<readonly FoundServer[]> {
    return (await this.#bridge?.findServers?.()) ?? [];
  }

  async localStatus(): Promise<LocalServerStatus | undefined> {
    return this.#bridge?.localStatus?.();
  }

  /** `prepare` comes first, such as setting the server up. A pairing link opened during either waits until both are over. */
  async localConnect(prepare?: () => Promise<void>): Promise<void> {
    if (!this.#bridge?.localConnect) throw new Error("not running in the Gooko desktop app");
    const during: { pairLink?: SafePairLink } = {};
    this.#whileLocal = during;
    try {
      await prepare?.();
      await this.#bridge.localConnect();
      this.pendingPairLink = undefined;
    } finally {
      // It is opened now, or its person told that this app has a server already.
      this.pendingPairLink = during.pairLink ?? this.pendingPairLink;
      this.#whileLocal = undefined;
      this.#emit();
    }
  }

  /** Sets up the server inside the app as this Mac's background service and waits until it answers. */
  async localInstall(onStep?: (step: LocalInstallStep) => void): Promise<void> {
    if (!this.#bridge?.localInstall) throw new Error("not running in the Gooko desktop app");
    const off = onStep ? this.#bridge.onLocalInstallProgress?.(onStep) : undefined;
    try {
      await this.#bridge.localInstall();
    } finally {
      off?.();
    }
  }

  async systemProxy(): Promise<string | undefined> {
    return this.#bridge?.systemProxy?.();
  }

  async installCommandLineTools(): Promise<void> {
    await this.#bridge?.installCommandLineTools?.();
  }

  /** Stops and removes this Mac's server set up by the app; its data stays. */
  async localUninstall(): Promise<void> {
    if (!this.#bridge?.localUninstall) throw new Error("not running in the Gooko desktop app");
    await this.#bridge.localUninstall();
  }

  async unpair(): Promise<UnpairResult> {
    if (!this.#bridge?.unpair) throw new Error("not running in the Gooko desktop app");
    return this.#bridge.unpair();
  }

  async openScreenSharing(): Promise<boolean> {
    return (await this.#bridge?.openScreenSharing?.()) ?? false;
  }

  async openSystemSettings(pane: SystemSettingsPane): Promise<boolean> {
    return (await this.#bridge?.openSystemSettings?.(pane)) ?? false;
  }

  async openLocalPath(path: string): Promise<boolean> {
    return (await this.#bridge?.openLocalPath?.(path)) ?? false;
  }

  async revealInFinder(path: string): Promise<boolean> {
    return (await this.#bridge?.revealInFinder?.(path)) ?? false;
  }

  /** A folder chosen in Finder; undefined when cancelled or when the server is on another Mac. */
  async pickDirectory(): Promise<string | undefined> {
    return await this.#bridge?.pickDirectory?.();
  }

  async openInApp(path: string, app: OpenInAppKey): Promise<boolean> {
    return (await this.#bridge?.openInApp?.(path, app)) ?? false;
  }

  /** The apps of the "Open in" menu this Mac has; the main process asks Launch Services at most every 30 s. */
  async openInApps(): Promise<OpenInAppInfo[]> {
    return (await this.#bridge?.openInApps?.()) ?? [];
  }

  async macAppIcons(): Promise<MacAppIcons> {
    return (await this.#bridge?.macAppIcons?.()) ?? {};
  }

  /** Whether the person's agents may work on this computer; `on` changes it. Null where they cannot. */
  async machineAccess(on?: boolean): Promise<boolean | null> {
    return (await this.#bridge?.machineAccess?.(on)) ?? null;
  }

  /** Uploads a File over pinned-TLS binary HTTPS (`POST /v1/files`). */
  uploadFile(conversation: string, file: File, options?: UploadOptions): Promise<FileObject> {
    return uploadFileViaBridge(this.#bridge, conversation, file, options);
  }

  async readPairingClipboard(): Promise<SafePairLink | undefined> {
    return this.#bridge?.readPairingClipboard?.();
  }

  consumePairLink(): void {
    this.pendingPairLink = undefined;
    this.#bridge?.consumePairLink?.();
    this.#emit();
  }

  /** Follows a conversation while it is open; the returned function stops (its cached view stays). */
  subscribe(id: string): () => void {
    this.#subscribed.add(id);
    // Opened while a prefetch's snapshot is on the way: subscribe as open (the app shell tracks what is), keep it.
    this.#prefetching.delete(id);
    this.#follow(id);
    // The conversation asks for older history as it mounts, before the app shell follows it: that waited for this.
    this.#earlier.advance(id);
    return () => {
      this.#subscribed.delete(id);
      this.#awaitingSnapshot.delete(id);
      this.#earlier.drop(id);
      this.#cursor.delete(id);
      // A search hit it was opened at, still on the way, is not gone to the next time it is opened.
      this.#anchorGen.set(id, (this.#anchorGen.get(id) ?? 0) + 1);
      // Offline too: the app shell drops it from what its reconnect subscribes to (nothing goes out then).
      void this.#send({ t: "unsubscribe", conversation: id }).catch(() => undefined);
    };
  }

  /** Loads a conversation the pointer rests on in the sidebar, so it opens with its messages; let go at its snapshot. */
  prefetch(id: string): void {
    if (this.#disposed || this.#subscribed.has(id) || this.#prefetching.has(id) || this.view(id).loaded) return;
    if (this.status === "connected") this.#prefetching.add(id);
    this.#follow(id, true);
  }

  #follow(id: string, prefetch = false): void {
    if (!this.view(id).loaded && this.#bridge?.cacheLoadLatest) {
      void this.#bridge
        .cacheLoadLatest(id, 100)
        .then((slice) => {
          if (this.#disposed || !slice || slice.entries.length === 0) return;
          // Never overwrite a live snapshot that already arrived while reading disk cache.
          if (this.view(id).loaded) return;
          this.#update(id, () => ({
            loaded: true,
            epoch: slice.epoch,
            ...(typeof slice.mediaRev === "number" ? { mediaRev: slice.mediaRev } : {}),
            fromCache: true,
            entries: [...slice.entries],
            total: Math.max(slice.total, slice.entries[slice.entries.length - 1]?.seq ?? slice.entries.length),
            state: { running: false, streaming: false },
            draft: EMPTY_DRAFT,
            unsent: [],
            loadingHistory: false,
          }));
        })
        .catch(() => undefined);
    }
    if (this.status === "connected") this.#sendSubscribe(id, false, prefetch);
  }

  /** `prefetch`: the app shell forwards it without counting the conversation as open (presence, reconnect). */
  #sendSubscribe(id: string, forceFull = false, prefetch = false): void {
    this.#awaitingSnapshot.add(id);
    let since: { seq: number; entryId: string; mediaRev?: number } | undefined;
    if (!forceFull && !this.#exitingAnchor.has(id)) {
      const view = this.view(id);
      if (view.loaded && !view.anchorHasNewer && view.entries.length > 0) {
        const last = view.entries[view.entries.length - 1];
        if (last && last.seq > 0 && last.id) {
          since = {
            seq: last.seq,
            entryId: last.id,
            ...(typeof view.mediaRev === "number" ? { mediaRev: view.mediaRev } : {}),
          };
        }
      }
    }
    const message: ClientMessage & { prefetch?: true } = since ? { t: "subscribe", conversation: id, since } : { t: "subscribe", conversation: id };
    if (prefetch) message.prefetch = true;
    const failed = () => {
      this.#awaitingSnapshot.delete(id);
      if (prefetch) this.#prefetching.delete(id);
      this.#earlier.advance(id);
    };
    void this.#send(message).then((sent) => !sent && failed(), failed);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const unsub of this.#unsubs) unsub();
    this.#unsubs = [];
    if (this.#rafId !== undefined) {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = undefined;
    }
    this.#dirtyViews.clear();
    this.#earlier.dispose();
    for (const timer of this.#draftClearTimers.values()) clearTimeout(timer);
    this.#draftClearTimers.clear();
    for (const request of [...this.#requests.values()]) request.reject(new Error(t("error.disconnected")));
    this.#requests.clear();
    for (const [key, resolve] of [...this.#pending]) {
      this.#pending.delete(key);
      resolve({ status: "unknown", error: t("error.disconnected") });
    }
    this.#listeners.clear();
    this.#viewListeners.clear();
  }

  /**
   * Sends a command and resolves with Gooko's answer, so a caller keeps its draft until it was accepted. Pass the key of
   * an attempt whose answer was lost (`unknown`) to retry it: Gooko answers `duplicate` instead of running it twice.
   */
  async command(conversation: string, command: Command, key: string = crypto.randomUUID()): Promise<CommandResult & { key: string }> {
    return { ...(await whileRestarting(() => this.#attempt(conversation, command, key))), key };
  }

  #attempt(conversation: string, command: Command, key: string): Promise<Attempt> {
    return new Promise((resolve) => {
      let settled = false;
      // The hand-off can take minutes (Pi resuming, compacting first), not forever.
      const timer = setTimeout(() => done({ status: "unknown", error: t("error.noAnswer") }), 16 * 60_000);
      const done = (result: Attempt) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.#pending.get(key) === done) this.#pending.delete(key);
        resolve(result);
      };
      const existing = this.#pending.get(key);
      if (existing) existing({ status: "unknown", error: t("error.noAnswer") });
      this.#pending.set(key, done);
      void this.#send({ t: "command", key, conversation, command, language: language() })
        .then((sent) => !sent && done({ status: "unsent", error: t("error.notConnected") }))
        .catch(() => done({ status: "unsent", error: t("error.notConnected") }));
    });
  }

  /** The unread mark goes here at once; the host's next list says the same. */
  markRead(conversation: string): void {
    if (this.conversations.some((c) => c.id === conversation && c.unread)) {
      this.conversations = this.conversations.map((c) => (c.id === conversation ? { ...c, unread: false } : c));
      this.#emit();
    }
    void this.request("mark_read", { conversation }).catch(() => undefined);
  }

  /** Also said at once where the server's lists do not reach: a finished task that is open here. */
  async renameTask(conversation: string, title: string): Promise<void> {
    await this.request("rename_session", { conversation, title });
    this.#update(conversation, (view) => (view.info ? { ...view, info: { ...view.info, title } } : view));
  }

  /** These unsent messages (`id`s in the view's `unsent`) are back in a composer here, or not wanted any more. */
  dismissUnsent(conversation: string, keys: readonly string[]): void {
    this.#update(conversation, (view) => ({ ...view, unsent: view.unsent.filter((message) => !keys.includes(message.id)) }));
    void this.request("dismiss_interrupted", { conversation, keys }).catch(() => undefined);
  }

  async listJobs(conversation: string): Promise<readonly BackgroundJobInfo[]> {
    const res = await this.request("list_jobs", { conversation });
    return res.jobs ?? [];
  }

  async stopJob(conversation: string, jobId: string): Promise<readonly BackgroundJobInfo[]> {
    const res = await this.request("stop_job", { conversation, jobId });
    return res.jobs ?? [];
  }

  listSecrets(conversation?: string): Promise<SecretsSnapshot> {
    return this.request("list_secrets", conversation ? { conversation } : {});
  }

  submitSecret(input: {
    readonly conversation?: string;
    readonly requestId?: string;
    readonly name: string;
    readonly value?: string;
    readonly useExisting?: boolean;
    readonly scope: SecretScope;
    readonly label?: string;
    readonly note?: string;
    readonly notifyAgent?: boolean;
  }): Promise<{ readonly ok: true; readonly name: string; readonly scope: SecretScope; readonly snapshot: SecretsSnapshot }> {
    return this.request("submit_secret", {
      ...(input.conversation ? { conversation: input.conversation } : {}),
      ...(input.requestId ? { requestId: input.requestId } : {}),
      name: input.name,
      ...(input.value !== undefined ? { value: input.value } : {}),
      ...(input.useExisting ? { useExisting: true } : {}),
      scope: input.scope,
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
      ...(input.notifyAgent !== undefined ? { notifyAgent: input.notifyAgent } : {}),
    });
  }

  cancelSecretRequest(conversation: string, requestId?: string, notifyAgent = true): Promise<{ readonly ok: true; readonly cancelled: boolean }> {
    return this.request("cancel_secret_request", {
      conversation,
      ...(requestId ? { requestId } : {}),
      notifyAgent,
    });
  }

  deleteSecret(
    name: string,
    scope: "permanent" | "temporary" = "permanent",
    conversation?: string,
  ): Promise<{ readonly ok: true; readonly snapshot: SecretsSnapshot }> {
    return this.request("delete_secret", { name, scope, ...(conversation ? { conversation } : {}) });
  }

  revokeConversationSecrets(
    conversation?: string,
    name?: string,
    scope?: "temporary" | "all",
  ): Promise<{ readonly ok: true; readonly revoked: number; readonly snapshot: SecretsSnapshot }> {
    return this.request("revoke_conversation_secrets", {
      ...(conversation ? { conversation } : {}),
      ...(name ? { name } : {}),
      ...(scope ? { scope } : {}),
    });
  }

  /**
   * A non-streaming request (src/protocol.ts RequestMethod). Fails on the server's error, a disconnect or after
   * `timeoutMs` (default 60 s; then the outcome is unknown).
   */
  request<M extends VariedMethod, P extends RpcParams<M>>(method: M, params: P, key?: string, timeoutMs?: number): Promise<VariedResult<M, P>>;
  request<M extends RequestMethod>(method: M, ...args: RequestArgs<M>): Promise<RpcResult<M>>;
  request<M extends RequestMethod>(method: M, ...[params = {}, key = crypto.randomUUID(), timeoutMs = 60_000]: RequestArgs<M>): Promise<RpcResult<M>> {
    return new Promise<RpcResult<M>>((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error(t("error.noAnswer"))), timeoutMs);
      let entry!: { resolve: (result: unknown) => void; reject: (error: Error) => void };
      const done = () => {
        clearTimeout(timer);
        if (this.#requests.get(key) === entry) this.#requests.delete(key);
      };
      const fail = (error: Error) => {
        done();
        reject(error);
      };
      const succeed = (result: unknown) => {
        done();
        resolve(result as RpcResult<M>);
      };
      entry = { resolve: succeed, reject: fail };
      const existing = this.#requests.get(key);
      if (existing) existing.reject(new Error(t("error.noAnswer")));
      this.#requests.set(key, entry);
      void this.#send(requestFrame(key, method, params, language()))
        .then((sent) => !sent && fail(new Error(t("error.notConnected"))))
        .catch(() => fail(new Error(t("error.notConnected"))));
    });
  }

  /** Full-text & structured entity search via server FTS5, with automatic local SQLite cache fallback when offline. */
  async search(params: SearchRequestParams): Promise<SearchResponse & { readonly offline?: boolean }> {
    if (this.status === "connected") {
      try {
        return await this.request("search", { ...params }, undefined, 10_000);
      } catch {
        // Fall through to local offline search when the connection drops mid-request.
      }
    }
    // The cache knows no projects, only conversations.
    const known = params.project ? this.conversations.filter((c) => c.project === params.project) : this.conversations;
    const oneConversation = params.scope === "conversation" && params.conversationId ? [params.conversationId] : undefined;
    const wantMessages = !params.kinds || params.kinds.includes("message");
    const local = wantMessages
      ? await this.#bridge?.cacheSearch?.(params.query, {
          conversationIds: oneConversation ?? (params.project ? known.map((c) => c.id) : undefined),
          limit: params.limit,
        })
      : undefined;
    return offlineSearch(params, known, local);
  }

  async loadHistoryAround(id: string, seq: number, before = 35, after = 35): Promise<HistoryAroundResponse | undefined> {
    if (this.status !== "connected") return undefined;
    const gen = (this.#anchorGen.get(id) ?? 0) + 1;
    this.#anchorGen.set(id, gen);
    this.#exitingAnchor.delete(id);
    const res = await this.request("history_around", { conversation: id, seq, before, after }, undefined, 15_000);
    if (this.#disposed || this.#anchorGen.get(id) !== gen) return undefined;
    // A conversation opened at a hit asks for this page and for its snapshot at once, and either may come first. A
    // snapshot (or the local cache) that already has the hit stays: it is being gone to there.
    if (coversSeq(this.view(id).entries, seq)) return res;
    this.#earlier.drop(id);
    this.#update(id, (view) => ({
      ...view,
      loaded: true,
      epoch: this.#cursor.get(id)?.epoch ?? res.epoch,
      fromCache: false,
      anchorHasNewer: res.hasNewer,
      entries: [...entriesFromOlderServer(res.entries)],
      total: res.total,
      loadingHistory: false,
    }));
    return res;
  }

  exitAnchorMode(id: string): void {
    const view = this.view(id);
    if (!view.anchorHasNewer || this.status !== "connected") return;
    this.#anchorGen.set(id, (this.#anchorGen.get(id) ?? 0) + 1);
    if (this.#subscribed.has(id)) {
      this.#exitingAnchor.add(id);
      this.#cursor.delete(id);
      this.#sendSubscribe(id);
    } else {
      void this.loadHistoryAround(id, 0, 60, 0).catch(() => undefined);
    }
  }

  /**
   * Asks for the page of history above what is loaded. Safe to ask again and at any time: kept until it is answered,
   * and ended when the loaded history changes underneath it, which the asker sees and asks again for.
   */
  loadEarlier(id: string): void {
    this.#earlier.ask(id);
  }

  #clearDraftTimer(id: string): void {
    const timer = this.#draftClearTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.#draftClearTimers.delete(id);
    }
  }

  showError(message: string): void {
    this.#fail(message);
  }

  dismissError(): void {
    this.error = "";
    this.#emit();
  }

  /** Mutates a conversation's queued messages (delete, in-place order-preserving edit, promote to steer, reorder, or clear all). */
  updateQueue(
    conversation: string,
    mutation:
      | { readonly action: "delete"; readonly itemId: string }
      | { readonly action: "steer_now"; readonly itemId: string }
      | { readonly action: "reorder"; readonly itemIds: readonly string[] }
      | { readonly action: "edit"; readonly itemId: string; readonly text: string; readonly fileIds?: readonly FileInputSpec[] }
      | { readonly action: "clear_all"; readonly keepSteer?: boolean },
  ): Promise<{ readonly ok: true; readonly alreadySent: boolean; readonly queue: readonly QueuedMessage[]; readonly removed?: readonly QueuedMessage[] }> {
    return this.request("update_queue", { conversation, ...mutation });
  }

  /** One that is open and leaves the list (its folder was put away, its assistant removed) keeps saying what it was. */
  #setTasks(board: { readonly tasks?: readonly TaskInfo[]; readonly suggestions?: readonly SuggestionInfo[]; readonly taskCounts?: TaskCounts }): void {
    this.tasks = board.tasks ?? [];
    this.suggestions = board.suggestions ?? [];
    this.taskCounts = board.taskCounts ?? NO_TASKS;
  }

  #setConversations(next: readonly ConversationInfo[]): void {
    const listed = new Set(next.map((c) => c.id));
    for (const was of this.conversations) {
      if (!listed.has(was.id) && this.#subscribed.has(was.id))
        this.#update(was.id, (view) => ({ ...view, info: { ...was, setup: "archived", running: false } }));
    }
    this.conversations = [...next];
  }

  #emit(): void {
    for (const listener of this.#listeners) listener();
  }

  #emitView(id: string): void {
    const set = this.#viewListeners.get(id);
    if (set) {
      for (const listener of set) listener();
    }
  }

  #flushDirtyViews(): void {
    if (this.#rafId !== undefined) {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = undefined;
    }
    if (this.#dirtyViews.size === 0) return;
    const dirty = [...this.#dirtyViews];
    this.#dirtyViews.clear();
    for (const id of dirty) this.#emitView(id);
  }

  #scheduleViewEmit(id: string): void {
    this.#dirtyViews.add(id);
    if (this.#rafId !== undefined) return;
    if (typeof requestAnimationFrame === "function") {
      this.#rafId = requestAnimationFrame(() => {
        this.#rafId = undefined;
        this.#flushDirtyViews();
      });
    } else {
      this.#flushDirtyViews();
    }
  }

  #pruneViews(): void {
    const alive = new Set(this.conversations.map((c) => c.id));
    // One on screen stays, also when it is not in the list (a finished task whose folder was put away).
    const kept = (id: string) => this.#subscribed.has(id) || this.#viewListeners.has(id);
    for (const id of [...this.views.keys()]) {
      if (!kept(id) && !alive.has(id)) {
        this.views.delete(id);
        this.#earlier.forget(id);
      }
    }
    if (this.views.size <= MAX_CACHED_VIEWS) return;
    for (const id of [...this.views.keys()]) {
      if (this.views.size <= MAX_CACHED_VIEWS) break;
      if (kept(id)) continue;
      this.views.delete(id);
      this.#earlier.forget(id);
    }
  }

  #fail(message: string): void {
    this.error = message;
    this.#emit();
  }

  #send(message: ClientMessage): Promise<boolean> {
    return this.#bridge ? this.#bridge.send(message) : Promise.resolve(false);
  }

  #setStatus(status: ConnectionStatus): void {
    this.status = status;
    this.#flushDirtyViews();
    if (status === "unpaired" || status === "revoked" || status === "unauthorized" || status === "fingerprint") {
      this.conversations = [];
      this.projects = [];
      this.assistants = [];
      this.#setTasks({});
      this.connection = undefined;
      this.hostInfo = undefined;
      this.selfInfo = undefined;
      this.onlineDevices = [];
      this.pendingSelect = undefined;
      this.#liveFields.clear();
      this.views.clear();
      this.#earlier.clear();
      this.error = "";
      for (const id of this.#viewListeners.keys()) this.#emitView(id);
    }
    if (status !== "connected") {
      this.selfInfo = undefined;
      this.onlineDevices = [];
      this.#awaitingSnapshot.clear();
      this.#prefetching.clear();
      this.#earlier.disconnected();
      for (const request of [...this.#requests.values()]) request.reject(new Error(t("error.disconnected")));
      // Sent but not acknowledged: Gooko may or may not have it.
      for (const [key, resolve] of [...this.#pending]) {
        this.#pending.delete(key);
        resolve({ status: "unknown", error: t("error.disconnected") });
      }
    }
    this.#cursor.clear();
    if (status === "connected") {
      for (const id of this.#subscribed) this.#sendSubscribe(id);
      // What waits for the snapshot moves on with it.
      this.#earlier.advanceAll();
      void this.#bridge?.state().then((state) => {
        if (this.status !== "connected" || !state?.connection) return;
        this.connection = state.connection;
        this.#emit();
      });
    }
    this.#emit();
  }

  #update(id: string, change: (view: ConversationView) => ConversationView, coalesce = false): void {
    const prev = this.view(id);
    const next = change(prev);
    if (next === prev) return;
    // Refresh insertion order for LRU eviction.
    this.views.delete(id);
    this.views.set(id, next);
    if (coalesce) {
      this.#scheduleViewEmit(id);
    } else {
      this.#dirtyViews.delete(id);
      this.#emitView(id);
    }
  }

  #on(message: ServerMessage): void {
    switch (message.t) {
      case "welcome": {
        const prevGen = this.hostInfo?.historyGeneration;
        const prevProto = this.hostInfo?.protocol;
        const historyReset =
          Boolean(prevGen && message.host?.historyGeneration && prevGen !== message.host.historyGeneration) ||
          Boolean(prevProto && message.host?.protocol && prevProto !== message.host.protocol);
        for (const f of ["conversations", "projects", "assistants", "tasks", "host", "self", "onlineDevices", "drafts"] as const) this.#liveFields.add(f);
        this.#setConversations(message.conversations);
        this.projects = message.projects;
        this.assistants = message.assistants ?? [];
        this.#setTasks(message);
        this.hostInfo = message.host;
        this.selfInfo = message.self;
        this.onlineDevices = message.onlineDevices ?? [];
        if (this.#onDrafts) this.#onDrafts(message.drafts ?? {});
        else this.#pendingDrafts = message.drafts ?? {};
        if (historyReset) {
          this.views.clear();
          this.#earlier.clear();
          this.#cursor.clear();
          for (const id of this.#subscribed) this.#sendSubscribe(id, true);
        }
        this.#pruneViews();
        this.#emit();
        return;
      }
      case "draft":
        this.#onDraft?.(message);
        return;
      case "presence":
        this.#liveFields.add("onlineDevices");
        this.onlineDevices = message.onlineDevices;
        if (this.selfInfo) {
          const selfOnline = message.onlineDevices.find((d) => d.deviceId === this.selfInfo?.deviceId);
          if (selfOnline && selfOnline.deviceName !== this.selfInfo.deviceName) {
            this.selfInfo = { ...this.selfInfo, deviceName: selfOnline.deviceName };
          }
        }
        this.#emit();
        return;
      case "conversations":
        this.#liveFields.add("conversations");
        this.#setConversations(message.conversations);
        this.#pruneViews();
        this.#emit();
        return;
      case "conversations_changed":
        this.conversations = withChanged(this.conversations, message.conversations);
        this.#emit();
        return;
      // A list of the person's, sent whole whenever it changes.
      case "projects":
      case "assistants":
      case "tasks":
        this.#liveFields.add(message.t);
        if (message.t === "projects") this.projects = message.projects;
        else if (message.t === "assistants") this.assistants = message.assistants;
        else this.#setTasks(message);
        this.#emit();
        return;
      case "response": {
        const request = this.#requests.get(message.key);
        if (message.error) request?.reject(new Error(message.error));
        else request?.resolve(message.result);
        return;
      }
      case "ack": {
        const resolve = this.#pending.get(message.key);
        this.#pending.delete(message.key);
        resolve?.(
          message.status === "failed"
            ? { status: "failed", error: message.error ?? t("error.generic") }
            : { status: message.status, ...(message.error ? { error: message.error } : {}), ...(message.dropped?.length ? { dropped: message.dropped } : {}) },
        );
        return;
      }
      case "error":
        this.#fail(message.message);
        return;
      case "history": {
        const id = message.conversation;
        const oldest = this.view(id).entries[0]?.seq;
        const last = message.entries[message.entries.length - 1]?.seq;
        // A late answer to a request made from an older window, before a snapshot replaced it: set aside, without
        // ending the request asked now.
        if (oldest !== undefined && last !== undefined && last + 1 !== oldest) return;
        this.#earlier.answered(id);
        this.#update(id, (view) => {
          const known = new Set(view.entries.map((e) => e.seq));
          const fresh = message.entries.filter((e) => !known.has(e.seq));
          return { ...view, entries: fresh.length > 0 ? [...fresh, ...view.entries] : view.entries, loadingHistory: false };
        });
        this.#earlier.advance(id);
        return;
      }
      case "snapshot": {
        // A prefetch got what it came for: stop following, once this message is applied (and unless it was opened).
        if (this.#prefetching.delete(message.conversation) && !this.#subscribed.has(message.conversation)) {
          const id = message.conversation;
          queueMicrotask(() => {
            if (this.#subscribed.has(id)) return;
            this.#cursor.delete(id);
            void this.#send({ t: "unsubscribe", conversation: id }).catch(() => undefined);
          });
        }
        const exitingAnchor = this.#exitingAnchor.delete(message.conversation);
        this.#clearDraftTimer(message.conversation);
        this.#awaitingSnapshot.delete(message.conversation);
        this.#cursor.set(message.conversation, { epoch: message.epoch, seq: message.seq });
        if (message.delta && !exitingAnchor) {
          const current = this.view(message.conversation);
          const tailSeq = current.entries[current.entries.length - 1]?.seq;
          if (!current.anchorHasNewer && tailSeq !== message.baseSeq) {
            // Local view moved while delta was in flight: request a full snapshot cleanly.
            this.#sendSubscribe(message.conversation, true);
            return;
          }
          this.#update(message.conversation, (view) => {
            const mediaRev = typeof message.mediaRev === "number" ? message.mediaRev : view.mediaRev;
            if (view.anchorHasNewer) {
              return {
                ...view,
                epoch: message.epoch,
                ...(mediaRev !== undefined ? { mediaRev } : {}),
                total: message.total,
                state: message.state,
                draft: message.draft,
                unsent: message.unsent ?? [],
                info: message.info,
              };
            }
            const nextEntries = message.entries.length > 0 ? [...view.entries, ...message.entries] : view.entries;
            return {
              ...view,
              loaded: true,
              epoch: message.epoch,
              ...(mediaRev !== undefined ? { mediaRev } : {}),
              fromCache: false,
              anchorHasNewer: false,
              entries: nextEntries,
              total: message.total,
              state: message.state,
              draft: message.draft,
              unsent: message.unsent ?? [],
              info: message.info,
              loadingHistory: this.#earlier.askingHostAbove(message.conversation, nextEntries),
            };
          });
          // A request for older history that waited for this snapshot moves on, or ends if the history changed.
          this.#earlier.advance(message.conversation);
          return;
        }
        this.#update(message.conversation, (view) => {
          const mediaRev = typeof message.mediaRev === "number" ? message.mediaRev : view.mediaRev;
          // Keep the user's anchor window intact while inspecting an older jumped-to message.
          if (view.anchorHasNewer && !exitingAnchor) {
            return {
              ...view,
              epoch: message.epoch,
              ...(mediaRev !== undefined ? { mediaRev } : {}),
              total: message.total,
              state: message.state,
              draft: message.draft,
              unsent: message.unsent ?? [],
              info: message.info,
            };
          }
          const entries = exitingAnchor ? [...message.entries] : mergeSnapshotEntries(view, message);
          return {
            ...view,
            loaded: true,
            epoch: message.epoch,
            ...(mediaRev !== undefined ? { mediaRev } : {}),
            fromCache: false,
            anchorHasNewer: false,
            entries,
            total: message.total,
            state: message.state,
            draft: message.draft,
            unsent: message.unsent ?? [],
            info: message.info,
            loadingHistory: this.#earlier.askingHostAbove(message.conversation, entries),
          };
        });
        this.#earlier.advance(message.conversation);
        return;
      }
      case "entry":
      case "entry_updated":
      case "live":
      case "state": {
        const cursor = this.#cursor.get(message.conversation);
        if (!this.#subscribed.has(message.conversation)) return;
        if (!cursor || cursor.epoch !== message.epoch || cursor.seq + 1 !== message.seq) {
          this.#cursor.delete(message.conversation);
          if (!this.#awaitingSnapshot.has(message.conversation)) this.#sendSubscribe(message.conversation);
          return;
        }
        cursor.seq = message.seq;
        if (message.t === "entry_updated") {
          this.#update(message.conversation, (view) => applyEntryUpdateToView(view, message.entry, message.mediaRev));
          return;
        }
        if (message.t === "entry") {
          // Only the stored assistant message replaces the streamed answer (a user or tool entry must not erase it).
          const isAssistant = message.entry.kind === "assistant";
          if (isAssistant) this.#clearDraftTimer(message.conversation);
          this.#update(message.conversation, (view) => {
            const nextDraft = isAssistant ? { ...view.draft, parts: runningParts(view.draft.parts) } : view.draft;
            if (view.anchorHasNewer) {
              return { ...view, total: view.total + 1, draft: nextDraft };
            }
            // A snapshot taken between `appendEntries` and `#broadcast` (during async prescanMedia) can already carry
            // this seq; replace in place instead of appending a duplicate bubble.
            const existingIdx = view.entries.findIndex((e) => e.seq === message.entry.seq);
            if (existingIdx !== -1) {
              const entries = [...view.entries];
              entries[existingIdx] = message.entry;
              return { ...view, entries, draft: nextDraft };
            }
            return {
              ...view,
              entries: [...view.entries, message.entry],
              total: view.total + 1,
              draft: nextDraft,
            };
          });
        } else if (message.t === "state") {
          this.#clearDraftTimer(message.conversation);
          if (message.state.streaming) {
            this.#update(message.conversation, (view) => ({ ...view, state: message.state }));
          } else {
            const current = this.view(message.conversation);
            const keepMeta = (d: LiveDraft): LiveDraft => ({
              parts: [],
              ...(d.dock ? { dock: d.dock } : {}),
            });
            if (writtenParts(current.draft).some((part) => part.type !== "tool_call" && part.text.trim())) {
              // Hold what was streamed briefly if `state(streaming: false)` arrived before the final stored assistant
              // entry so the message list never flashes empty / snaps to the preceding user bubble.
              this.#update(message.conversation, (view) => ({
                ...view,
                state: message.state,
                draft: { ...view.draft, parts: writtenParts(view.draft) },
              }));
              const convId = message.conversation;
              this.#draftClearTimers.set(
                convId,
                setTimeout(() => {
                  this.#draftClearTimers.delete(convId);
                  this.#update(convId, (view) => (!view.state.streaming && view.draft.parts.length > 0 ? { ...view, draft: keepMeta(view.draft) } : view));
                }, 1200),
              );
            } else {
              this.#update(message.conversation, (view) => ({ ...view, state: message.state, draft: keepMeta(view.draft) }));
            }
          }
        } else this.#update(message.conversation, (view) => reduceClientLiveEvent(view, message.event), true);
        return;
      }
      default:
    }
  }
}
