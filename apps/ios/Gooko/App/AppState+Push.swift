import Foundation

extension AppState {
    var subscribed: Set<String> { Set(subscriptionStack) }
    var activeConversationId: String? { subscriptionStack.last }

    public func subscribe(conversation id: String) {
        let vm = viewModel(for: id)
        touchLRU(id)
        let wasSubscribed = subscribed.contains(id)
        subscriptionStack.append(id)
        handoff.show(activeConversationId)
        if !vm.loaded {
            let cache = historyCache
            Task { [weak vm] in
                guard let slice = await cache.loadLatest(conversation: id, limit: 100), let vm else { return }
                await vm.applyCachedSnapshot(slice)
            }
        }
        if connectionStatus == .connected {
            if !wasSubscribed {
                sendSubscribe(id)
            }
            scheduleClientStateSync()
        }
        // The list asks for older history as it appears, maybe before it is followed: that waited for this.
        earlierHistory.advance(id)
    }

    public func unsubscribe(conversation id: String) {
        if let idx = subscriptionStack.firstIndex(of: id) {
            subscriptionStack.remove(at: idx)
        }
        handoff.show(activeConversationId)
        // Keep the live subscription intact when another view (e.g., same-conversation search jump) still holds it.
        guard !subscribed.contains(id) else {
            if connectionStatus == .connected {
                scheduleClientStateSync()
            }
            return
        }
        awaitingSnapshot.remove(id)
        earlierHistory.drop(id)
        cursors.removeValue(forKey: id)
        pruneLRUViews()
        if connectionStatus == .connected {
            Task { [weak self] in
                _ = await self?.connection.send(.unsubscribe(conversation: id))
            }
            scheduleClientStateSync()
        }
    }

    func setupPushBridge() {
        let bridge = PushBridge.shared
        bridge.onTokenUpdated = { [weak self] tokenHex in
            guard let self else { return }
            self.pushManager.updateDeviceToken(tokenHex)
            Task { await self.reconcilePushRegistration() }
        }
        bridge.onRegistrationError = { [weak self] message in
            self?.pushManager.recordRegistrationError(message)
        }
        bridge.onOpenConversation = { [weak self] conversationId in
            self?.pendingDeepLinkConversationId = conversationId
        }
        bridge.isViewingConversation = { [weak self] conversationId in
            self?.activeConversationId == conversationId
        }

        if let existingToken = bridge.latestDeviceTokenHex {
            pushManager.updateDeviceToken(existingToken)
        }
        if let regError = bridge.lastRegistrationError {
            pushManager.recordRegistrationError(regError)
        }
        if let pendingConversation = bridge.consumePendingConversationId() {
            pendingDeepLinkConversationId = pendingConversation
        }
    }

    public func enablePushNotifications() async -> Bool {
        let granted = await pushManager.requestPermissionAndRegister()
        if granted {
            await reconcilePushRegistration()
        }
        return granted
    }

    func reconcilePushRegistration() async {
        guard connectionStatus == .connected,
            let deviceId = selfInfo?.deviceId ?? pairing?.deviceId
        else {
            return
        }
        await pushManager.reconcile(
            deviceId: deviceId,
            hostPush: hostInfo?.push ?? pushManager.hostPush,
            selfPush: selfInfo?.push
        ) { [weak self] params in
            guard let self else { return nil }
            return try await self.request(method: "register_push", params: params, timeout: .seconds(12))
        }
        if let status = pushManager.serverStatus {
            selfInfo?.push = status
        }
    }

    func syncPushBadgeCount() {
        let count = TaskInbox.iconBadgeCount(conversations: conversations, tasks: tasks)
        pushManager.syncBadge(unreadCount: count)
    }

    /// Serializes `set_client_state` RPCs so rapid subscribe/unsubscribe/background transitions never arrive out of order.
    func scheduleClientStateSync() {
        let prev = clientStateTask
        clientStateTask = Task { [weak self] in
            await prev?.value
            guard !Task.isCancelled else { return }
            await self?.sendClientActiveState()
        }
    }

    func sendClientActiveState(_ explicitActive: Bool? = nil) async {
        guard connectionStatus == .connected else { return }
        let active = explicitActive ?? (backgroundedAt == nil)
        if active && backgroundedAt != nil { return }
        let convId = active ? activeConversationId : nil
        _ = await connection.send(
            .request(
                key: UUID().uuidString,
                method: "set_client_state",
                params: [
                    "state": .string(active ? "focused" : "away"),
                    "conversationId": convId.map(JSONValue.string) ?? .null,
                ]
            )
        )
    }
}
