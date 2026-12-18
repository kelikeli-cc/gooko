import Foundation
import Testing
@testable import Gooko

/// Older history: a request for the page above what is loaded is answered, or ends with the history it was for. The list
/// asks as it appears and again after each page it shows, so a request dropped while waiting (for a snapshot, a
/// connection, being followed) left a conversation that does not fill the screen under a turn cut in half.
@MainActor
@Suite("EarlierHistory")
struct EarlierHistoryTests {
    /// One conversation as AppState lends it: its loaded history, its local cache and its host.
    @MainActor
    final class Fake {
        var earliest: Int? = 30
        var epoch: Int? = 1
        var loading = false
        var canAsk = false
        var sends = true
        var asks: [Int] = []
        var cacheReads: [Int] = []
        var cache: [Int: [ProjectedEntry]] = [:]
        lazy var history = EarlierHistory(
            ports: EarlierHistory.Ports(
                earliestSeq: { [unowned self] _ in self.earliest },
                epoch: { [unowned self] _ in self.epoch },
                isLoading: { [unowned self] _ in self.loading },
                setLoading: { [unowned self] _, loading in self.loading = loading },
                canAskHost: { [unowned self] _ in self.canAsk },
                readCache: { [unowned self] _, epoch, _, _ in
                    self.cacheReads.append(epoch)
                    return self.cache[epoch]
                },
                askHost: { [unowned self] _, beforeSeq, _ in
                    self.asks.append(beforeSeq)
                    return self.sends
                },
                prepend: { [unowned self] _, entries in
                    if let first = entries.first?.seq { self.earliest = first }
                    self.loading = false
                }
            ))
    }

    private func page(_ range: ClosedRange<Int>) -> [ProjectedEntry] {
        range.map { .assistant(ProjectedAssistantEntry(seq: $0, id: "e\($0)", parts: [.text(text: "step")])) }
    }

    private func settle() async {
        for _ in 0..<20 { await Task.yield() }
    }

    @Test("Asked for while the snapshot is on its way, the page is asked of the host once it is in, unchanged or not")
    func waitsForTheSnapshot() async {
        let fake = Fake()
        fake.epoch = nil
        fake.history.ask("c")
        await settle()
        #expect(fake.asks.isEmpty)
        fake.canAsk = true
        fake.history.advance("c")
        await settle()
        #expect(fake.asks == [30])
        #expect(fake.loading)
        await fake.history.answered("c", entries: page(1...29))
        #expect(fake.earliest == 1)
        #expect(!fake.loading)
    }

    @Test(
        "Asked for offline after the cache missed, the page is asked of the host once back in sync; the cache is read once per epoch"
    )
    func offlineThenBack() async {
        let fake = Fake()
        fake.history.ask("c")
        fake.history.ask("c")
        await settle()
        fake.history.ask("c")
        await settle()
        #expect(fake.cacheReads == [1])
        #expect(fake.asks.isEmpty)
        fake.canAsk = true
        fake.history.advanceAll()
        await settle()
        #expect(fake.cacheReads == [1])
        #expect(fake.asks == [30])
    }

    @Test("Asked of the host when the connection went, the page is asked again once connected and in sync")
    func connectionWent() async {
        let fake = Fake()
        fake.epoch = nil
        fake.canAsk = true
        fake.history.ask("c")
        await settle()
        #expect(fake.loading)
        fake.history.disconnected()
        #expect(!fake.loading)
        fake.canAsk = false
        fake.history.ask("c")
        await settle()
        fake.canAsk = true
        fake.history.advance("c")
        await settle()
        #expect(fake.asks == [30, 30])
    }

    @Test("Not sent, the connection going before its status said so, the page is kept and asked for once back in sync")
    func notSent() async {
        let fake = Fake()
        fake.epoch = nil
        fake.canAsk = true
        fake.sends = false
        fake.history.ask("c")
        await settle()
        #expect(!fake.loading)
        fake.sends = true
        fake.history.advance("c")
        await settle()
        #expect(fake.asks == [30, 30])
        #expect(fake.loading)
    }

    @Test("Found in the cache for an epoch a snapshot then replaced, the page is read again for the new one")
    func cacheEpochReplaced() async {
        let fake = Fake()
        fake.cache = [1: page(1...29), 2: page(1...29)]
        fake.epoch = 1
        fake.history.ask("c")
        fake.epoch = 2
        await settle()
        #expect(fake.cacheReads == [1, 2])
        #expect(fake.earliest == 1)
        #expect(fake.asks.isEmpty)
    }

    @Test("A late answer for an older top is set aside without ending the request asked for the new one")
    func lateAnswerSetAside() async {
        let fake = Fake()
        fake.epoch = nil
        fake.canAsk = true
        fake.history.ask("c")
        await settle()
        // A snapshot of a new epoch replaced the history: the request for the page above seq 30 ends with it.
        fake.earliest = 60
        fake.history.advance("c")
        #expect(!fake.loading)
        fake.history.ask("c")
        await settle()
        #expect(fake.asks == [30, 60])
        await fake.history.answered("c", entries: page(1...29))
        #expect(fake.loading, "the request for the new top was ended by an answer for the old one")
        #expect(fake.earliest == 60)
        await fake.history.answered("c", entries: page(1...59))
        #expect(fake.earliest == 1)
        #expect(!fake.loading)
    }

    @Test("Asked for before the conversation is followed, the page waits for it")
    func waitsToBeFollowed() async {
        let fake = Fake()
        fake.epoch = nil
        fake.history.ask("c")
        await settle()
        #expect(fake.asks.isEmpty)
        fake.canAsk = true
        fake.history.advance("c")
        await settle()
        #expect(fake.asks == [30])
    }
}
