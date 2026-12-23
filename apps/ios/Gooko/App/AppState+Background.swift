import Foundation
import UIKit

@MainActor
public protocol BackgroundTaskController: AnyObject {
    func beginTask(name: String, expirationHandler: @escaping @MainActor @Sendable () -> Void)
        -> UIBackgroundTaskIdentifier
    func endTask(_ identifier: UIBackgroundTaskIdentifier)
}

@MainActor
public final class ApplicationBackgroundTaskController: BackgroundTaskController {
    public init() {}

    public func beginTask(
        name: String,
        expirationHandler: @escaping @MainActor @Sendable () -> Void
    ) -> UIBackgroundTaskIdentifier {
        UIApplication.shared.beginBackgroundTask(withName: name) {
            // UIKit invokes expirationHandler synchronously on the main thread and requires endBackgroundTask before returning.
            MainActor.assumeIsolated {
                expirationHandler()
            }
        }
    }

    public func endTask(_ identifier: UIBackgroundTaskIdentifier) {
        guard identifier != .invalid else { return }
        UIApplication.shared.endBackgroundTask(identifier)
    }
}

extension AppState {
    public func handleSceneActive() {
        let away = backgroundedAt.map { Date().timeIntervalSince($0) } ?? 0
        backgroundedAt = nil
        collectShares()
        sceneActiveTask?.cancel()
        let pendingAway = backgroundAwayTask
        let pendingBackground = cancelBackgroundWork()
        guard pairing != nil, !connectionStatus.isTerminalError else { return }
        sceneActiveTask = Task { [weak self] in
            guard let self else { return }
            // The connection waits only for going away's `setBackgrounded(true)`, not for its cache writes: on a busy
            // phone those can wait seconds for a thread, and the connection with them.
            await pendingAway?.value
            guard !Task.isCancelled, self.backgroundedAt == nil else { return }
            await self.connection.setBackgrounded(false)
            if away > Self.assumeDeadAfterBackground {
                await self.connection.reconnectNow(reason: L10n.t("log.reason.foreground"))
            } else {
                let reconnecting = await self.connection.probeOrReconnect()
                if !reconnecting, !Task.isCancelled, self.backgroundedAt == nil, self.connectionStatus == .connected {
                    // After going away's own flush, cancelled but perhaps not done yet.
                    await pendingBackground?.value
                    guard !Task.isCancelled, self.backgroundedAt == nil else { return }
                    await self.draftStore.flushCloud()
                    guard !Task.isCancelled, self.backgroundedAt == nil, self.connectionStatus == .connected else {
                        return
                    }
                    self.scheduleClientStateSync()
                }
            }
            guard !Task.isCancelled, self.backgroundedAt == nil else { return }
            await self.pushManager.refreshAuthorizationStatus()
            guard !Task.isCancelled, self.backgroundedAt == nil else { return }
            await self.reconcilePushRegistration()
            self.syncPushBadgeCount()
        }
    }

    public func handleSceneBackground() {
        backgroundedAt = Date()
        sceneActiveTask?.cancel()
        sceneActiveTask = nil
        let pendingClientState = clientStateTask
        clientStateTask = nil
        cancelBackgroundWork()
        let homeCacheTask = saveHomeCacheNow()
        let taskCacheTask = board.pendingWrite
        draftStore.flush()
        publishAssistants()

        backgroundWorkGeneration &+= 1
        let generation = backgroundWorkGeneration
        let taskId = backgroundTasks.beginTask(name: AppIdentity.name("background-sync")) { [weak self] in
            self?.finishBackgroundWork(generation: generation, cancelTask: true)
        }
        backgroundTaskId = taskId

        let connection = self.connection
        let draftStore = self.draftStore
        // Not cancelled with the rest: the connection must end up backgrounded before a return clears it. After the
        // previous one, still under way perhaps: its `setBackgrounded(true)` must not come after this cycle's return.
        let previousAway = backgroundAwayTask
        let away = Task {
            await previousAway?.value
            await pendingClientState?.value
            _ = await connection.send(
                .request(
                    key: UUID().uuidString,
                    method: "set_client_state",
                    params: ["state": .string("away"), "conversationId": .null]
                )
            )
            await connection.setBackgrounded(true)
        }
        backgroundAwayTask = away
        backgroundWorkTask = Task { [weak self] in
            defer { self?.finishBackgroundWork(generation: generation, cancelTask: false) }

            await withTaskGroup(of: Void.self) { group in
                group.addTask { await away.value }
                if let homeCacheTask {
                    group.addTask {
                        await homeCacheTask.value
                    }
                }
                if let taskCacheTask {
                    group.addTask { await taskCacheTask.value }
                }
                group.addTask {
                    await draftStore.flushCloud()
                    guard !Task.isCancelled else { return }
                    await draftStore.flush()
                }
            }
        }
    }

