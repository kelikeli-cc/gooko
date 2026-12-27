import Foundation
import Observation
import UIKit

@MainActor
@Observable
public final class AppState {
    public static let maxCachedViews = 8

    public private(set) var connectionStatus: ConnectionStatus = .unpaired {
        didSet { updatePresentedStatus() }
    }
    /// The status the UI shows. A drop from connected (or a cold start) shows only after `statusGrace`, so a socket that
    /// recovers in time, the usual case when coming back to the foreground, never flashes "连接中…". Telegram delays its
    /// title change the same way. Recovery and terminal states show at once.
    public private(set) var presentedStatus: ConnectionStatus = .unpaired
    public private(set) var activeURL: String?
    public private(set) var activeRouteKind: URLRouteKind?
    public private(set) var rttMs: Int?
    public private(set) var pairing: StoredPairing?

    public internal(set) var conversations: [ConversationInfo] = [] { didSet { prewarmAvatars() } }
    public internal(set) var projects: [ProjectInfo] = []
    public internal(set) var assistants: [AssistantInfo] = [] { didSet { prewarmAvatars() } }
    public let board = TaskBoard()
    /// What the app icon counts, as the server last said (`welcome`, then `badge`).
    var iconBadge: Int?
    public private(set) var hostInfo: HostInfo?
    public internal(set) var selfInfo: ClientSelfInfo?
    public private(set) var onlineDevices: [OnlineDeviceInfo] = []
    public private(set) var diagnosticsLog: [ConnectionLogEntry] = []

    public var pendingPairLink: SafePairingLink?
    public var pendingDeepLinkConversationId: String?
    /// A tapped mention chip: the conversation to go to from the one on screen (`HomeRoute.afterMention`).
    public var pendingMentionConversationId: String?
    /// The new-task sheet was asked for from outside the app (`SystemEntry`).
    var pendingNewTask = false
    /// Shared from other apps, until their chat's composer takes them (`SharedContentReceiver`).
    var pendingShares: [SharedItem] = []
    public var isPairing = false
    public var pairingError: String?
    /// What the server answered the last pairing with, when it refused it; nil when it was not reached.
    private(set) var pairingRefusal: TransportError?

    public let fileCache = FileCache()
    public let historyCache: HistoryCacheStore
    public let draftStore: ComposerDraftStore
    public let pushManager = PushManager()

    private struct PendingRequest {
        let continuation: CheckedContinuation<JSONValue?, Error>
        let timeoutTask: Task<Void, Never>
    }

    private struct PendingCommand {
        let continuation: CheckedContinuation<CommandAckResult, Never>
        let timeoutTask: Task<Void, Never>
        let message: ClientMessage
        /// Refused only because the server is restarting: sent again, same key, once it answers.
        var held = false
    }

    private let storage: any PairingStorage
    let connection: GookoConnection
    let backgroundTasks: any BackgroundTaskController
    @ObservationIgnored private var eventTask: Task<Void, Never>?
    @ObservationIgnored private var started = false

    @ObservationIgnored var viewModels: [String: ConversationViewModel] = [:]
    @ObservationIgnored private var lruOrder: [String] = []
    /// Ordered, ref-counted stack of active conversation views so same-conversation jumps and transitions keep the newest ID on top.
    @ObservationIgnored var subscriptionStack: [String] = [] {
        didSet { handoff.show(activeConversationId) }
    }
    @ObservationIgnored var cursors: [String: ConversationCursor] = [:]
    @ObservationIgnored var awaitingSnapshot = Set<String>()
    /// Every request for older history, kept until it is answered or the history it was for changes.
    @ObservationIgnored lazy var earlierHistory: EarlierHistory = makeEarlierHistory()
    @ObservationIgnored private var pendingRequests: [String: PendingRequest] = [:]
    @ObservationIgnored private var pendingCommands: [String: PendingCommand] = [:]
    /// What a Stop took out of the queue, by the Stop's key, until the view that stopped puts it back in the composer.
    @ObservationIgnored private var droppedByStop: [String: [QueuedMessage]] = [:]
    @ObservationIgnored private var presentStatusTask: Task<Void, Never>?
    /// Bumped on every transition to `.connected`, so a waiter can tell a new connection from the one it doubted.
    @ObservationIgnored private var connectedGeneration: UInt64 = 0
    /// Set while this device unpairs itself: the server answers its own `devices.revoke` by closing with "revoked",
    /// which is not an error to show. A new pairing clears it.
    @ObservationIgnored private var unpairing = false
    @ObservationIgnored var backgroundedAt: Date?
    @ObservationIgnored var backgroundWorkTask: Task<Void, Never>?
    /// Going away's part of `backgroundWorkTask` that the connection waits for: `away` sent, then backgrounded. Each
    /// one waits for the one before, so a late one never backgrounds the connection after a later return cleared it.
    @ObservationIgnored var backgroundAwayTask: Task<Void, Never>?
    @ObservationIgnored var sceneActiveTask: Task<Void, Never>?
    @ObservationIgnored var clientStateTask: Task<Void, Never>?
    @ObservationIgnored var backgroundTaskId: UIBackgroundTaskIdentifier = .invalid
    @ObservationIgnored var backgroundWorkGeneration: UInt64 = 0
    @ObservationIgnored var homeCacheSaveTask: Task<Void, Never>?
    /// Cache file writes and deletes, run one after another in the order they were asked for.
    @ObservationIgnored var homeCacheIO: Task<Void, Never>?
    /// Serializes SQLite history-cache writes and unpair clears so earlier writes can never land after clearAll/newer epochs.
    @ObservationIgnored private var historyCacheIO: Task<Void, Never>?
    @ObservationIgnored private var pairingTask: Task<Void, Never>?
    @ObservationIgnored private var pairingGeneration: UInt64 = 0
    @ObservationIgnored var pendingPiggybackedSubscribeId: String?
    var recentAssistantIds = UserDefaults.standard.stringArray(forKey: RecentAssistants.defaultsKey) ?? []
    /// What the chat a bar just switched to shows until it has its messages (`ChatSwitchFade`).
    @ObservationIgnored var switchCover: ChatSwitchCover?
    /// Per-conversation in-flight `conversations.markRead` watermarks so intermediate broadcasts don't flicker or swallow newer replies.
    @ObservationIgnored var pendingMarkReads: [String: PendingMarkRead] = [:]
    @ObservationIgnored var markReadGeneration: UInt64 = 0
    @ObservationIgnored let handoff = HandoffActivity()
    /// Taken from `pendingShares`, and perhaps not out of the inbox yet.
    @ObservationIgnored var takenShares: Set<String> = []

