import Foundation
import Testing

@testable import Gooko

@Suite("DecisionParser")
struct DecisionParserTests {
    private func decodeJSON(_ raw: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(raw.utf8))
    }

    @Test("Decodes server-authoritative PendingDecisionBatch with full and omitted optional fields")
    func decodesPendingDecisionBatch() throws {
        let fullRaw = """
            {
              "callId": "call-1",
              "questions": [
                {
                  "id": "call-1:0",
                  "callId": "call-1",
                  "index": 0,
                  "header": "方案选择",
                  "question": "采用哪种缓存方案？",
                  "context": "读多写少，可接受短暂过期。",
                  "kind": "decision",
                  "multiSelect": false,
                  "options": [
                    { "id": "opt-0", "title": "Redis", "summary": "多实例共享", "recommended": true },
                    { "id": "opt-1", "title": "进程内缓存", "summary": "零依赖" }
                  ],
                  "facts": [
                    { "label": "过期", "value": "5 分钟自动刷新" }
                  ]
                }
              ]
            }
            """
        let full = try JSONDecoder().decode(PendingDecisionBatch.self, from: Data(fullRaw.utf8))
        #expect(full.callId == "call-1")
        #expect(full.id == "call-1")
        #expect(full.questions.count == 1)
        #expect(full.questions[0].header == "方案选择")
        #expect(full.questions[0].context == "读多写少，可接受短暂过期。")
        #expect(full.questions[0].kind == .decision)
        #expect(full.questions[0].multiSelect == false)
        #expect(full.questions[0].options.count == 2)
        #expect(full.questions[0].options[0].recommended == true)
        #expect(full.questions[0].options[1].recommended == false)
        #expect(full.questions[0].facts.count == 1)

        // Update-only payloads from the server omit questions or pass an empty array.
        let updateOnlyRaw =
            #"{"callId":"u-1","questions":[],"update":{"request":"req-1","from":"aaa","to":"bbb","behind":2}}"#
        let updateOnly = try JSONDecoder().decode(PendingDecisionBatch.self, from: Data(updateOnlyRaw.utf8))
        #expect(updateOnly.callId == "u-1")
        #expect(updateOnly.questions.isEmpty)

        // Approval question with omitted options/facts/multiSelect defaults cleanly.
        let minimalRaw = """
            {
              "callId": "call-2",
              "questions": [
                { "id": "call-2:0", "callId": "call-2", "index": 0, "question": "确认部署？", "kind": "approval" }
              ]
            }
            """
        let minimal = try JSONDecoder().decode(PendingDecisionBatch.self, from: Data(minimalRaw.utf8))
        #expect(minimal.questions.count == 1)
        #expect(minimal.questions[0].kind == .approval)
        #expect(minimal.questions[0].multiSelect == false)
        #expect(minimal.questions[0].options.isEmpty)
        #expect(minimal.questions[0].facts.isEmpty)
    }

    @Test("ConversationReducer applies gooko_dock attention live events and ignores update-only items on iOS")
    func reducerAppliesPendingDecisionLiveEvent() throws {
        var view = ConversationViewState.empty
        let setEvent = try decodeJSON(
            """
            {
              "type": "gooko_dock",
              "dock": {
                "queue": [],
                "handoff": [],
                "notes": [],
                "attention": [
                  {
                    "id": "call-live-1",
                    "kind": "question",
                    "createdAt": 1000,
                    "payload": {
                      "callId": "call-live-1",
                      "questions": [
                        {
                          "id": "call-live-1:0",
                          "callId": "call-live-1",
                          "index": 0,
                          "header": "检查范围",
                          "question": "检查范围怎么补？",
                          "kind": "decision",
                          "multiSelect": false,
                          "options": [
                            { "id": "opt-0", "title": "只补核心", "recommended": true },
                            { "id": "opt-1", "title": "全量补齐" }
                          ]
                        }
                      ]
                    }
                  }
                ],
                "notices": []
              }
            }
            """)

        let first = ConversationReducer.applyLiveEventInPlace(setEvent, to: &view)
        #expect(first.dockChanged == true)
        #expect(first.draftChanged == false)
        #expect(view.draft.dock?.pendingDecision?.callId == "call-live-1")
        #expect(view.draft.dock?.pendingDecision?.questions.count == 1)

        // Applying an identical dock reports no change.
        let duplicate = ConversationReducer.applyLiveEventInPlace(setEvent, to: &view)
        #expect(duplicate.dockChanged == false)

        // Transitioning to idle preserves the docked attention.
        view = ConversationReducer.applyState(.idle, to: view)
        #expect(view.draft.dock?.pendingDecision?.callId == "call-live-1")

        // An update-only attention item replaces it with the update card (an approval that starts the update).
        let updateOnlyEvent = try decodeJSON(
            """
            {
              "type": "gooko_dock",
              "dock": {
                "queue": [],
                "handoff": [],
                "notes": [],
                "attention": [
                  {
                    "id": "u-2",
                    "kind": "update",
                    "createdAt": 1000,
                    "payload": { "request": "u-2", "from": "aaa", "to": "bbb", "behind": 1 }
                  }
                ],
                "notices": []
              }
            }
            """)
        let replacedByUpdate = ConversationReducer.applyLiveEventInPlace(updateOnlyEvent, to: &view)
        #expect(replacedByUpdate.dockChanged == true)
        #expect(view.draft.dock?.pendingDecision?.callId == "u-2")
        #expect(view.draft.dock?.pendingDecision?.updateRequest == "u-2")
        #expect(view.draft.dock?.pendingDecision?.questions.map(\.kind) == [.approval])
        #expect(view.draft.dock?.pendingDecision?.questions.first?.facts.count == 3)
        // An empty source or subject leaves no empty brackets or separator behind (as on desktop).
        let bare = PendingDecisionBatch.update(
            callId: "u-3",
            card: PendingUpdateCard(
                request: "u-3", from: "aaaaaaaaaaaa", to: "bbbbbbbbbbbb", source: "", behind: 2, subject: ""))
        #expect(bare.questions.first?.facts[1].value == "bbbbbbbbb")
        #expect(bare.questions.first?.facts[2].value.contains("·") == false)

        // Re-set then explicitly clear with empty attention array.
        _ = ConversationReducer.applyLiveEventInPlace(setEvent, to: &view)
        #expect(view.draft.dock?.pendingDecision?.callId == "call-live-1")
        let emptyEvent = try decodeJSON(
            #"{"type":"gooko_dock","dock":{"queue":[],"handoff":[],"notes":[],"attention":[],"notices":[]}}"#)
        let clearedByEmpty = ConversationReducer.applyLiveEventInPlace(emptyEvent, to: &view)
        #expect(clearedByEmpty.dockChanged == true)
        #expect(view.draft.dock?.pendingDecision == nil)
    }

    @Test("ConversationViewModel hydrates pendingDecisions from snapshot dock and updates live")
    @MainActor
    func storeHydratesAndUpdatesDockDecision() throws {
        let store = ConversationViewModel(id: "c1")
        let questions = [
            AskQuestion(
                id: "dock-1:0",
                callId: "dock-1",
                index: 0,
                header: "范围",
                question: "只改核心吗？",
                kind: .decision,
                multiSelect: false,
                options: [
                    AskOption(id: "opt-0", title: "只改核心", recommended: true),
                    AskOption(id: "opt-1", title: "全量改动"),
                ],
                facts: []
            )
        ]

        let snap = SnapshotPayload(
            conversation: "c1",
            epoch: 1,
            seq: 1,
            entries: [],
            total: 0,
            state: .idle,
            draft: LiveDraft(
                parts: [],
                dock: Dock(attention: [
                    .question(
                        id: "dock-1", createdAt: 1000, submitting: false,
                        payload: QuestionAttentionPayload(callId: "dock-1", questions: questions))
                ])
            ),
            interrupted: []
        )
        store.applySnapshot(snap)
        #expect(store.pendingDecisions?.callId == "dock-1")
        #expect(store.pendingDecisions?.questions.count == 1)

        // Update-only attention from the server shows as the update card.
        let updateSnap = SnapshotPayload(
            conversation: "c1",
            epoch: 1,
            seq: 2,
            entries: [],
            total: 0,
            state: .idle,
            draft: LiveDraft(
                parts: [],
                dock: Dock(attention: [
                    .update(
                        id: "u1", createdAt: 1000, expiresAt: nil, submitting: false,
                        payload: PendingUpdateCard(request: "u1", from: "aaa", to: "bbb", behind: 1))
                ])
            ),
            interrupted: []
        )
        store.applySnapshot(updateSnap)
        #expect(store.pendingDecisions?.updateRequest == "u1")

        // Live event restores and then clears pendingDecisions.
        let setEvent = try decodeJSON(
            """
            {
              "type": "gooko_dock",
              "dock": {
                "queue": [],
                "handoff": [],
                "notes": [],
                "attention": [
                  {
                    "id": "dock-2",
                    "kind": "question",
                    "createdAt": 1000,
                    "payload": {
                      "callId": "dock-2",
                      "questions": [
                        { "id": "dock-2:0", "callId": "dock-2", "index": 0, "question": "继续？", "kind": "approval" }
                      ]
                    }
                  }
                ],
                "notices": []
              }
            }
            """)
        store.applyLiveEvent(setEvent)
        #expect(store.pendingDecisions?.callId == "dock-2")

        let clearEvent = try decodeJSON(
            #"{"type":"gooko_dock","dock":{"queue":[],"handoff":[],"notes":[],"attention":[],"notices":[]}}"#)
        store.applyLiveEvent(clearEvent)
        #expect(store.pendingDecisions == nil)
    }

    @Test("Builds structured AnsweredItem list and encodes Command.answer for server formatting (D11)")
    func buildsStructuredAnswerCommand() throws {
        let q = AskQuestion(
            id: "c1:0",
            callId: "c1",
            index: 0,
            header: "发布确认",
            question: "备注内容",
            kind: .decision,
            multiSelect: false,
            options: [
                AskOption(id: "opt-0", title: "立即发布", recommended: true),
                AskOption(id: "opt-1", title: "稍后"),
            ],
            facts: []
        )

        try L10n.withLanguage(.zhHans) {
            let items = DecisionParser.buildAnswerItems(pairs: [
                (q, .choice(option: "opt-0", text: "注意 --> 保留原文"))
            ])
            #expect(items.count == 1)
            #expect(items[0].header == "发布确认")
            #expect(items[0].question == "备注内容")
            #expect(items[0].answer == "立即发布、注意 --> 保留原文")
            #expect(items[0].skipped == false)
            #expect(items[0].isSkipped == false)

            let cmd = Command.answer(request: "c1", answers: items, note: "先看测试")
            let data = try JSONEncoder().encode(cmd)
            let json = try JSONDecoder().decode(JSONValue.self, from: data)
            #expect(json["type"]?.stringValue == "answer")
            #expect(json["request"]?.stringValue == "c1")
            #expect(json["note"]?.stringValue == "先看测试")
            #expect(json["answers"]?.arrayValue?.count == 1)

            let skipped = DecisionParser.buildAnswerItems(pairs: [(q, .skip)])
            #expect(skipped.count == 1)
            #expect(skipped[0].answer == "跳过")
            #expect(skipped[0].skipped == true)
            #expect(skipped[0].isSkipped == true)
            #expect(AnsweredItem(question: "Q", answer: "已跳过", skipped: true).isSkipped == true)
            #expect(AnsweredItem(question: "Q", answer: "已跳过").isSkipped == false)
            #expect(AnsweredItem(question: "Q", answer: "立即发布").isSkipped == false)

            let literalSkip = DecisionParser.buildAnswerItems(pairs: [(q, .choice(text: "Skip"))])
            #expect(literalSkip.count == 1)
            #expect(literalSkip[0].skipped == false)
            #expect(literalSkip[0].isSkipped == false)
        }

        L10n.withLanguage(.en) {
            let skipped = DecisionParser.buildAnswerItems(pairs: [(q, .skip)])
            #expect(skipped.count == 1)
            #expect(skipped[0].answer == "Skip")
            #expect(skipped[0].skipped == true)
            #expect(skipped[0].isSkipped == true)
        }
    }
}
