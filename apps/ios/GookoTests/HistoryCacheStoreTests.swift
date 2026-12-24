import Foundation
import Testing
@testable import Gooko

@Suite("HistoryCacheStore SQLite range & hole cache")
struct HistoryCacheStoreTests {
    private func makeEntries(_ range: ClosedRange<Int>, padding: String = "") -> [ProjectedEntry] {
        range.map { seq in
            if seq % 2 == 1 {
                return .user(ProjectedUserEntry(seq: seq, id: "e-\(seq)", text: "msg \(seq)\(padding)"))
            }
            return .assistant(
                ProjectedAssistantEntry(seq: seq, id: "e-\(seq)", parts: [.text(text: "msg \(seq)\(padding)")]))
        }
    }

    @Test("Disjoint saves preserve a hole, detect misses, and merge cleanly once the hole is filled")
    func holeDetectionAndRangeMerging() async throws {
        let store = HistoryCacheStore(databaseURL: nil)

        // Yesterday: cached seq 10...20. Today: snapshot brings seq 40...50.
        await store.save(conversation: "c1", epoch: 1, entries: makeEntries(10...20), total: 20)
        await store.save(conversation: "c1", epoch: 1, entries: makeEntries(40...50), total: 50)

        let rangesBefore = await store.cachedRanges(conversation: "c1", epoch: 1)
        #expect(rangesBefore.count == 2)
        #expect(rangesBefore[0].minSeq == 10 && rangesBefore[0].maxSeq == 20)
        #expect(rangesBefore[1].minSeq == 40 && rangesBefore[1].maxSeq == 50)

        // Cold start loads only the newest contiguous range (40...50), never jumping across the hole.
        let latest = try #require(await store.loadLatest(conversation: "c1", limit: 30))
        #expect(latest.epoch == 1)
        #expect(latest.total == 50)
        #expect(latest.entries.map(\.seq) == Array(40...50))

        // Scrolling above 40 hits the hole [21...39] -> cache returns nil so caller fetches from host.
        let miss = await store.loadOlder(conversation: "c1", epoch: 1, beforeSeq: 40, limit: 20)
        #expect(miss == nil)

        // Filling the hole merges all three segments into a single contiguous range [10...50].
        await store.save(conversation: "c1", epoch: 1, entries: makeEntries(21...39))
        let rangesAfter = await store.cachedRanges(conversation: "c1", epoch: 1)
        #expect(rangesAfter.count == 1)
        #expect(rangesAfter[0].minSeq == 10 && rangesAfter[0].maxSeq == 50)

        // Now scrolling above 40 hits local SQLite directly across the previously disconnected segment.
        let hit = try #require(await store.loadOlder(conversation: "c1", epoch: 1, beforeSeq: 40, limit: 25))
        #expect(hit.map(\.seq) == Array(15...39))

        let hitRest = try #require(await store.loadOlder(conversation: "c1", epoch: 1, beforeSeq: 15, limit: 25))
        #expect(hitRest.map(\.seq) == Array(10...14))
    }

    @Test("Epoch change atomically clears stale entries and ranges")
    func epochResetClearsStaleData() async throws {
        let store = HistoryCacheStore(databaseURL: nil)
        await store.save(conversation: "c1", epoch: 1, entries: makeEntries(1...30), total: 30)
        #expect(await store.cachedRanges(conversation: "c1", epoch: 1).count == 1)

        await store.save(conversation: "c1", epoch: 2, entries: makeEntries(1...5), total: 5)
        #expect(await store.cachedRanges(conversation: "c1", epoch: 1).isEmpty)
        let ranges = await store.cachedRanges(conversation: "c1", epoch: 2)
        #expect(ranges.count == 1 && ranges[0].minSeq == 1 && ranges[0].maxSeq == 5)

        let latest = try #require(await store.loadLatest(conversation: "c1", limit: 20))
        #expect(latest.epoch == 2)
        #expect(latest.entries.map(\.seq) == Array(1...5))
    }