    private static let statusGrace: Duration = .milliseconds(1200)
    /// Away this long, the host has dropped the silent socket (it pings every 25 s): reconnect instead of probing.
    static let assumeDeadAfterBackground: TimeInterval = 30

    public init(
        storage: any PairingStorage = KeychainStore(),
        connection: GookoConnection = GookoConnection(),
        historyCache: HistoryCacheStore = HistoryCacheStore(),
        draftStore: ComposerDraftStore = ComposerDraftStore(),
        backgroundTasks: any BackgroundTaskController = ApplicationBackgroundTaskController()
    ) {
        self.storage = storage
        self.connection = connection
        self.historyCache = historyCache
        self.draftStore = draftStore
        self.backgroundTasks = backgroundTasks
        self.draftStore.cloudPusher = { [weak self] conversation, draft in
            guard let self, self.connectionStatus == .connected else { return false }
            let fileIds: [JSONValue] = (draft.files ?? []).map { file in
                var obj: [String: JSONValue] = ["id": .string(file.id)]
                if !file.name.isEmpty { obj["name"] = .string(file.name) }
                return .object(obj)
            }
            var params: [String: JSONValue] = [
                "id": .string(conversation),
                "text": .string(draft.text),
                "updatedAt": .number(draft.updatedAt),
                "fileIds": .array(fileIds),
            ]
            if let quote = draft.quote { params["quote"] = quote.json }
            return (try? await self.request(method: .conversationsDraftSave, params: params, timeout: .seconds(8)))
                != nil
        }
    }

    public func bootstrap() {
        guard !started else { return }
        started = true
        discardExports()

        // `connection.events` is created eagerly in `GookoConnection.init()`, eliminating startup drops.
        let stream = connection.events
        eventTask = Task { [weak self] in
            for await event in stream {
                await self?.handleTransportEvent(event)
            }
        }

        var initialPairing: StoredPairing?
        do {
            if let saved = try storage.load() {
                self.pairing = saved
                initialPairing = saved
                loadHomeCache()
                collectShares()
                // Start quiet: the cached list is on screen, and "连接中…" appears only if connecting takes a while.
                self.presentedStatus = .connected
                self.connectionStatus = .connecting
            } else {
                self.connectionStatus = .unpaired
            }
        } catch {
            appendLog(L10n.t("log.keychainReadFailed", error.localizedDescription))
            self.connectionStatus = .unpaired
        }
        installInitialSubscribeProvider(andStart: initialPairing)
    }

    public func handleDeepLink(_ url: URL) {
        guard let deepLink = PairingLinkParser.parseDeepLink(url) else { return }
        switch deepLink {
        case .pair(let safeLink):
            pairingError = nil
            pendingPairLink = safeLink
        case .conversation(let conversationId):
            pendingDeepLinkConversationId = conversationId
        }
    }

