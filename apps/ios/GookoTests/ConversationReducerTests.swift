import Foundation
import Testing
@testable import Gooko

@Suite("ConversationReducer")
struct ConversationReducerTests {
    private func decodeJSON(_ raw: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(raw.utf8))
    }

    @Test("Detects epoch change and seq gap for automatic snapshot resubscription")
    func detectsSeqGapAndEpochChange() {
        let cursor = ConversationCursor(epoch: 2, seq: 10)
        #expect(ConversationReducer.requiresResubscribe(cursor: nil, epoch: 2, seq: 11) == true)
        #expect(ConversationReducer.requiresResubscribe(cursor: cursor, epoch: 2, seq: 11) == false)
        #expect(ConversationReducer.requiresResubscribe(cursor: cursor, epoch: 2, seq: 12) == true)
        #expect(ConversationReducer.requiresResubscribe(cursor: cursor, epoch: 3, seq: 11) == true)
    }

    @Test("Transport applies a snapshot before the next consecutive live entry")
    @MainActor
    func appliesSnapshotBeforeLiveEntry() async throws {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        let vm = app.viewModel(for: "main")
        app.subscribe(conversation: "main")
        let first = ProjectedEntry.user(ProjectedUserEntry(seq: 1, id: "u1", text: "first"))
        let second = ProjectedEntry.user(ProjectedUserEntry(seq: 2, id: "u2", text: "second"))
        await app.handleTransportEvent(
            .message(
                .snapshot(
                    SnapshotPayload(
                        conversation: "main", epoch: 1, seq: 1, entries: [first], total: 1, state: .idle, draft: .empty,
                        unsent: []
                    ))))
        await app.handleTransportEvent(.message(.entry(conversation: "main", epoch: 1, seq: 2, entry: second)))
        #expect(vm.loaded)
        #expect(vm.earliestSeq == 1)
        #expect(vm.latestSeq == 2)
        #expect(vm.displayItems.count == 2)
    }

    @Test("An open conversation that leaves the list keeps its name: a finished task to write in, an assistant to read")
    @MainActor
    func leavingTheList() async {
        func conv(_ id: String, _ kind: String) -> ConversationInfo {
            ConversationInfo(
                id: id, kind: kind, title: id, cwd: "/tmp", project: nil, branch: nil, origin: "gooko", setup: "ready",
                setupStage: nil, error: nil, running: true, createdAt: 0, extraDirs: [], workspaces: nil, model: nil,
                unread: false, unsentMessage: nil, updatedAt: 0, preview: nil, lastClientDeviceId: nil, pr: nil)
        }
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        await app.handleTransportEvent(
            .message(.conversations([conv("s-1", "session"), conv("pip", "assistant"), conv("s-2", "session")])))
        app.subscribe(conversation: "s-1")
        app.subscribe(conversation: "pip")
        await app.handleTransportEvent(.message(.conversations([])))
        let task = app.viewModel(for: "s-1").info
        #expect(task?.title == "s-1")
        #expect(task?.running == false)
        #expect(task?.isReadOnly == false)
        #expect(app.viewModel(for: "pip").info?.isReadOnly == true)
        // Not open: nothing to keep.
        #expect(app.viewModel(for: "s-2").info == nil)
        // Renamed while it is not in the list: no snapshot comes for it.
        app.renamed(conversation: "s-1", to: "Fix the export")
        #expect(app.viewModel(for: "s-1").info?.title == "Fix the export")
    }

    @Test("Unpairing this device does not show the server's \"revoked\" close as an error")
    @MainActor
    func ownRevokeIsNotAnError() async {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        await app.forceRepair()
        await app.handleTransportEvent(.statusChanged(.revoked))
        #expect(app.connectionStatus == .unpaired)
    }

    @Test("Accumulates live deltas, honors authoritative _end content, and only clears draft on assistant entry")
    func enforcesDraftInvariants() throws {
        var view = ConversationViewState.empty
        view.loaded = true
        view.state = ConversationState(running: true, streaming: true, model: nil, thinkingLevel: nil)

        view = ConversationReducer.applyLiveEvent(
            try decodeJSON(
                #"{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"Hel"}}"#
            ),
            to: view
        )
        view = ConversationReducer.applyLiveEvent(
            try decodeJSON(
                #"{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"lo"}}"#
            ),
            to: view
        )
        #expect(view.draft.parts == [DraftPart(type: "text", text: "Hello")])

        // Authoritative `_end` replaces accumulated deltas cleanly.
        view = ConversationReducer.applyLiveEvent(
            try decodeJSON(
                #"{"type":"message_update","assistantMessageEvent":{"type":"text_end","contentIndex":0,"content":"Hello, world!"}}"#
            ),
            to: view
        )
        #expect(view.draft.parts == [DraftPart(type: "text", text: "Hello, world!")])

        // A user or toolResult entry MUST NOT wipe the active assistant draft.
        let toolEntry = ProjectedEntry.toolResult(
            ProjectedToolResultEntry(seq: 1, id: "tr1", callId: "c1", output: "ok"))
        view = ConversationReducer.applyEntry(toolEntry, to: view)
        #expect(view.draft.parts == [DraftPart(type: "text", text: "Hello, world!")])

        // Persisted assistant entry clears the streamed blocks.
        let assistantEntry = ProjectedEntry.assistant(
            ProjectedAssistantEntry(seq: 2, id: "a1", parts: [.text(text: "Hello, world!")]))
        view = ConversationReducer.applyEntry(assistantEntry, to: view)
        #expect(view.draft.parts.isEmpty)
    }

    @Test("Prepends history while deduplicating overlapping sequence numbers")
    func deduplicatesHistory() throws {
        var view = ConversationViewState.empty
        let e2 = ProjectedEntry.user(ProjectedUserEntry(seq: 2, id: "2", text: "two"))
        let e3 = ProjectedEntry.user(ProjectedUserEntry(seq: 3, id: "3", text: "three"))
        let e1 = ProjectedEntry.user(ProjectedUserEntry(seq: 1, id: "1", text: "one"))
        view.entries = [e2, e3]

        view = ConversationReducer.prependHistory([e1, e2], to: view)
        #expect(view.entries.map(\.seq) == [1, 2, 3])
    }

    @Test("A history page is applied only when it ends right before the loaded window")
    func historyPageMustJoin() throws {
        let page = [3, 4, 5].map { ProjectedEntry.user(ProjectedUserEntry(seq: $0, id: "u\($0)", text: "m")) }
        #expect(ConversationReducer.historyJoins(page, earliestSeq: 6))
        // Asked for before a resubscribe moved the window to 9...: applying it would leave 6...8 missing for good.
        #expect(!ConversationReducer.historyJoins(page, earliestSeq: 9))
        #expect(!ConversationReducer.historyJoins([], earliestSeq: 6))
        #expect(!ConversationReducer.historyJoins(page, earliestSeq: nil))
    }

    @Test("Resubscribe snapshot keeps paged-in older history only when it overlaps the snapshot")
    func snapshotPreservesOverlappingHistory() throws {
        func entry(_ seq: Int) -> ProjectedEntry {
            .user(ProjectedUserEntry(seq: seq, id: "\(seq)", text: "m"))
        }
        func snapshot(_ seqs: [Int]) -> SnapshotPayload {
            SnapshotPayload(
                conversation: "c", epoch: 1, seq: 0, entries: seqs.map(entry), total: 10,
                state: .idle, draft: .empty, unsent: []
            )
        }
        var previous = ConversationReducer.applySnapshot(snapshot([4, 5, 6]))
        previous = ConversationReducer.prependHistory([entry(1), entry(2), entry(3)], to: previous)

        let overlapping = ConversationReducer.applySnapshot(snapshot([5, 6, 7]), preserving: previous)
        #expect(overlapping.entries.map(\.seq) == [1, 2, 3, 4, 5, 6, 7])

        // A gap (entries 7...8 never seen) must not be papered over.
        let gapped = ConversationReducer.applySnapshot(snapshot([8, 9]), preserving: previous)
        #expect(gapped.entries.map(\.seq) == [8, 9])

        let fresh = ConversationReducer.applySnapshot(snapshot([5, 6]), preserving: .empty)
        #expect(fresh.entries.map(\.seq) == [5, 6])
    }

    @Test("A snapshot still lands when a cached history page is applied while it is being parsed")
    @MainActor
    func snapshotSurvivesConcurrentHistoryPage() async throws {
        func entry(_ seq: Int, padding: Int = 0) -> ProjectedEntry {
            let text = String(repeating: "正文 **bold** `code`\n", count: padding)
            return .user(ProjectedUserEntry(seq: seq, id: "e\(seq)", text: "\(seq) \(text)"))
        }
        // The page is tiny and the snapshot heavy, so the page's parse always finishes first.
        let snapshot = SnapshotPayload(
            conversation: "c", epoch: 1, seq: 0, entries: (60...400).map { entry($0, padding: 200) },
            total: 400,
            state: ConversationState(running: true, streaming: true, model: nil, thinkingLevel: nil), draft: .empty,
            unsent: []
        )
        let page = [entry(49)]

        for pageFirst in [true, false] {
            let vm = ConversationViewModel(id: "c")
            await vm.applyCachedSnapshot(
                CachedHistorySlice(epoch: 1, total: 100, entries: (50...100).map { entry($0) }))
            #expect(vm.isFromCache)

            // Like AppState: a snapshot that reports "not applied" is requested again.
            let applySnapshot = { while await !vm.applySnapshotOffMain(snapshot) {} }
            let first = Task { pageFirst ? await vm.prependHistoryOffMain(page) : await applySnapshot() }
            await Task.yield()
            let second = Task { pageFirst ? await applySnapshot() : await vm.prependHistoryOffMain(page) }
            await first.value
            await second.value

            #expect(!vm.isFromCache)
            #expect(vm.latestSeq == 400)
            #expect(vm.earliestSeq == 49)
            #expect(vm.state.streaming)
            #expect(vm.displayItems.count == 352)
        }

        // A live entry that lands during the parse is not a newer snapshot either: the caller must ask again.
        let vm = ConversationViewModel(id: "c")
        await vm.applyCachedSnapshot(
            CachedHistorySlice(epoch: 1, total: 100, entries: (50...100).map { entry($0) }))
        // Immediate: it runs right here up to its parse off the main actor, and the entry is applied before the main
        // actor is given up, so the parse cannot end first however busy the machine is (a yield left room for that).
        let overtaken = Task.immediate { await vm.applySnapshotOffMain(snapshot) }
        vm.applyEntry(entry(101))
        #expect(await overtaken.value == false)
    }

    @Test(
        "ConversationViewModel preserves streamed draft if state(streaming:false) arrives before the persisted assistant entry"
    )
    @MainActor
    func preservesStreamedDraftAcrossSettleBeforeEntry() throws {
        let vm = ConversationViewModel(id: "main")
        let userEntry = ProjectedEntry.user(ProjectedUserEntry(seq: 1, id: "u1", text: "hi"))
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "main",
                epoch: 1,
                seq: 1,
                entries: [userEntry],
                total: 1,
                state: ConversationState(running: true, streaming: true, model: nil, thinkingLevel: nil),
                draft: LiveDraft(parts: [DraftPart(type: "text", text: "你好，这是完整回复")]),
                unsent: []
            ))
        #expect(!vm.draftSegments.isEmpty)

        // Server sends state(streaming: false) before the stored assistant entry arrives:
        // draftSegments must stay intact so the UI never flashes back to the preceding user bubble.
        vm.applyState(ConversationState(running: true, streaming: false, model: nil, thinkingLevel: nil))
        #expect(!vm.draftSegments.isEmpty)

        // Once the stored assistant entry arrives, draftSegments clears atomically alongside the new assistant item.
        let assistantEntry = ProjectedEntry.assistant(
            ProjectedAssistantEntry(seq: 2, id: "a1", parts: [.text(text: "你好，这是完整回复")]))
        vm.applyEntry(assistantEntry)
        #expect(vm.draftSegments.isEmpty)
        #expect(vm.displayItems.count == 2)
    }

    @Test(
        "A message on its way shows at the tail until it is stored; older history or another with its words don't count"
    )
    @MainActor
    func sendingMessageGivesWayToStoredOne() throws {
        func user(_ seq: Int, _ id: String, _ text: String, key: String? = nil) -> ProjectedEntry {
            .user(ProjectedUserEntry(seq: seq, id: id, key: key, text: text))
        }
        func reply(_ seq: Int, _ id: String) -> ProjectedEntry {
            .assistant(ProjectedAssistantEntry(seq: seq, id: id, parts: [.text(text: "好")]))
        }
        func snapshot(_ entries: [ProjectedEntry]) -> SnapshotPayload {
            SnapshotPayload(
                conversation: "main", epoch: 1, seq: entries.last?.seq ?? 0, entries: entries, total: entries.count,
                state: .idle, draft: .empty, unsent: [])
        }
        let vm = ConversationViewModel(id: "main")
        vm.applySnapshot(snapshot([user(5, "u5", "早"), reply(6, "a6")]))
        vm.addSending(key: "k1", text: "在吗", files: [])
        let rows = ChatRow.rows(items: vm.displayItems, draft: [], isGenerating: false, sending: vm.outgoing)
        #expect(rows.map(\.id) == ["u5", "a6", "sending-k1"])

        // Older history arriving above is not it.
        vm.applySnapshot(
            snapshot([user(3, "u3", "更早"), reply(4, "a4"), user(5, "u5", "早"), reply(6, "a6")]))
        #expect(vm.outgoing.count == 1)

        // The same words, sent from another device: that is not it either.
        vm.applySnapshot(snapshot([user(5, "u5", "早"), reply(6, "a6"), user(7, "u7", "在吗", key: "k0")]))
        #expect(vm.outgoing.count == 1)

        // Stored, even with the reply already after it (a reconnect snapshot): it gives way.
        vm.applySnapshot(
            snapshot([user(5, "u5", "早"), reply(6, "a6"), user(7, "u7", "在吗", key: "k1"), reply(8, "a8")]))
        #expect(vm.outgoing.isEmpty)
        #expect(
            ChatRow.rows(items: vm.displayItems, draft: [], isGenerating: false, sending: vm.outgoing).last?.id
                == "a8")

        // In an older window, or while the last reply is still a draft, it is not drawn.
        vm.removeSending(key: "k1")
        vm.addSending(key: "k2", text: "再来", files: [])
        #expect(
            ChatRow.rows(
                items: vm.displayItems, draft: [], isGenerating: false, atLatest: false, sending: vm.outgoing
            ).last?.id == "a8")
        #expect(
            !ChatRow.rows(
                items: vm.displayItems, draft: [.text(id: "d", markdown: "上一轮")], isGenerating: false,
                sending: vm.outgoing
            ).map(\.id).contains("sending-k2"))
        vm.removeSending(key: "k2")
        #expect(vm.sending.isEmpty)
    }

    @Test("ConversationViewModel tracks live compaction state, persisted compaction divider, and non-aborted errors")
    @MainActor
    func tracksCompactionLifecycle() throws {
        let vm = ConversationViewModel(id: "main")
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "main",
                epoch: 1,
                seq: 1,
                entries: [],
                total: 0,
                state: ConversationState(
                    running: true, streaming: true, turnStartedAt: 1_000, model: nil, thinkingLevel: nil),
                draft: .empty,
                unsent: []
            ))

        vm.applyLiveEvent(try decodeJSON(#"{"type":"compaction_start","reason":"overflow"}"#))
        #expect(vm.state.turnStartedAt == 1_000)
        #expect(vm.state.isCompacting)
        #expect(vm.state.compactionReason == "overflow")
        #expect(vm.compactionError == nil)

        vm.applyLiveEvent(
            try decodeJSON(
                #"{"type":"compaction_end","reason":"overflow","aborted":false,"errorMessage":"model timeout"}"#))
        #expect(!vm.state.isCompacting)
        #expect(vm.state.turnStartedAt == 1_000)
        #expect(vm.compactionError == "model timeout")
        vm.dismissCompactionError()
        #expect(vm.compactionError == nil)

        let compactionEntry = ProjectedEntry.compaction(
            ProjectedCompactionEntry(seq: 2, id: "cmp-live", timestamp: 1_795_839_300_000, summary: "整理后的要点"))
        vm.applyEntry(compactionEntry)
        #expect(vm.displayItems.count == 1)
        if case .compaction(let id, let summary, _) = vm.displayItems.first {
            #expect(id == "cmp-live")
            #expect(summary == "整理后的要点")
        } else {
            Issue.record("Expected compaction display item")
        }
    }

    @Test("A reply after a compaction the snapshot ended with starts its own turn, not a second copy of the one before")
    @MainActor
    func replyAfterSnapshotCompactionIsItsOwnTurn() throws {
        let vm = ConversationViewModel(id: "s1")
        let entries: [ProjectedEntry] = [
            .user(ProjectedUserEntry(seq: 1, id: "u1", text: "go")),
            .assistant(ProjectedAssistantEntry(seq: 2, id: "a1", parts: [.text(text: "working")])),
            .compaction(ProjectedCompactionEntry(seq: 3, id: "c1", summary: "so far")),
        ]
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "s1", epoch: 1, seq: 0, entries: entries, total: 3, state: .idle, draft: .empty,
                unsent: []))
        // Pi compacted on an overflow and goes on with the run: the next reply comes without a new user message.
        vm.applyEntry(.assistant(ProjectedAssistantEntry(seq: 4, id: "a2", parts: [.text(text: "done")])))
        let ids = vm.displayItems.map(\.id)
        #expect(ids == ["u1", "a1", "c1", "a2"])
        #expect(Set(ids).count == ids.count)
    }

    @Test("An entry the snapshot had already is shown once, and the draft it was streamed in goes")
    @MainActor
    func entryAlreadyInSnapshotIsShownOnce() {
        let vm = ConversationViewModel(id: "s1")
        let user = ProjectedEntry.user(ProjectedUserEntry(seq: 1, id: "u1", text: "go"))
        let reply = ProjectedEntry.assistant(
            ProjectedAssistantEntry(seq: 2, id: "a1", parts: [.text(text: "done")]))
        // Stored on the host, then a snapshot, then sent.
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "s1", epoch: 1, seq: 4, entries: [user, reply], total: 2,
                state: ConversationState(running: true, streaming: true, model: nil, thinkingLevel: nil),
                draft: LiveDraft(parts: [DraftPart(type: "text", text: "done")]), unsent: []))
        let shown = vm.displayItems
        vm.applyEntry(reply)
        #expect(vm.displayItems == shown)
        #expect(vm.draftSegments.isEmpty)
        vm.applyEntry(user)
        #expect(vm.displayItems == shown)
        // The turn goes on: the next reply joins it.
        vm.applyEntry(.assistant(ProjectedAssistantEntry(seq: 3, id: "a2", parts: [.text(text: "and more")])))
        #expect(vm.displayItems.map(\.id) == ["u1", "a1"])
        #expect(vm.total == 3)
    }

    @Test("A message with nothing to show still ends the turn before it, live as after opening the chat again")
    @MainActor
    func emptyMessageEndsTurn() {
        let entries: [ProjectedEntry] = [
            .user(ProjectedUserEntry(seq: 1, id: "u1", text: "go")),
            .assistant(ProjectedAssistantEntry(seq: 2, id: "a1", parts: [.text(text: "one")])),
            .user(ProjectedUserEntry(seq: 3, id: "u2", text: "")),
            .assistant(ProjectedAssistantEntry(seq: 4, id: "a2", parts: [.text(text: "two")])),
        ]
        func opened(_ entries: [ProjectedEntry]) -> ConversationViewModel {
            let vm = ConversationViewModel(id: "s1")
            vm.applySnapshot(
                SnapshotPayload(
                    conversation: "s1", epoch: 1, seq: 0, entries: entries, total: entries.count, state: .idle,
                    draft: .empty, unsent: []))
            return vm
        }
        let live = opened([entries[0]])
        for entry in entries.dropFirst() { live.applyEntry(entry) }
        #expect(live.displayItems.map(\.id) == ["u1", "a1", "a2"])
        #expect(live.displayItems == opened(entries).displayItems)
    }

    @Test("A reconnect's delta snapshot with a stored reply keeps the answer being streamed")
    @MainActor
    func deltaSnapshotKeepsStreamingDraft() async throws {
        let vm = ConversationViewModel(id: "s1")
        let user = ProjectedEntry.user(ProjectedUserEntry(seq: 1, id: "u1", text: "go"))
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "s1", epoch: 1, seq: 0, entries: [user], total: 1, state: .idle, draft: .empty,
                unsent: []))
        let reply = ProjectedEntry.assistant(
            ProjectedAssistantEntry(seq: 2, id: "a1", parts: [.text(text: "step one")]))
        let streaming = ConversationState(running: true, streaming: true, model: nil, thinkingLevel: nil)
        let draft = LiveDraft(parts: [DraftPart(type: "text", text: "Hello")])
        let delta = SnapshotPayload(
            conversation: "s1", epoch: 1, seq: 5, entries: [reply], total: 2, state: streaming, draft: draft,
            unsent: [], delta: true, baseSeq: 1)
        #expect(await vm.applySnapshotOffMain(delta))
        vm.applyLiveEvent(
            try decodeJSON(
                #"{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":", world"}}"#
            ))
        // The segments on screen follow the stream after a short throttle (longer on a busy simulator).
        var markdown: String?
        for _ in 0..<40 {
            if case .text(_, let text) = vm.draftSegments.first { markdown = text }
            if markdown == "Hello, world" { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        #expect(markdown == "Hello, world")
    }

    @Test("Projected tool_result durationMs (including 0 ms and <100ms) overrides coarse timestamp delta")
    @MainActor
    func toolExecutionEndCapturesMeasuredDuration() throws {
        var viewState = ConversationViewState.empty
        _ = ConversationReducer.applyLiveEventInPlace(
            try decodeJSON(
                #"{"type":"tool_execution_start","toolCallId":"tc-1","toolName":"bash","args":{"command":"ls"},"step":{"verb":"list","target":".","group":"list","activity":"browse"}}"#
            ),
            to: &viewState)
        let changes = ConversationReducer.applyLiveEventInPlace(
            try decodeJSON(#"{"type":"tool_execution_end","toolCallId":"tc-1","durationMs":42}"#),
            to: &viewState)
        #expect(changes.draftChanged == true)

        // End-to-end on ConversationViewModel: uses server-projected `durationMs` directly on `tool_result`.
        let vm = ConversationViewModel(id: "s1")
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "s1", epoch: 1, seq: 0, entries: [], total: 0, state: .idle, draft: .empty,
                unsent: []))
        vm.applyEntry(
            .assistant(
                ProjectedAssistantEntry(
                    seq: 1,
                    id: "a1",
                    timestamp: 1_797_242_400_000,
                    parts: [
                        .toolCall(
                            callId: "tc-1", name: "bash", args: .object(["command": .string("ls")]),
                            step: ToolStepLabel(verb: .list, target: ".", group: .list, activity: .browse))
                    ]
                )))
        vm.applyEntry(
            .toolResult(
                ProjectedToolResultEntry(
                    seq: 2,
                    id: "r1",
                    timestamp: 1_797_242_405_000,
                    callId: "tc-1",
                    toolName: "bash",
                    isError: false,
                    durationMs: 42,
                    output: "ok"
                )))

        guard case .assistant(_, let segments, _, _, _, _, _, _, _) = vm.displayItems.first,
            case .process(_, let steps) = segments.first,
            case .tool(_, _, _, _, _, _, let detail) = steps.first
        else {
            Issue.record("Expected assistant tool step")
            return
        }
        #expect(detail?.durationMs == 42)
    }

    @Test("applyEntryUpdate replaces loaded entry in place, updates mediaRev, and never appends or clears draft")
    @MainActor
    func entryUpdatedReplacesInPlacePreservingDraft() throws {
        let vm = ConversationViewModel(id: "s-upd")
        let fid = String(repeating: "a", count: 64)
        let pending = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 1, id: "a1", parts: [.text(text: "![pic](gooko://pending?path=%2Ftmp%2Fa.png)")]))
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "s-upd",
                epoch: 1,
                seq: 1,
                entries: [pending],
                total: 1,
                state: ConversationState(running: true, streaming: true, model: nil, thinkingLevel: nil),
                draft: LiveDraft(parts: [DraftPart(type: "text", text: "still streaming next turn")]),
                unsent: [],
                mediaRev: 2
            ))
        #expect(vm.mediaRev == 2)
        #expect(vm.tailCursor?.mediaRev == 2)
        let scrollBefore = vm.scrollTrigger

        let file = FileObject(id: fid, name: "a.png", mediaType: "image/png", size: 1200, width: 800, height: 600)
        let resolved = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 1, id: "a1", parts: [.text(text: "![pic](gooko://files/\(fid))")],
                files: [fid: file], embeddedFileIds: [fid]))
        vm.applyEntryUpdate(resolved, mediaRev: 5)

        #expect(vm.mediaRev == 5)
        #expect(vm.tailCursor?.mediaRev == 5)
        #expect(vm.total == 1)
        #expect(vm.scrollTrigger == scrollBefore)
        #expect(!vm.draftSegments.isEmpty, "entry_updated must not clear active streaming draft")
        if case .assistant(_, _, _, _, let files, _, _, _, _) = vm.displayItems.first {
            #expect(files[fid]?.width == 800)
        } else {
            Issue.record("Expected updated assistant item")
        }

        // An entry_updated for an unloaded seq must NOT append or bump total.
        let unseen = ProjectedEntry.assistant(
            ProjectedAssistantEntry(seq: 50, id: "a50", parts: [.text(text: "unloaded")]))
        vm.applyEntryUpdate(unseen, mediaRev: 6)
        #expect(vm.mediaRev == 6)
        #expect(vm.total == 1)
        #expect(vm.displayItems.count == 1)
    }
}
