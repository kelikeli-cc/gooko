import Foundation

struct PendingMarkRead {
    var inFlight: Int
    var baselineUpdatedAt: Double
    var generation: UInt64
    /// It was unread, here or as the host sent it meanwhile: only then does a failed request make it unread again.
    var wasUnread: Bool
}

extension AppState {
    public func markRead(conversation id: String) {
        // Never mark a conversation read while backgrounded/locked (would falsely cancel deferred pushes).
        guard backgroundedAt == nil else { return }
        markAllRead(conversations: [id])
    }

    /// Marks one or more conversations read immediately in local state (when connected) and syncs each `conversations.markRead` RPC
    /// to the host without flickering intermediate broadcasts or swallowing newer replies that arrive in flight.
    public func markAllRead(conversations ids: [String]) {
        guard backgroundedAt == nil else { return }
        var uniqueIds: [String] = []
        var seen: Set<String> = []
        for id in ids where seen.insert(id).inserted {
            uniqueIds.append(id)
        }
        guard !uniqueIds.isEmpty else { return }

        for id in uniqueIds {
            pushManager.clearDeliveredNotifications(for: id)
        }
        guard connectionStatus == .connected else { return }

        let gen = markReadGeneration
        for id in uniqueIds {
            var baseline: Double = 0
            var wasUnread = false
            if let idx = conversations.firstIndex(where: { $0.id == id }) {
                baseline = conversations[idx].updatedAt
                if conversations[idx].unread {
                    wasUnread = true
                    conversations[idx].unread = false
                }
            }
            if var existing = pendingMarkReads[id], existing.generation == gen {
                existing.inFlight += 1
                existing.baselineUpdatedAt = max(existing.baselineUpdatedAt, baseline)
                existing.wasUnread = existing.wasUnread || wasUnread
                pendingMarkReads[id] = existing
            } else {
                pendingMarkReads[id] = PendingMarkRead(
                    inFlight: 1, baselineUpdatedAt: baseline, generation: gen, wasUnread: wasUnread)
            }
        }

        for id in uniqueIds {
            Task { [weak self] in
                guard let self else { return }
                let failed: Bool
                do {
                    _ = try await self.request(method: .conversationsMarkRead, params: ["id": .string(id)])
                    failed = false
                } catch {
                    failed = true
                }
                self.finishPendingMarkRead(id: id, generation: gen, failed: failed)
            }
        }
    }

    func resetPendingMarkReads() {
        markReadGeneration &+= 1
        pendingMarkReads.removeAll()
    }

    /// The list as the server sent it. One that is open and leaves it (its folder was put away, its assistant removed)
    /// keeps saying what it was.
    func setConversations(_ next: [ConversationInfo]) {
        let listed = Set(next.map(\.id))
        for var was in conversations where !listed.contains(was.id) && subscribed.contains(was.id) {
            was.setup = "archived"
            was.running = false
            viewModels[was.id]?.setInfo(was)
        }
        conversations = applyingPendingMarkRead(next)
    }

    func applyingPendingMarkRead(_ list: [ConversationInfo]) -> [ConversationInfo] {
        guard !pendingMarkReads.isEmpty else { return list }
        return list.map { conv in
            guard conv.unread, let entry = pendingMarkReads[conv.id], conv.updatedAt <= entry.baselineUpdatedAt else {
                return conv
            }
            pendingMarkReads[conv.id]?.wasUnread = true
            var copy = conv
            copy.unread = false
            return copy
        }
    }

    private func finishPendingMarkRead(id: String, generation: UInt64, failed: Bool) {
        guard var entry = pendingMarkReads[id], entry.generation == generation else { return }
        entry.inFlight -= 1
        if entry.inFlight > 0 {
            pendingMarkReads[id] = entry
            return
        }
        pendingMarkReads.removeValue(forKey: id)
        if failed, entry.wasUnread, connectionStatus == .connected,
            let idx = conversations.firstIndex(where: { $0.id == id }),
            conversations[idx].updatedAt <= entry.baselineUpdatedAt,
            !conversations[idx].unread
        {
            conversations[idx].unread = true
        }
    }
}