    @Test("After the host restarts (its epochs start again from 0) new messages are still cached")
    func lowerEpochAfterHostRestartIsCached() async throws {
        let store = HistoryCacheStore(databaseURL: nil)
        await store.save(conversation: "c1", epoch: 5, entries: makeEntries(1...30), total: 30)
        await store.save(conversation: "c1", epoch: 0, entries: makeEntries(1...31), total: 31)
        let latest = try #require(await store.loadLatest(conversation: "c1", limit: 50))
        #expect(latest.epoch == 0)
        #expect(latest.entries.last?.seq == 31)
    }

    @Test("A reconnect's delta under a new epoch keeps the cached history and adds to it")
    func deltaUnderNewEpochKeepsCache() async throws {
        let store = HistoryCacheStore(databaseURL: nil)
        await store.save(conversation: "c1", epoch: 5, entries: makeEntries(1...30), total: 30)
        await store.adoptEpoch(conversation: "c1", epoch: 0)
        await store.save(conversation: "c1", epoch: 0, entries: makeEntries(31...31), total: 31)
        let latest = try #require(await store.loadLatest(conversation: "c1", limit: 50))
        #expect(latest.epoch == 0)
        #expect(latest.entries.map(\.seq) == Array(1...31))
        // An empty delta too: older pages are still found under the epoch the view now has.
        await store.adoptEpoch(conversation: "c1", epoch: 1)
        #expect(
            await store.loadOlder(conversation: "c1", epoch: 1, beforeSeq: 31, limit: 10)?.map(\.seq) == Array(21...30))
    }

    @Test("Budget pruning evicts least-recently-used conversations while keeping the active one intact")
    func lruEvictionUnderByteBudget() async throws {
        let store = HistoryCacheStore(databaseURL: nil, maxBytes: 8_000)
        let pad = String(repeating: "x", count: 400)

        await store.save(conversation: "old-conv", epoch: 1, entries: makeEntries(1...12, padding: pad), total: 12)
        try? await Task.sleep(for: .milliseconds(5))
        // Trigger prune on active-conv by writing a batch that pushes total bytes over budget.
        for i in 1...20 {
            await store.save(conversation: "active-conv", epoch: 1, entries: makeEntries(i...i, padding: pad), total: i)
        }

        let oldLatest = await store.loadLatest(conversation: "old-conv", limit: 10)
        let activeLatest = await store.loadLatest(conversation: "active-conv", limit: 10)
        #expect(oldLatest == nil, "LRU inactive conversation should be evicted when over budget")
        #expect(activeLatest != nil, "Active conversation should remain cached")

        await store.clearAll()
        #expect(await store.totalCachedBytes() == 0)
        #expect(await store.loadLatest(conversation: "active-conv", limit: 10) == nil)
    }

    @MainActor
    @Test(
        "ConversationViewModel hydrates from disk cache and stitches overlapping live snapshots without losing older pages"
    )
    func viewModelCacheHydrationAndEpochGuard() async throws {
        let vm = ConversationViewModel(id: "c1")
        let cached = CachedHistorySlice(epoch: 3, total: 60, entries: makeEntries(21...50))
        await vm.applyCachedSnapshot(cached)

        #expect(vm.loaded)
        #expect(vm.isFromCache)
        #expect(vm.epoch == 3)
        #expect(vm.earliestSeq == 21)
        #expect(vm.displayItems.count == 30)

        // Live snapshot on the SAME epoch overlaps 41...60 -> preserves cached 21...40!
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "c1",
                epoch: 3,
                seq: 60,
                entries: makeEntries(41...60),
                total: 60,
                state: .idle,
                draft: .empty,
                interrupted: []
            ))
        #expect(!vm.isFromCache)
        #expect(vm.earliestSeq == 21)
        #expect(vm.displayItems.count == 40)

        // Live snapshot on a NEW epoch must discard old-epoch entries even if seq numbers overlap.
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "c1",
                epoch: 4,
                seq: 50,
                entries: makeEntries(41...50),
                total: 50,
                state: .idle,
                draft: .empty,
                interrupted: []
            ))
        #expect(vm.epoch == 4)
        #expect(vm.earliestSeq == 41)
        #expect(vm.displayItems.count == 10)
    }

    @MainActor
    @Test("AppState serves cached latest and older history pages offline from SQLite")
    func appStateOfflineCachedPagination() async throws {
        let cache = HistoryCacheStore(databaseURL: nil)
        await cache.save(conversation: "gooko", epoch: 1, entries: makeEntries(1...130), total: 130)

        let appState = AppState(historyCache: cache)
        // Offline by default (`unpaired`): subscribing still hydrates the latest 100 entries from SQLite.
        appState.subscribe(conversation: "gooko")
        let vm = appState.viewModel(for: "gooko")
        for _ in 0..<40 where !vm.loaded {
            try? await Task.sleep(for: .milliseconds(15))
        }
        #expect(vm.loaded)
        #expect(vm.earliestSeq == 31)
        #expect(vm.displayItems.count == 100)

        // Scrolling up offline loads the remaining 1...30 straight from SQLite.
        appState.loadOlderHistory(for: "gooko")
        for _ in 0..<40 where vm.earliestSeq != 1 {
            try? await Task.sleep(for: .milliseconds(15))
        }
        #expect(vm.earliestSeq == 1)
        #expect(vm.displayItems.count == 130)
        #expect(!vm.loadingHistory)
    }

    @Test("Single long-running conversation trims oldest front entries when exceeding byte budget")
    func singleConversationFrontTrimUnderBudget() async throws {
        // Keep maxBytes tight so 260 padded entries exceed it while keeping the newest 200 entries intact.
        let store = HistoryCacheStore(databaseURL: nil, maxBytes: 40_000)
        let pad = String(repeating: "a", count: 220)
        // Save in two large batches (>256KB trigger or >=20 writes) so prune runs deterministically.
        await store.save(conversation: "main", epoch: 1, entries: makeEntries(1...240, padding: pad), total: 240)
        for seq in 241...260 {
            await store.save(conversation: "main", epoch: 1, entries: makeEntries(seq...seq, padding: pad), total: seq)
        }

        let ranges = await store.cachedRanges(conversation: "main", epoch: 1)
        #expect(ranges.count == 1)
        #expect(
            ranges[0].minSeq > 1, "oldest front entries should be trimmed when a single conversation exceeds budget")
        #expect(ranges[0].maxSeq == 260)
        #expect(ranges[0].maxSeq - ranges[0].minSeq + 1 >= 200, "newest 200 entries must be preserved")

        // Ensure `loadOlder` respects the new trimmed minSeq boundary (no false hit into evicted entries).
        let miss = await store.loadOlder(conversation: "main", epoch: 1, beforeSeq: ranges[0].minSeq, limit: 20)
        #expect(miss == nil)
    }

    @MainActor
    @Test("Off-main prependHistory preserves concurrent live streaming state and draft tokens")
    func offMainPrependPreservesLiveStreaming() async throws {
        let vm = ConversationViewModel(id: "c-stream")
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "c-stream",
                epoch: 1,
                seq: 40,
                entries: makeEntries(21...40),
                total: 40,
                state: ConversationState(running: true, streaming: true, model: nil, thinkingLevel: nil),
                draft: .empty,
                interrupted: []
            ))

        let prependTask = Task {
            await vm.prependHistoryOffMain(makeEntries(1...20))
        }
        // Simulate streaming tokens arriving concurrently while off-main parsing is running.
        vm.applyLiveEvent(
            .object([
                "type": .string("message_update"),
                "assistantMessageEvent": .object([
                    "type": .string("text_delta"),
                    "contentIndex": .number(0),
                    "delta": .string("正在流式输出"),
                ]),
            ]))
        await prependTask.value
        for _ in 0..<20 where vm.draftSegments.isEmpty {
            try? await Task.sleep(for: .milliseconds(20))
        }

        #expect(vm.earliestSeq == 1)
        #expect(vm.displayItems.count == 40)
        #expect(vm.state.streaming)
        #expect(!vm.draftSegments.isEmpty, "concurrent streaming draft must not be clobbered by off-main prepend")
    }

    @Test("Offline search finds file paths and URLs containing slashes")
    func offlineSearchFindsSlashesAndUrls() async {
        let store = HistoryCacheStore(databaseURL: nil)
        let entry = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 1,
                id: "e-slash",
                timestamp: 1_795_852_800_000,
                parts: [.text(text: "查看 src/main.ts 以及 https://github.com/org/repo 里的说明。")]
            ))
        await store.save(conversation: "c-url", epoch: 1, entries: [entry], total: 1)

        let (pathHits, _) = await store.searchLocal(query: "src/main.ts", conversationId: "c-url")
        #expect(pathHits.count == 1)
        #expect(pathHits.first?.seq == 1)

        let (urlHits, _) = await store.searchLocal(query: "https://github.com/org/repo", conversationId: "c-url")
        #expect(urlHits.count == 1)
        #expect(urlHits.first?.seq == 1)
    }

    @Test("Offline search finds a wake-up by its command, what that printed, and a task's title")
    func offlineSearchFindsWakeUps() async {
        let store = HistoryCacheStore(databaseURL: nil)
        let job = JobOutcomeDetail(
            id: "job_1", description: "Build the installer", outcome: "exited with code 1", exitCode: 1, failed: true,
            tail: "ENOSPC: no space left")
        let entries: [ProjectedEntry] = [
            .trigger(
                ProjectedTriggerEntry(
                    seq: 1, id: "e1", intent: "job", name: "Background command", absorb: true,
                    line: .job(name: "Build the installer", code: 1, failed: true),
                    details: .job(jobs: [job], failed: true), body: "")),
            .trigger(
                ProjectedTriggerEntry(
                    seq: 2, id: "e2", intent: "handover", name: "Task handed over", absorb: false,
                    line: .handover(name: "Compare prices", project: "acme-app"), body: "")),
        ]
        await store.save(conversation: "c-wake", epoch: 1, entries: entries, total: 2)
        for (query, seq) in [("installer", 1), ("ENOSPC", 1), ("Compare prices", 2)] {
            let (hits, _) = await store.searchLocal(query: query, conversationId: "c-wake")
            #expect(hits.map(\.seq) == [seq], "\(query)")
        }
    }

    @Test("replaceEntries updates existing rows and mediaRev in place without inserting holes")
    func replaceEntriesUpdatesInPlaceWithoutHoles() async throws {
        let store = HistoryCacheStore(databaseURL: nil)
        let fid = String(repeating: "a", count: 64)
        let initial = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 1, id: "a1", parts: [.text(text: "See ![shot](gooko://pending?path=%2Ftmp%2Fs.png)")]))
        await store.save(conversation: "c-upd", epoch: 2, entries: [initial], total: 1, mediaRev: 1)

        let updatedFile = FileObject(
            id: fid, name: "architecture-diagram.png", mediaType: "image/png", size: 4096, width: 800, height: 600,
            sourcePath: "/tmp/s.png")
        let updated = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 1, id: "a1", parts: [.text(text: "See ![shot](gooko://files/\(fid))")],
                files: [fid: updatedFile], embeddedFileIds: [fid]))
        let missingSeq = ProjectedEntry.assistant(
            ProjectedAssistantEntry(seq: 99, id: "a99", parts: [.text(text: "must not insert hole")]))

        await store.replaceEntries(conversation: "c-upd", epoch: 2, entries: [updated, missingSeq], mediaRev: 4)

        let slice = try #require(await store.loadLatest(conversation: "c-upd", limit: 10))
        #expect(slice.mediaRev == 4)
        #expect(slice.entries.count == 1)
        #expect(await store.cachedRanges(conversation: "c-upd", epoch: 2).map { [$0.minSeq, $0.maxSeq] } == [[1, 1]])
        if case .assistant(let a) = slice.entries.first {
            #expect(a.files?[fid]?.name == "architecture-diagram.png")
        } else {
            Issue.record("Expected updated assistant entry")
        }

        // Updated search index now finds the newly ingested filename.
        let (fileHits, _) = await store.searchLocal(query: "architecture-diagram.png", conversationId: "c-upd")
        #expect(fileHits.count == 1)
        #expect(fileHits.first?.seq == 1)
    }
}