    /// Pull to refresh: check the connection (reconnect only if it is really gone) and wait, bounded, for the outcome.
    public func refresh() async {
        guard pairing != nil, !connectionStatus.isTerminalError else { return }
        let started = ContinuousClock.now
        let deadline = started + .seconds(6)
        let generation = connectedGeneration
        if connectionStatus == .connected {
            // Alive: done, after the spinner has been seen (a ping answers in tens of milliseconds, and a spinner that
            // vanishes as the finger lifts reads as nothing happened). Dead: a reconnect started, wait for it below.
            guard await connection.probeOrReconnect() else {
                try? await Task.sleep(until: started + .milliseconds(700), clock: .continuous)
                return
            }
        } else {
            await connection.reconnectNow(reason: L10n.t("log.reason.pullRefresh"))
        }
        // Wait for a *new* connection: right after a failed probe the status may still read `.connected` (old socket).
        while connectedGeneration == generation, !connectionStatus.isTerminalError, ContinuousClock.now < deadline,
            !Task.isCancelled
        {
            try? await Task.sleep(for: .milliseconds(100))
        }
    }

    public func pair(with link: SafePairingLink) async {
        await pair { try await self.connection.pair(link: link, deviceName: $0) }
    }

    /// Pairs with the 6 digits a computer shows, at its address.
    public func pair(digits: String, at url: String) async {
        await pair { try await self.connection.pair(digits: digits, at: url, deviceName: $0) }
    }

    private func pair(_ redeem: @escaping @MainActor (_ deviceName: String) async throws -> StoredPairing) async {
        guard !isPairing else { return }
        pairingGeneration &+= 1
        let gen = pairingGeneration
        isPairing = true
        pairingError = nil
        pairingRefusal = nil

        let deviceName = UIDevice.current.name
        let task = Task { @MainActor in
            defer {
                if self.pairingGeneration == gen {
                    self.isPairing = false
                    self.pairingTask = nil
                }
            }
            do {
                let stored = try await PairingPermissionRetry.run {
                    try await redeem(deviceName)
                }
                try Task.checkCancellation()
                guard self.pairingGeneration == gen else { return }
                try self.storage.save(stored)
                self.unpairing = false
                self.pairing = stored
                self.pendingPairLink = nil
                self.pendingDeepLinkConversationId = nil
                self.pendingNewTask = false
                PushBridge.shared.consumePendingConversationId()
                self.connectionStatus = .connecting
                await self.connection.start(with: stored)
            } catch is CancellationError {
                // User cancelled the pairing sheet.
            } catch {
                guard self.pairingGeneration == gen, !Task.isCancelled else { return }
                self.pairingError = error.localizedDescription
                if let refusal = error as? TransportError, case .pairingFailed = refusal {
                    self.pairingRefusal = refusal
                }
            }
        }
        pairingTask = task
        await task.value
    }

    public func cancelPairing() {
        pairingGeneration &+= 1
        pairingTask?.cancel()
        pairingTask = nil
        isPairing = false
        pairingError = nil
        pendingPairLink = nil
    }

    public func reconnectNow() {
        Task { await connection.reconnectNow(reason: L10n.t("log.reason.userReconnect")) }
    }

    public func addCandidateURL(_ rawURL: String) -> String? {
        guard let normalized = PairingLinkParser.normalizeServerURL(rawURL) else {
            return L10n.t("error.url.format")
        }
        guard pairing != nil else { return L10n.t("error.notPaired") }
        Task {
            if let updated = await connection.addCandidateURL(normalized) {
                try? storage.save(updated)
                self.pairing = updated
            }
        }
        return nil
    }

    public func removeCandidateURL(_ url: String) {
        Task {
            if let updated = await connection.removeCandidateURL(url) {
                try? storage.save(updated)
                self.pairing = updated
            }
        }
    }

    public func forceRepair() async {
        unpairing = true
        let cacheURL = homeCacheURL(for: pairing)
        if connectionStatus == .connected, let deviceId = pairing?.deviceId {
            _ = await connection.send(
                .request(
                    key: UUID().uuidString,
                    method: .devicesRevoke,
                    params: ["id": .string(deviceId)]
                )
            )
            try? await Task.sleep(for: .milliseconds(150))
        }
        await connection.stop(finalStatus: .unpaired)
        failAllPendingOperations(reason: L10n.t("error.transport.disconnected"))
        try? storage.delete()
        pushManager.clearLocalState()
        iconBadge = nil
        pendingDeepLinkConversationId = nil
        PushBridge.shared.consumePendingConversationId()
        forgetRecentAssistants()
        withdrawAssistants()
        pairing = nil
        activeURL = nil; activeRouteKind = nil; rttMs = nil
        conversations = []; projects = []; assistants = []; board.clear(cacheURL?.appendingPathExtension("tasks"))
        resetPendingMarkReads()
        hostInfo = nil; selfInfo = nil; onlineDevices = []
        viewModels.removeAll()
        earlierHistory.clear()
        lruOrder.removeAll()
        subscriptionStack.removeAll()
        sceneActiveTask?.cancel()
        sceneActiveTask = nil
        clientStateTask?.cancel()
        clientStateTask = nil
        cursors.removeAll()
        awaitingSnapshot.removeAll()
        homeCacheSaveTask?.cancel()
        homeCacheSaveTask = nil
        if let cacheURL {
            enqueueHomeCacheIO { try? FileManager.default.removeItem(at: cacheURL) }
        }
        let cache = historyCache
        enqueueHistoryCacheIO { await cache.clearAll() }
        let fCache = fileCache
        Task.detached(priority: .utility) { await fCache.clearAll() }
        AvatarImages.shared.clearAll()
        discardExports()
        PinnedHTTPSClient.resetSessions()
        draftStore.clearAll()
        connectionStatus = .unpaired
    }

