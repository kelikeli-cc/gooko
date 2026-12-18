import Foundation

/// Older history: the one owner of every request for the page above what a conversation has loaded, as on the desktop
/// (apps/desktop/src/clientEarlier.ts). A request is never dropped: it waits for what would answer it (the local cache,
/// being followed, a connection, the snapshot on its way) and ends only when it is answered, when the history it was for
/// changes underneath it, or when the host does not answer in time (which ends `loadingHistory`, so the list asks again).
/// One that could not be sent is kept, and a late answer for an older top is set aside without ending the current one.
@MainActor
final class EarlierHistory {
    /// What `AppState` lends: its views, its local cache and its host.
    struct Ports {
        var earliestSeq: @MainActor (String) -> Int?
        var epoch: @MainActor (String) -> Int?
        var isLoading: @MainActor (String) -> Bool
        var setLoading: @MainActor (String, Bool) -> Void
        /// Whether the host answers for this conversation now: followed (or archived), connected, no snapshot on its way.
        var canAskHost: @MainActor (String) -> Bool
        var readCache:
            @MainActor (_ id: String, _ epoch: Int, _ beforeSeq: Int, _ limit: Int) async -> [ProjectedEntry]?
        var askHost: @MainActor (_ id: String, _ beforeSeq: Int, _ limit: Int) async -> Bool
        var prepend: @MainActor (_ id: String, _ entries: [ProjectedEntry]) async -> Void
    }

    static let pageLimit = 160
    static let replyTimeout: Duration = .seconds(15)

    private enum Stage { case waiting, cache, host }

    /// The page before `beforeSeq` asked for. `cache`: being read from local SQLite; `host`: asked of the host;
    /// `waiting`: for what would answer it (the cache once more with another epoch, being followed, connected, the snapshot).
    private final class Page {
        let beforeSeq: Int
        var stage = Stage.waiting
        /// The epoch the local cache was last read for (read again for another).
        var cacheEpoch: Int?
        var timeout: Task<Void, Never>?
        init(beforeSeq: Int) { self.beforeSeq = beforeSeq }
    }

    private let ports: Ports
    private var pages: [String: Page] = [:]

    init(ports: Ports) {
        self.ports = ports
    }

    /// Asks for the page above what is loaded. Safe to ask again and at any time.
    func ask(_ id: String) {
        guard let oldest = ports.earliestSeq(id), oldest > 1 else { return }
        if pages[id]?.beforeSeq != oldest {
            drop(id)
            pages[id] = Page(beforeSeq: oldest)
        }
        advance(id)
    }

    /// Moves a request on as far as it can go now: called wherever what it waits for may have come.
    func advance(_ id: String) {
        guard let page = pages[id] else { return }
        guard ports.earliestSeq(id) == page.beforeSeq else {
            drop(id)
            return
        }
        switch page.stage {
        case .cache:
            return
        case .host:
            // A snapshot that kept the history as it was cleared the spinner of a request still on its way.
            if !ports.isLoading(id) { ports.setLoading(id, true) }
            return
        case .waiting:
            break
        }
        let ports = self.ports
        // Pages seen before come from local SQLite, without a spinner, online or not.
        if let epoch = ports.epoch(id), page.cacheEpoch != epoch {
            page.stage = .cache
            page.cacheEpoch = epoch
            Task { [weak self] in
                let cached = await ports.readCache(id, epoch, page.beforeSeq, Self.pageLimit)
                await self?.cacheAnswered(id, page, epoch, cached ?? [])
            }
            return
        }
        // A snapshot on its way may replace what is loaded: the page above it is asked for once it is in.
        guard ports.canAskHost(id) else { return }
        page.stage = .host
        ports.setLoading(id, true)
        page.timeout?.cancel()
        page.timeout = Task { [weak self] in
            try? await Task.sleep(for: Self.replyTimeout)
            guard !Task.isCancelled else { return }
            self?.noAnswer(id, page)
        }
        Task { [weak self] in
            let sent = await ports.askHost(id, page.beforeSeq, Self.pageLimit)
            if !sent { self?.notSent(id, page) }
        }
    }

    func advanceAll() {
        for id in Array(pages.keys) { advance(id) }
    }

    /// The host's answer to a `history` request. A page for an older top (a snapshot replaced it meanwhile) is set aside
    /// without ending the request asked now; one that joins is prepended, and an empty one just ends the request.
    func answered(_ id: String, entries: [ProjectedEntry]) async {
        let earliest = ports.earliestSeq(id)
        if let last = entries.last?.seq, let earliest, last + 1 != earliest { return }
        if let page = pages[id], page.stage == .host {
            page.timeout?.cancel()
            pages[id] = nil
        }
        guard !entries.isEmpty, earliest != nil else {
            ports.setLoading(id, false)
            return
        }
        await ports.prepend(id, entries)
        advance(id)
    }

    /// The connection went: what was asked of the host over it waits to be asked again once connected and in sync.
    func disconnected() {
        for (id, page) in pages where page.stage == .host {
            page.stage = .waiting
            page.timeout?.cancel()
            ports.setLoading(id, false)
        }
    }

    /// Forgets a request; one asked of the host stops showing as loading.
    func drop(_ id: String) {
        guard let page = pages.removeValue(forKey: id) else { return }
        page.timeout?.cancel()
        if page.stage == .host { ports.setLoading(id, false) }
    }

    /// Forgets a request whose view is gone, without touching the view.
    func forget(_ id: String) {
        pages.removeValue(forKey: id)?.timeout?.cancel()
    }

    func clear() {
        for page in pages.values { page.timeout?.cancel() }
        pages.removeAll()
    }

    private func cacheAnswered(_ id: String, _ page: Page, _ epoch: Int, _ cached: [ProjectedEntry]) async {
        guard pages[id] === page, page.stage == .cache else { return }
        if !cached.isEmpty, ports.earliestSeq(id) == page.beforeSeq, ports.epoch(id) == epoch {
            // Kept until it is on screen, so the list asking again meanwhile does not read it twice.
            await ports.prepend(id, cached)
            if pages[id] === page { pages[id] = nil }
            return
        }
        page.stage = .waiting
        advance(id)
    }

    /// No answer in time: ended, and the list, which has seen it loading, sees it stop and asks again.
    private func noAnswer(_ id: String, _ page: Page) {
        guard pages[id] === page, page.stage == .host else { return }
        drop(id)
    }

    /// Not sent (the connection is going, before its status says so): kept, and asked again once connected and in sync.
    private func notSent(_ id: String, _ page: Page) {
        guard pages[id] === page, page.stage == .host else { return }
        page.stage = .waiting
        page.timeout?.cancel()
        ports.setLoading(id, false)
    }
}