    @discardableResult
    func cancelBackgroundWork() -> Task<Void, Never>? {
        finishBackgroundWork(generation: backgroundWorkGeneration, cancelTask: true)
    }

    @discardableResult
    private func finishBackgroundWork(generation: UInt64, cancelTask: Bool) -> Task<Void, Never>? {
        guard backgroundWorkGeneration == generation else { return nil }
        let task = backgroundWorkTask
        if cancelTask {
            task?.cancel()
        }
        backgroundWorkTask = nil
        let taskId = backgroundTaskId
        backgroundTaskId = .invalid
        if taskId != .invalid {
            backgroundTasks.endTask(taskId)
        }
        return task
    }

    /// Re-parses loaded conversation timelines after an in-app language switch so tool steps and notices update immediately.
    public func reloadForLanguageChange() {
        NotificationReply.offer()
        for vm in viewModels.values {
            vm.reloadForLanguageChange()
        }
    }

    /// Registers the `hello` piggybacked-subscribe provider BEFORE starting the connection in the same Task.
    func installInitialSubscribeProvider(andStart initialPairing: StoredPairing?) {
        setupPushBridge()
        // If iOS cold-launched us in the background (e.g., silent push), stay backgrounded so we never report "focused".
        let launchedInBackground = UIApplication.shared.applicationState == .background
        if launchedInBackground && backgroundedAt == nil {
            backgroundedAt = Date()
        }
        Task { [weak self] in
            if launchedInBackground {
                await self?.connection.setBackgrounded(true)
            }
            await self?.connection.setInitialSubscribeProvider { [weak self] in
                await MainActor.run { [weak self] in
                    guard let self, let id = self.activeConversationId else { return nil }
                    return HelloSubscribe(conversation: id, since: self.viewModels[id]?.tailCursor)
                }
            }
            if let saved = initialPairing {
                await self?.connection.start(with: saved)
            }
        }
    }

    /// Reconciles local `subscribed` conversations against any subscription piggybacked onto `hello`.
    func reconcileSubscriptionsAfterWelcome(forceFull: Bool = false) async {
        let piggybacked = pendingPiggybackedSubscribeId
        pendingPiggybackedSubscribeId = nil
        if let piggybacked, !subscribed.contains(piggybacked) {
            _ = await connection.send(.unsubscribe(conversation: piggybacked))
        }
        let validPiggybacked =
            forceFull
            ? nil
            : piggybacked.flatMap { id in
                (ConversationIds.isMain(id) || conversations.contains { $0.id == id } || viewModels[id]?.info != nil)
                    ? id : nil
            }
        for id in subscribed {
            cursors.removeValue(forKey: id)
            if id == validPiggybacked {
                awaitingSnapshot.insert(id)
            } else {
                sendSubscribe(id, forceFull: forceFull)
            }
        }
        scheduleClientStateSync()
        syncPushBadgeCount()
        Task { [weak self] in
            await self?.reconcilePushRegistration()
            self?.syncPushBadgeCount()
        }
    }
}