    /// The server's history was rewritten since this device cached it (HostInfo.historyGeneration): start the cache over.
    /// Returns `true` when an existing cached generation changed (caller should force full snapshots instead of delta `since`).
    @discardableResult
    private func dropHistoryCacheIfRewritten(_ generation: String) -> Bool {
        let key = "gooko.historyGeneration"
        let previous = UserDefaults.standard.string(forKey: key)
        guard previous != generation else { return false }
        let cache = historyCache
        enqueueHistoryCacheIO { await cache.clearAll() }
        UserDefaults.standard.set(generation, forKey: key)
        return previous != nil
    }

    // MARK: - Conversation Subscriptions, Commands & RPC

    public func cachedDisplayItems(for id: String) -> [DisplayItem] {
        guard let vm = viewModels[id], !vm.anchorHasNewer else { return [] }
        return vm.displayItems
    }

    public func viewModel(for id: String) -> ConversationViewModel {
        // Pure lookup for existing VMs so SwiftUI `body` reads never mutate `lruOrder` on every evaluation.
        if let existing = viewModels[id] {
            return existing
        }
        let vm = ConversationViewModel(id: id)
        viewModels[id] = vm
        touchLRU(id)
        pruneLRUViews()
        return vm
    }

    /// Full-text & structured entity search via server FTS5, falling back to local SQLite history cache when offline.
    public func search(
        query: String,
        scope: String = "all",
        conversationId: String? = nil,
        kinds: [String]? = nil,
        project: String? = nil,
        includeArchived: Bool = true,
        limit: Int = 25
    ) async -> (response: SearchResponse, offline: Bool) {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if connectionStatus == .connected {
            var params: [String: JSONValue] = [
                "query": .string(trimmed),
                "scope": .string(scope),
                "includeArchived": .bool(includeArchived),
                "limit": .number(Double(limit)),
            ]
            if let conversationId {
                params["conversationId"] = .string(conversationId)
            }
            if let kinds, !kinds.isEmpty {
                params["kinds"] = .array(kinds.map { .string($0) })
            }
            if let project {
                params["projectId"] = .string(project)
            }
            do {
                let result = try await request(method: .conversationsSearch, params: params, timeout: .seconds(10))
                if Task.isCancelled { return (.empty, false) }
                let decoded = try? await result?.read(SearchResponse.self)
                if Task.isCancelled { return (.empty, false) }
                if let decoded {
                    return (decoded, false)
                }
            } catch is CancellationError {
                return (.empty, false)
            } catch {
                if Task.isCancelled { return (.empty, false) }
                // Connection dropped mid-request; fall through to offline local cache below.
            }
        }

        if Task.isCancelled { return (.empty, false) }

        // Offline local cache fallback
        let titleMap = Dictionary(
            uniqueKeysWithValues: conversations.map {
                (
                    $0.id,
                    (
                        title: $0.title.isEmpty ? $0.id : $0.title, kind: $0.kind, project: $0.project,
                        archived: $0.doneAt != nil
                    )
                )
            }
        )
        let wantConversations = scope != "conversation" && (kinds == nil || kinds?.contains("conversation") == true)
        let terms = trimmed.lowercased().split(whereSeparator: \.isWhitespace).map(String.init).filter { !$0.isEmpty }
        let matchedConvs: [SearchConversationHit] =
            (wantConversations && !terms.isEmpty)
            ? conversations
                .filter { (includeArchived || $0.setup != "archived") && (project == nil || $0.project == project) }
                .filter { conv in
                    let hay = "\(conv.title) \(conv.branch ?? "") \(conv.project ?? "") \(conv.preview ?? "")"
                        .lowercased()
                    return terms.allSatisfy { hay.contains($0) }
                }
                .sorted { $0.updatedAt > $1.updatedAt }
                .prefix(10)
                .map { conv in
                    SearchConversationHit(
                        id: conv.id,
                        kind: conv.kind,
                        title: conv.title.isEmpty ? conv.id : conv.title,
                        project: conv.project,
                        branch: conv.branch,
                        archived: conv.doneAt != nil,
                        updatedAt: conv.updatedAt,
                        preview: conv.preview,
                        pr: conv.pr
                    )
                }
            : []

        let wantMessages = kinds == nil || kinds?.contains("message") == true
        let localMsgs: (messages: [SearchMessageHit], totalMessages: Int?) =
            wantMessages
            ? await historyCache.searchLocal(
                query: trimmed,
                conversationId: scope == "conversation" ? conversationId : nil,
                conversationTitles: titleMap,
                project: project,
                limit: limit
            )
            : ([], nil)

        return (
            SearchResponse(
                query: trimmed,
                tookMs: 0,
                indexing: nil,
                conversations: matchedConvs,
                entities: [],
                messages: localMsgs.messages,
                totalMessages: localMsgs.totalMessages
            ),
            true
        )
    }

