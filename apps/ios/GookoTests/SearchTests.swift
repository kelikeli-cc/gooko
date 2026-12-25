import Foundation
import Testing
@testable import Gooko

@Suite("Search & Anchor History")
struct SearchTests {
    @Test("A day picked in a chat's history is whole, also when the clocks change")
    func historyDaySpan() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "America/New_York"))
        let noon = try #require(calendar.date(from: DateComponents(year: 2026, month: 11, day: 1, hour: 12)))
        let span = try #require(ChatHistorySearch(day: noon).span(calendar: calendar))
        #expect(span.upperBound - span.lowerBound == 25 * 3_600_000)
        #expect(span.lowerBound == 1_793_505_600_000)
        #expect(ChatHistorySearch().span(calendar: calendar) == nil)
    }

    @Test("Decodes SearchResponse with conversations, entities, messages, and highlights")
    func decodesSearchResponse() throws {
        let json = """
            {
              "query": "飞书",
              "tookMs": 2.4,
              "conversations": [
                {
                  "id": "sess-arch",
                  "kind": "session",
                  "title": "季度规划整理",
                  "project": "docs",
                  "branch": "docs/roadmap",
                  "archived": true,
                  "updatedAt": 1795820000000
                }
              ],
              "entities": [
                {
                  "kind": "link",
                  "key": "acme.feishu.cn/wiki/AbCdEf123",
                  "title": "季度路线图",
                  "subtitle": "acme.feishu.cn",
                  "url": "https://acme.feishu.cn/wiki/AbCdEf123",
                  "iconKind": "feishu",
                  "conversationId": "main",
                  "conversationTitle": "Gooko",
                  "conversationKind": "main",
                  "archived": false,
                  "seq": 12,
                  "entryId": "e12",
                  "timestampMs": 1795820000000,
                  "count": 2
                }
              ],
              "messages": [
                {
                  "conversationId": "main",
                  "conversationTitle": "Gooko",
                  "conversationKind": "main",
                  "archived": false,
                  "seq": 12,
                  "entryId": "e12",
                  "role": "assistant",
                  "timestampMs": 1795820000000,
                  "snippet": "整理飞书里的季度路线图",
                  "highlights": [[2, 4]]
                }
              ],
              "totalMessages": 1
            }
            """
        let decoded = try JSONDecoder().decode(SearchResponse.self, from: Data(json.utf8))
        #expect(decoded.query == "飞书")
        #expect(decoded.conversations.count == 1)
        #expect(decoded.conversations[0].archived == true)
        #expect(decoded.entities.count == 1)
        #expect(ChatLinkIcon.fromServerKind(decoded.entities[0].iconKind) == .feishu)
        #expect(decoded.messages.count == 1)
        #expect(decoded.messages[0].highlights == [[2, 4]])
        #expect(decoded.totalMessages == 1)
    }

    @Test("HistoryCacheStore searches cached entries offline with centered snippet highlights")
    func offlineLocalSearch() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
            "gooko-search-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = HistoryCacheStore(databaseURL: dir.appendingPathComponent("history.sqlite"))

        let entries: [ProjectedEntry] = [
            .user(
                ProjectedUserEntry(
                    seq: 1, id: "m1", timestamp: 1_795_849_200_000, text: "跟进一下 ENG-1234 的登录态修复")),
            .assistant(
                ProjectedAssistantEntry(
                    seq: 2, id: "m2", timestamp: 1_795_849_260_000,
                    parts: [.text(text: "已完成 ENG-1234 认证逻辑修复并推送分支")])),
        ]
        await store.save(conversation: "sess-1", epoch: 1, entries: entries, total: 2)

        let res = await store.searchLocal(
            query: "ENG-1234",
            conversationId: "sess-1",
            conversationTitles: ["sess-1": (title: "登录态修复", kind: "session", project: "alpha", archived: false)],
            limit: 10
        )
        #expect(res.totalMessages == 2)
        #expect(res.messages.count == 2)
        #expect(res.messages[0].seq == 2)
        #expect(res.messages[0].conversationTitle == "登录态修复")
        #expect(!res.messages[0].highlights.isEmpty)
        let span = res.messages[0].highlights[0]
        let ns = res.messages[0].snippet as NSString
        #expect(ns.substring(with: NSRange(location: span[0], length: span[1] - span[0])) == "ENG-1234")
    }

    @Test("Offline project search applies the project filter before capping the scan and results")
    func offlineProjectSearch() async {
        let store = HistoryCacheStore(databaseURL: nil)
        func entry(_ seq: Int) -> ProjectedEntry {
            .user(ProjectedUserEntry(seq: seq, id: "u-\(seq)", text: "shared term"))
        }
        await store.save(conversation: "target", epoch: 1, entries: [entry(1)])
        await store.save(conversation: "unrelated", epoch: 1, entries: (2...2001).map(entry))

        let titles = [
            "target": (title: "Target", kind: "session", project: Optional("alpha"), archived: false),
            "unrelated": (title: "Unrelated", kind: "session", project: Optional("beta"), archived: false),
        ]
        let global = await store.searchLocal(query: "shared", conversationTitles: titles, limit: 1)
        #expect(global.messages.map(\.conversationId) == ["unrelated"])
        let scoped = await store.searchLocal(query: "shared", conversationTitles: titles, project: "alpha", limit: 1)
        #expect(scoped.messages.map(\.conversationId) == ["target"])
    }

    @Test("A jump whose window reaches the newest message asks for what came meanwhile; one further back does not")
    @MainActor
    func windowAtTheTailGoesOnLive() async throws {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        await app.handleTransportEvent(.statusChanged(.connected))
        app.subscribe(conversation: "main")
        // There is no socket: what is asked for is given up at once.
        func givenUp() async throws {
            for _ in 0..<100 where !app.awaitingSnapshot.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
            #expect(app.awaitingSnapshot.isEmpty)
        }
        func window(hasNewer: Bool) -> HistoryAroundResponse {
            HistoryAroundResponse(
                conversation: "main", epoch: 1,
                entries: [.user(ProjectedUserEntry(seq: 10, id: "u10", text: "hello"))], total: 10, hasOlder: true,
                hasNewer: hasNewer, info: nil)
        }
        try await givenUp()
        await app.showWindow(window(hasNewer: true), conversation: "main")
        #expect(app.awaitingSnapshot.isEmpty)
        await app.showWindow(window(hasNewer: false), conversation: "main")
        #expect(app.awaitingSnapshot == ["main"])
    }

    @Test("Back from an older part, a message sent live before the snapshot is not put behind it; offline it stays")
    @MainActor
    func backToTheNewestWithoutAGap() async {
        func entry(_ seq: Int) -> ProjectedEntry {
            .user(ProjectedUserEntry(seq: seq, id: "u\(seq)", text: "message \(seq)"))
        }
        func snapshot(_ seqs: ClosedRange<Int>) -> TransportEvent {
            .message(
                .snapshot(
                    SnapshotPayload(
                        conversation: "main", epoch: 1, seq: seqs.upperBound, entries: seqs.map(entry),
                        total: seqs.upperBound, state: .idle, draft: .empty, unsent: [])))
        }
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        let vm = app.viewModel(for: "main")
        app.subscribe(conversation: "main")
        await app.handleTransportEvent(snapshot(190...200))
        await app.showWindow(
            HistoryAroundResponse(
                conversation: "main", epoch: 1, entries: (10...13).map(entry), total: 200, hasOlder: true,
                hasNewer: true, info: nil), conversation: "main")
        app.exitAnchorMode(conversation: "main")
        #expect(vm.anchorHasNewer)

        await app.handleTransportEvent(.statusChanged(.connected))
        app.exitAnchorMode(conversation: "main")
        await app.handleTransportEvent(.message(.entry(conversation: "main", epoch: 1, seq: 201, entry: entry(201))))
        #expect(vm.latestSeq == 13)
        await app.handleTransportEvent(snapshot(191...201))
        #expect(!vm.anchorHasNewer)
        #expect(vm.earliestSeq == 191)
        #expect(vm.latestSeq == 201)
    }

    @Test("ConversationViewModel preserves anchor window against live snapshots and maps seq to display item")
    @MainActor
    func anchorWindowAndSeqMapping() {
        let vm = ConversationViewModel(id: "main")
        let entries: [ProjectedEntry] = [
            .user(ProjectedUserEntry(seq: 10, id: "u10", text: "历史问题")),
            .assistant(ProjectedAssistantEntry(seq: 11, id: "a11", parts: [.text(text: "历史回答")])),
        ]
        let anchor = HistoryAroundResponse(
            conversation: "main",
            epoch: 1,
            entries: entries,
            total: 200,
            hasOlder: true,
            hasNewer: true,
            info: nil
        )
        vm.applyAnchorWindow(anchor)
        #expect(vm.anchorHasNewer == true)
        #expect(vm.earliestSeq == 10)
        #expect(vm.latestSeq == 11)
        #expect(vm.displayItemId(containingSeq: 10) == "u10")
        #expect(vm.displayItemId(containingSeq: 11) == "a11")

        // A live snapshot arriving while in anchor mode must not overwrite the jumped-to historical entries.
        let liveSnap = SnapshotPayload(
            conversation: "main",
            epoch: 1,
            seq: 200,
            entries: [
                .user(ProjectedUserEntry(seq: 200, id: "u200", text: "最新消息"))
            ],
            total: 200,
            state: .idle,
            draft: .empty,
            unsent: []
        )
        vm.applySnapshot(liveSnap)
        #expect(vm.earliestSeq == 10)
        #expect(vm.latestSeq == 11)

        // Clearing anchor mode allows subsequent snapshot to restore the live tail.
        vm.clearAnchorMode()
        vm.applySnapshot(liveSnap)
        #expect(vm.earliestSeq == 200)
        #expect(vm.latestSeq == 200)
    }

    @Test(
        "Offline local search strips Markdown and legacy trailers, indexes v12 filenames, skips toolResult, and keeps exact UTF-16 offsets"
    )
    func offlineSearchMarkdownAndUtf16Safety() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
            "gooko-search-md-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = HistoryCacheStore(databaseURL: dir.appendingPathComponent("history.sqlite"))

        let userText = "İSTANBUL 🎉 **重要** [链接](https://example.com) hello"
        let entries: [ProjectedEntry] = [
            .user(
                ProjectedUserEntry(
                    seq: 1, id: "u1", timestamp: 1_795_849_200_000, text: userText,
                    files: [
                        FileObject(
                            id: String(repeating: "f", count: 64), name: "quarterly-report.pdf",
                            mediaType: "application/pdf", size: 12)
                    ])),
            .toolResult(
                ProjectedToolResultEntry(
                    seq: 2, id: "tr2", callId: "c2", isError: false, output: "hello from toolResult")
            ),
        ]
        await store.save(conversation: "main", epoch: 1, entries: entries, total: 2)

        let res = await store.searchLocal(
            query: "hello",
            conversationId: "main",
            conversationTitles: ["main": (title: "Gooko", kind: "main", project: nil, archived: false)],
            limit: 10
        )
        #expect(res.messages.count == 1)
        let hit = res.messages[0]
        #expect(!hit.snippet.contains("**"))
        #expect(!hit.snippet.contains("gooko:files"))
        let span = try #require(hit.highlights.first)
        let ns = hit.snippet as NSString
        #expect(ns.substring(with: NSRange(location: span[0], length: span[1] - span[0])) == "hello")

        // v12 projected FileObject filenames are searchable offline.
        let fileRes = await store.searchLocal(
            query: "quarterly-report.pdf",
            conversationId: "main",
            conversationTitles: ["main": (title: "Gooko", kind: "main", project: nil, archived: false)],
            limit: 10
        )
        #expect(fileRes.messages.count == 1)
        #expect(fileRes.messages[0].seq == 1)
    }

    @Test("ConversationViewModel suppresses live drafts in anchor mode and maps entries without explicit ids")
    @MainActor
    func anchorSuppressesLiveDraftAndMapsSyntheticIds() {
        let vm = ConversationViewModel(id: "main")
        let entries: [ProjectedEntry] = [
            .user(ProjectedUserEntry(seq: 42, id: "seq-42", text: "无 id 的旧消息"))
        ]
        vm.applyAnchorWindow(
            HistoryAroundResponse(
                conversation: "main",
                epoch: 1,
                entries: entries,
                total: 100,
                hasOlder: true,
                hasNewer: true,
                info: nil
            ))
        #expect(vm.displayItemId(containingSeq: 42) == "seq-42")
        vm.applyLiveEvent(
            .object([
                "type": .string("message_update"),
                "assistantMessageEvent": .object([
                    "type": .string("text_delta"),
                    "contentIndex": .number(0),
                    "delta": .string("不应贴在旧窗口上的实时流"),
                ]),
            ]))
        #expect(vm.draftSegments.isEmpty)
    }
}
