import Foundation

/// Where home's lists are kept between launches (shown before the host answers, like Telegram's local-first chat
/// list): the conversations, projects and assistants in one file, the tasks beside it.
extension AppState {
    /// One file per pairing, so a new pairing (another host) never shows the previous host's list.
    func homeCacheURL(for pairing: StoredPairing?) -> URL? {
        guard let deviceId = pairing?.deviceId, !deviceId.isEmpty else { return nil }
        let safe = deviceId.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) || $0 == "-" }
        let base =
            FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("gooko-home-\(String(String.UnicodeScalarView(safe))).json")
    }

    /// Where this pairing's tasks are kept: beside its home list.
    var taskCacheURL: URL? { homeCacheURL(for: pairing)?.appendingPathExtension("tasks") }

    private struct HomeCache: Codable {
        let conversations: [ConversationInfo]
        let projects: [ProjectInfo]
        let assistants: [AssistantInfo]
    }

    func loadHomeCache() {
        guard conversations.isEmpty,
            let url = homeCacheURL(for: pairing),
            let data = try? Data(contentsOf: url),
            let cache = try? JSONDecoder().decode(HomeCache.self, from: data)
        else { return }
        board.restore(taskCacheURL)
        conversations = cache.conversations
        projects = cache.projects
        assistants = cache.assistants
    }

    func scheduleHomeCacheSave() {
        homeCacheSaveTask?.cancel()
        homeCacheSaveTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            self?.saveHomeCacheNow()
        }
    }

    @discardableResult
    func saveHomeCacheNow() -> Task<Void, Never>? {
        homeCacheSaveTask?.cancel()
        homeCacheSaveTask = nil
        // An empty list from the host is authoritative too: keep it, rather than a stale nonempty one.
        guard let url = homeCacheURL(for: pairing) else { return nil }
        let cache = HomeCache(conversations: conversations, projects: projects, assistants: assistants)
        return enqueueHomeCacheIO {
            guard let data = try? JSONEncoder().encode(cache) else { return }
            try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    /// Chains file work so a write queued before an unpair can never land after its delete.
    @discardableResult
    func enqueueHomeCacheIO(_ operation: @escaping @Sendable () -> Void) -> Task<Void, Never> {
        let previous = homeCacheIO
        let task = Task.detached(priority: .utility) {
            await previous?.value
            operation()
        }
        homeCacheIO = task
        return task
    }
}