    /// Loads an anchor window centered on `seq` (`0` = latest tail).
    @discardableResult
    public func loadHistoryAround(
        conversation id: String,
        seq: Int,
        before: Int = 35,
        after: Int = 35
    ) async -> HistoryAroundResponse? {
        guard connectionStatus == .connected else { return nil }
        let params: [String: JSONValue] = [
            "id": .string(id),
            "seq": .number(Double(max(0, seq))),
            "before": .number(Double(before)),
            "after": .number(Double(after)),
        ]
        guard
            let decoded = try? await fetch(
                HistoryAroundResponse.self, method: .conversationsHistoryGetAround, params: params,
                timeout: .seconds(15)),
            !Task.isCancelled
        else { return nil }
        await showWindow(decoded, conversation: id)
        return decoded
    }

    /// Puts a window of the history on screen. One that reaches the newest message goes on live, and asks for what came
    /// while it was on its way: neither the messages stored since nor the words streamed so far are in it.
    func showWindow(_ window: HistoryAroundResponse, conversation id: String) async {
        await viewModel(for: id).applyAnchorWindowOffMain(window)
        if !window.hasNewer, subscribed.contains(id), connectionStatus == .connected { sendSubscribe(id) }
    }

    /// Exits anchor-window viewing and re-subscribes to restore the live conversation tail.
    public func exitAnchorMode(conversation id: String) {
        let vm = viewModel(for: id)
        // Offline the window stays marked as what it is, an older part.
        guard vm.anchorHasNewer, connectionStatus == .connected else { return }
        vm.clearAnchorMode()
        if subscribed.contains(id) { sendSubscribe(id) }
    }

    /// The person's own messages a Stop (sent with `key`) took out of the queue; handed over once.
    public func takeDropped(byStop key: String) -> [QueuedMessage] {
        droppedByStop.removeValue(forKey: key) ?? []
    }

