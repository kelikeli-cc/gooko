import Foundation
import Testing
@testable import Gooko

@Suite("Queue and Structured Input")
struct QueueAndSenderTests {
    private func decodeJSON(_ raw: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(raw.utf8))
    }

    @Test("A message whose answer was lost goes again under its key; another one, or an answered one, does not")
    func retryKey() {
        var retry = RetryKey()
        retry.settle("commit", key: "k1", .notSent("offline"))
        #expect(retry.key(for: "commit") == nil)
        retry.settle("commit", key: "k1", .unknown("no answer"))
        #expect(retry.key(for: "commit") == "k1")
        #expect(retry.key(for: "push") == nil)
        retry.settle("commit", key: "k1", .notSent("offline"))
        #expect(retry.key(for: "commit") == "k1")
        retry.settle("commit", key: "k1", .duplicate)
        #expect(retry.key(for: "commit") == nil)
    }

    @Test("The same words sent once the conversation has moved on are a new message, not the lost one again")
    func retryKeyOfWordsSentAgainAndAgain() {
        var retry = RetryKey()
        retry.settle("continue", after: 10, key: "k1", .unknown("no answer"))
        #expect(retry.key(for: "continue", after: 10) == "k1")
        #expect(retry.key(for: "continue", after: 14) == nil)
    }

    @Test("MessageParser projects peer metadata and structured answers directly from v11 ProjectedUserEntry")
    func parsesStructuredPeerEntryAndAnswers() throws {
        let peerEntry = ProjectedEntry.user(
            ProjectedUserEntry(
                seq: 1,
                id: "u-peer",
                text: "帮我看下这个构建",
                peer: ProjectedPeer(id: "biscuit", conversationId: "assistant_biscuit", name: "饼干")
            ))
        let peerItems = MessageParser.buildDisplayItems(from: [peerEntry])
        #expect(peerItems.count == 1)
        guard case .user(_, let text, _, let answers, let sender, _, _) = peerItems[0] else {
            Issue.record("Expected .user item")
            return
        }
        #expect(sender?.id == "biscuit")
        #expect(sender?.name == "饼干")
        #expect(text == "帮我看下这个构建")
        #expect(answers.isEmpty)

        let answerEntry = ProjectedEntry.user(
            ProjectedUserEntry(
                seq: 2,
                id: "u-ans",
                text: "已回复 方案：立即发布",
                answers: [AnsweredItem(header: "方案", question: "何时发布？", answer: "立即发布", skipped: false)]
            ))
        let answerItems = MessageParser.buildDisplayItems(from: [answerEntry])
        #expect(answerItems.count == 1)
        guard case .user(_, _, _, let projectedAnswers, let ansSender, _, _) = answerItems[0] else {
            Issue.record("Expected .user item for answer")
            return
        }
        #expect(ansSender == nil)
        #expect(projectedAnswers.count == 1)
        #expect(projectedAnswers[0].answer == "立即发布")
    }

    @Test("A sender comes only from server peer field: a body prefix without peer stays plain owner text")
    func untaggedPrefixIsText() throws {
        let plainEntry = ProjectedEntry.user(
            ProjectedUserEntry(seq: 3, id: "u-plain", text: "[From assistant Gooko]\n检查日志"))
        let items = MessageParser.buildDisplayItems(from: [plainEntry])
        #expect(items.count == 1)
        guard case .user(_, let body, _, _, let sender, _, _) = items[0] else {
            Issue.record("Expected .user item")
            return
        }
        #expect(sender == nil)
        #expect(body == "[From assistant Gooko]\n检查日志")
    }

    @Test("ConversationReducer applies gooko_dock live event and preserves queue and notes across idle state")
    func reducesQueueLiveEventAndPreservesNotes() {
        var view = ConversationViewState.empty
        let event: JSONValue = .object([
            "type": .string("gooko_dock"),
            "dock": .object([
                "queue": .array([
                    .object([
                        "id": .string("q-1"),
                        "mode": .string("follow_up"),
                        "text": .string("第二条排队"),
                        "createdAt": .number(1000),
                    ])
                ]),
                "handoff": .array([]),
                "notes": .array([
                    .object([
                        "id": .number(7),
                        "subject": .string("sess-1"),
                        "text": .string("Session 完成了"),
                        "priority": .string("action"),
                        "createdAt": .number(1001),
                    ])
                ]),
                "attention": .array([]),
                "notices": .array([]),
            ]),
        ])

        let changes = ConversationReducer.applyLiveEventInPlace(event, to: &view)
        #expect(changes.dockChanged == true)
        #expect(view.draft.dock?.queue.count == 1)
        #expect(view.draft.dock?.queue.first?.text == "第二条排队")
        #expect(view.draft.dock?.notes.count == 1)
        #expect(view.draft.dock?.notes.first?.isAction == true)

        let afterIdle = ConversationReducer.applyState(.idle, to: view)
        #expect(afterIdle.draft.dock?.notes.count == 1)
        #expect(afterIdle.draft.dock?.queue.count == 1)
    }

    @Test(
        "What the host holds shows once: a turn's at the tail until stored, one that will queue in the dock, both kept across idle state"
    )
    @MainActor
    func handoffShowsWaitingOnce() throws {
        func held(_ key: String, _ mode: String, _ text: String) -> JSONValue {
            .object([
                "id": .string("q-\(key)"), "key": .string(key), "mode": .string(mode), "afterSeq": .number(6),
                "text": .string(text), "createdAt": .number(1000),
            ])
        }
        let vm = ConversationViewModel(id: "main")
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "main", epoch: 1, seq: 0, entries: [], total: 0, state: .idle, draft: .empty,
                unsent: []))
        vm.addSending(key: "k1", text: "一", files: [])
        vm.applyLiveEvent(
            .object([
                "type": .string("gooko_dock"),
                "dock": .object([
                    "queue": .array([]),
                    "handoff": .array([
                        held("k1", "prompt", "一"), held("k2", "prompt", "二"), held("k3", "follow_up", "三"),
                    ]),
                    "notes": .array([]),
                    "attention": .array([]),
                    "notices": .array([]),
                ]),
            ]))
        #expect(vm.outgoing.map(\.key) == ["k1", "k2"])
        #expect(vm.handoff.filter { $0.mode != "prompt" }.map(\.asQueued.text) == ["三"])
        vm.applyState(.idle)
        #expect(vm.handoff.count == 3)

        // Stored: the first gives way, before the host takes it off its list.
        vm.applyEntry(.user(ProjectedUserEntry(seq: 7, id: "u7", text: "一")))
        #expect(vm.outgoing.map(\.key) == ["k2"])
        vm.applyLiveEvent(
            .object([
                "type": .string("gooko_dock"),
                "dock": .object([
                    "queue": .array([]), "handoff": .array([]), "notes": .array([]),
                    "attention": .array([]), "notices": .array([]),
                ]),
            ]))
        #expect(vm.handoff.isEmpty)
        // This device's own copy goes with the host's (stopped or refused ones never come back from it).
        #expect(vm.sending.isEmpty)
    }
}