    public func sendCommand(
        conversation id: String,
        command: Command,
        key: String = UUID().uuidString
    ) async -> CommandAckResult {
        guard connectionStatus == .connected else {
            return .notSent(L10n.t("error.notConnected"))
        }

        let result = await withTaskCancellationHandler {
            await withCheckedContinuation { cont in
                if let existing = pendingCommands.removeValue(forKey: key) {
                    existing.timeoutTask.cancel()
                    existing.continuation.resume(returning: .unknown(L10n.t("error.supersededByRetry")))
                }

                let timeoutTask = Task { [weak self] in
                    do {
                        try await Task.sleep(for: .seconds(16 * 60))
                    } catch {
                        return
                    }
                    guard let self, let pending = self.pendingCommands.removeValue(forKey: key) else { return }
                    pending.continuation.resume(returning: .unknown(L10n.t("error.ackTimeout")))
                }

                let message = ClientMessage.command(key: key, conversation: id, command: command)
                pendingCommands[key] = PendingCommand(continuation: cont, timeoutTask: timeoutTask, message: message)

                Task { [weak self] in
                    guard let self else { return }
                    let sent = await self.connection.send(message)
                    if !sent, let pending = self.pendingCommands.removeValue(forKey: key) {
                        pending.timeoutTask.cancel()
                        pending.continuation.resume(returning: .notSent(L10n.t("error.sendFailed")))
                    }
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                guard let self, let pending = self.pendingCommands.removeValue(forKey: key) else { return }
                pending.timeoutTask.cancel()
                pending.continuation.resume(returning: .unknown(L10n.t("error.waitCancelled")))
            }
        }
        switch result {
        case .accepted, .duplicate: noteAccepted(command, in: id)
        case .failed, .notSent, .unknown: break
        }
        return result
    }

    public func request(
        method: RpcMethod,
        params: [String: JSONValue] = [:],
        timeout: Duration = .seconds(30)
    ) async throws -> JSONValue? {
        guard connectionStatus == .connected else {
            throw TransportError.disconnected
        }
        let key = UUID().uuidString
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { cont in
                let timeoutTask = Task { [weak self] in
                    do {
                        try await Task.sleep(for: timeout)
                    } catch {
                        return
                    }
                    guard let self, let pending = self.pendingRequests.removeValue(forKey: key) else { return }
                    pending.continuation.resume(throwing: TransportError.requestTimeout(method: method))
                }

                pendingRequests[key] = PendingRequest(continuation: cont, timeoutTask: timeoutTask)

                Task { [weak self] in
                    guard let self else { return }
                    let sent = await self.connection.send(.request(key: key, method: method, params: params))
                    if !sent, let pending = self.pendingRequests.removeValue(forKey: key) {
                        pending.timeoutTask.cancel()
                        pending.continuation.resume(throwing: TransportError.disconnected)
                    }
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                guard let self, let pending = self.pendingRequests.removeValue(forKey: key) else { return }
                pending.timeoutTask.cancel()
                pending.continuation.resume(throwing: CancellationError())
            }
        }
    }

    /// These unsent messages are back in the input here, or not wanted any more: the host lets go of them.
    public func dismissUnsent(_ keys: [String], conversation id: String) {
        guard !keys.isEmpty else { return }
        viewModels[id]?.dropUnsent(keys)
        guard connectionStatus == .connected else { return }
        Task {
            _ = try? await request(
                method: .conversationsUnsentDismiss,
                params: ["id": .string(id), "keys": .array(keys.map(JSONValue.string))])
        }
    }

    // MARK: - Transport Event Handling

    func sendSubscribe(_ id: String, forceFull: Bool = false) {
        awaitingSnapshot.insert(id)
        // What is sent live follows the snapshot, not what is loaded: nothing is taken in before it is here.
        cursors.removeValue(forKey: id)
        let since = forceFull ? nil : viewModels[id]?.tailCursor
        Task { [weak self] in
            guard let self else { return }
            let sent = await self.connection.send(.subscribe(conversation: id, since: since))
            if !sent {
                self.awaitingSnapshot.remove(id)
                self.earlierHistory.advance(id)
            }
        }
    }

    func handleTransportEvent(_ event: TransportEvent) async {
        switch event {
        case .statusChanged(let status):
            if unpairing && status == .revoked { return }
            if status == .revoked {
                pushManager.clearLocalState()
                iconBadge = nil
                let fCache = fileCache
                Task.detached(priority: .utility) { await fCache.clearAll() }
                AvatarImages.shared.clearAll()
                PinnedHTTPSClient.resetSessions()
            }
            if status == .connected {
                connectedGeneration &+= 1
                for (key, pending) in pendingCommands where pending.held { resendHeld(key, after: .zero) }
            }
            self.connectionStatus = status
            // What waits for a snapshot moves on with it.
            if status == .connected { earlierHistory.advanceAll() }
            if status != .connected {
                self.rttMs = nil
                self.pendingPiggybackedSubscribeId = nil
                resetPendingMarkReads()
                if !pendingRequests.isEmpty || !pendingCommands.isEmpty {
                    failAllPendingOperations(reason: L10n.t("error.transport.disconnected"), keepHeld: true)
                }
                // Their answers will never come: asked again once connected and the fresh snapshot is in.
                earlierHistory.disconnected()
                awaitingSnapshot.formUnion(subscribed)
            }
        case .routeChanged(let url, let kind, let rttMs):
            self.activeURL = url
            self.activeRouteKind = kind
            self.rttMs = rttMs
            if var saved = self.pairing, saved.lastGoodURL != url {
                saved.lastGoodURL = url
                self.pairing = saved
                try? storage.save(saved)
            }
        case .piggybackedSubscribe(let id):
            self.pendingPiggybackedSubscribeId = id
        case .log(let entry):
            appendLog(entry)
        case .message(let message):
            await handleServerMessage(message)
        }
    }

    private func handleServerMessage(_ message: ServerMessage) async {
        if serverCompat != .ok {
            // A server of another version: only its next hello and the answers to what was asked.
            switch message {
            case .welcome, .response, .ack, .error: break
            default: return
            }
        }
        switch message {
        case .welcome(let payload) where ServerCompat.of(serverProtocol: payload.host?.protocol) != .ok:
            // Of another version: who it is, for the page that says what to update. What this phone kept stays as it was.
            hostInfo = payload.host
            selfInfo = payload.selfInfo

        case .welcome(let payload):
            setConversations(payload.conversations)
            projects = payload.projects
            assistants = payload.assistants ?? []
            board.set(
                payload.tasks ?? [], payload.suggestions ?? [], counts: payload.taskCounts, cache: taskCacheURL)
            iconBadge = payload.badge
            syncPushBadgeCount()
            hostInfo = payload.host
            selfInfo = payload.selfInfo
            let cacheGen = "\(payload.host?.historyGeneration ?? "")/p\(payload.host?.protocol ?? 0)"
            let historyRewritten = dropHistoryCacheIfRewritten(cacheGen)
            onlineDevices = payload.onlineDevices ?? []
            draftStore.applyRemoteSnapshot(payload.drafts ?? [:])
            scheduleHomeCacheSave()
            if let host = payload.host {
                let defaultPort = host.port ?? activeURL.flatMap { URLComponents(string: $0)?.port } ?? 4801
                if let merged = await connection.mergeHostCandidates(from: host, defaultPort: defaultPort) {
                    if merged != self.pairing {
                        self.pairing = merged
                        try? storage.save(merged)
                    }
                }
            }
            await reconcileSubscriptionsAfterWelcome(forceFull: historyRewritten)

        case .presence(let devices):
            onlineDevices = devices
            if let selfInfo, let updated = devices.first(where: { $0.deviceId == selfInfo.deviceId }),
                updated.deviceName != selfInfo.deviceName
            {
                self.selfInfo = ClientSelfInfo(
                    deviceId: selfInfo.deviceId,
                    user: selfInfo.user,
                    deviceName: updated.deviceName,
                    isLocal: selfInfo.isLocal,
                    platform: selfInfo.platform,
                    push: selfInfo.push
                )
            }

        case .draft(let conversation, let draft):
            draftStore.applyRemoteDraft(
                conversation: conversation, text: draft.text, updatedAt: draft.updatedAt, files: draft.files ?? [],
                quote: draft.quote)

        case .conversations(let list):
            setConversations(list)
            scheduleHomeCacheSave()

        case .conversationsChanged(let changed):
            let news = Dictionary(changed.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
            setConversations(conversations.map { news[$0.id] ?? $0 })
            scheduleHomeCacheSave()

        case .projects(let list):
            projects = list
            scheduleHomeCacheSave()

        case .assistants(let list):
            assistants = list
            scheduleHomeCacheSave()

        case .tasks(let list, let suggested, let counts):
            board.set(list, suggested, counts: counts, cache: taskCacheURL)

        case .badge(let count):
            iconBadge = count
            syncPushBadgeCount()

        case .response(let key, let result, let error):
            guard let pending = pendingRequests.removeValue(forKey: key) else { return }
            pending.timeoutTask.cancel()
            if let error {
                pending.continuation.resume(throwing: TransportError.requestFailed(error.message))
            } else {
                pending.continuation.resume(returning: result)
            }

        case .ack(let key, let status, let error, let dropped):
            if status == "restarting" {
                guard pendingCommands[key] != nil else { return }
                pendingCommands[key]?.held = true
                // Still the old server (an update holds it before it restarts): ask again shortly.
                resendHeld(key, after: .seconds(2))
                return
            }
            guard let pending = pendingCommands.removeValue(forKey: key) else { return }
            pending.timeoutTask.cancel()
            if !dropped.isEmpty { droppedByStop[key] = dropped }
            switch status {
            case "accepted": pending.continuation.resume(returning: .accepted)
            case "duplicate": pending.continuation.resume(returning: .duplicate)
            default: pending.continuation.resume(returning: .failed(error ?? L10n.t("error.commandFailed")))
            }

        case .snapshot(let payload):
            awaitingSnapshot.remove(payload.conversation)
            cursors[payload.conversation] = ConversationCursor(epoch: payload.epoch, seq: payload.seq)
            let vm = viewModel(for: payload.conversation)
            if payload.delta == true || !payload.entries.isEmpty || payload.mediaRev != nil {
                let cache = historyCache
                enqueueHistoryCacheIO {
                    if payload.delta == true {
                        await cache.adoptEpoch(
                            conversation: payload.conversation, epoch: payload.epoch, mediaRev: payload.mediaRev)
                    }
                    await cache.save(
                        conversation: payload.conversation, epoch: payload.epoch, entries: payload.entries,
                        total: payload.total, mediaRev: payload.mediaRev, isDelta: payload.delta == true)
                }
            }
            // Keep later live frames behind their snapshot while parsing off the main actor.
            if !(await vm.applySnapshotOffMain(payload)), subscribed.contains(payload.conversation) {
                sendSubscribe(payload.conversation, forceFull: true)
            }
            // A request for older history that waited for this snapshot moves on, or ends if the history changed.
            earlierHistory.advance(payload.conversation)

        case .history(let conversation, let entries):
            guard let vm = viewModels[conversation] else { return }
            if ConversationReducer.historyJoins(entries, earliestSeq: vm.earliestSeq),
                !vm.isFromCache,
                let epoch = vm.epoch ?? cursors[conversation]?.epoch
            {
                let cache = historyCache
                enqueueHistoryCacheIO { await cache.save(conversation: conversation, epoch: epoch, entries: entries) }
            }
            // Prepended off the main actor; a page for an older top is set aside there.
            Task { await earlierHistory.answered(conversation, entries: entries) }

        case .entry(let conversation, let epoch, let seq, let entry):
            guard advanceCursorOrResubscribe(conversation: conversation, epoch: epoch, seq: seq) else { return }
            let vm = viewModel(for: conversation)
            vm.applyEntry(entry)
            let total = vm.total
            let cache = historyCache
            enqueueHistoryCacheIO {
                await cache.save(conversation: conversation, epoch: epoch, entries: [entry], total: total)
            }

        case .entryUpdated(let conversation, let epoch, let seq, let mediaRev, let entry):
            guard advanceCursorOrResubscribe(conversation: conversation, epoch: epoch, seq: seq) else { return }
            let vm = viewModel(for: conversation)
            vm.applyEntryUpdate(entry, mediaRev: mediaRev)
            let cache = historyCache
            enqueueHistoryCacheIO {
                await cache.replaceEntries(
                    conversation: conversation, epoch: epoch, entries: [entry], mediaRev: mediaRev)
            }

        case .state(let conversation, let epoch, let seq, let state):
            guard advanceCursorOrResubscribe(conversation: conversation, epoch: epoch, seq: seq) else { return }
            viewModel(for: conversation).applyState(state)

        case .live(let conversation, let epoch, let seq, let event):
            guard advanceCursorOrResubscribe(conversation: conversation, epoch: epoch, seq: seq) else { return }
            viewModel(for: conversation).applyLiveEvent(event)

        case .error(let msg):
            appendLog(L10n.t("log.serverError", msg))

        default:
            break
        }
    }

    private func advanceCursorOrResubscribe(conversation: String, epoch: Int, seq: Int) -> Bool {
        guard subscribed.contains(conversation) else { return false }
        let cursor = cursors[conversation]
        if ConversationReducer.requiresResubscribe(cursor: cursor, epoch: epoch, seq: seq) {
            cursors.removeValue(forKey: conversation)
            if !awaitingSnapshot.contains(conversation) {
                sendSubscribe(conversation)
            }
            return false
        }
        cursors[conversation] = ConversationCursor(epoch: epoch, seq: seq)
        return true
    }

    private func resendHeld(_ key: String, after delay: Duration) {
        Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard let self, self.connectionStatus == .connected, let pending = self.pendingCommands[key], pending.held
            else { return }
            _ = await self.connection.send(pending.message)
        }
    }

    private func failAllPendingOperations(reason: String, keepHeld: Bool = false) {
        let reqs = pendingRequests
        pendingRequests.removeAll()
        for (_, pending) in reqs {
            pending.timeoutTask.cancel()
            pending.continuation.resume(throwing: TransportError.disconnected)
        }
        let cmds = pendingCommands.filter { !(keepHeld && $0.value.held) }
        pendingCommands = pendingCommands.filter { keepHeld && $0.value.held }
        for (_, pending) in cmds {
            pending.timeoutTask.cancel()
            pending.continuation.resume(returning: .unknown(reason))
        }
        awaitingSnapshot.removeAll()
    }

    func touchLRU(_ id: String) {
        lruOrder.removeAll { $0 == id }
        lruOrder.append(id)
    }

    func pruneLRUViews() {
        guard viewModels.count > Self.maxCachedViews else { return }
        for id in lruOrder where !subscribed.contains(id) {
            viewModels.removeValue(forKey: id)
            earlierHistory.forget(id)
            lruOrder.removeAll { $0 == id }
            if viewModels.count <= Self.maxCachedViews {
                break
            }
        }
    }

    private func updatePresentedStatus() {
        switch connectionStatus {
        case .connecting, .offline:
            if presentedStatus == .connected {
                // Keep a pending reveal armed (not restarted) while the status flaps between connecting and offline.
                guard presentStatusTask == nil else { return }
                presentStatusTask = Task { [weak self] in
                    try? await Task.sleep(for: Self.statusGrace)
                    guard let self, !Task.isCancelled else { return }
                    self.presentStatusTask = nil
                    self.presentedStatus = self.connectionStatus
                }
            } else {
                presentedStatus = connectionStatus
            }
        default:
            presentStatusTask?.cancel()
            presentStatusTask = nil
            presentedStatus = connectionStatus
        }
    }

    private func enqueueHistoryCacheIO(_ operation: @escaping @Sendable () async -> Void) {
        let previous = historyCacheIO
        historyCacheIO = Task.detached(priority: .utility) {
            await previous?.value
            await operation()
        }
    }

    private func appendLog(_ text: String) {
        appendLog(ConnectionLogEntry(message: text))
    }

    private func appendLog(_ entry: ConnectionLogEntry) {
        diagnosticsLog.append(entry)
        if diagnosticsLog.count > 20 {
            diagnosticsLog.removeFirst(diagnosticsLog.count - 20)
        }
    }
}
