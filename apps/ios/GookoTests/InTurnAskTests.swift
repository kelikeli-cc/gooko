import Foundation
import Testing

@testable import Gooko

/// An `ask_user` card its running turn waits on (protocol 14): the dock says
/// so, the card shows while the turn runs, the live line says it waits on the person, and what was chosen comes with
/// the call's result and is the turn's receipt.
@Suite("A card the running turn waits on")
struct InTurnAskTests {
    @Test("The dock marks the card its turn waits on; a parked one, and an older server's, are not")
    func dockDecodesInTurn() throws {
        func dock(_ inTurn: String) throws -> Dock {
            let json = """
                {"queue":[],"handoff":[],"notes":[],"notices":[],"attention":[{"id":"ask-3","kind":"question",\
                "createdAt":1,\(inTurn)"payload":{"callId":"ask-3","questions":[{"id":"ask-3:0","callId":"ask-3",\
                "index":0,"question":"Which branch?","kind":"decision","multiSelect":false,"options":[]}]}}]}
                """
            return try JSONDecoder().decode(Dock.self, from: Data(json.utf8))
        }
        #expect(try dock(#""inTurn":true,"#).pendingDecision?.inTurn == true)
        #expect(try dock("").pendingDecision?.inTurn == false)
        let encoded = try JSONEncoder().encode(try dock(#""inTurn":true,"#).attention[0])
        #expect(
            try JSONDecoder().decode(AttentionItem.self, from: encoded) == (try dock(#""inTurn":true,"#).attention[0]))
    }

    @Test("A card the turn goes on without shows while it runs, and does not hold it")
    func cardTheTurnGoesOnWithout() throws {
        let json = """
            {"id":"ask-3","kind":"question","createdAt":1,"inTurn":true,"payload":{"callId":"ask-3",\
            "keepsWorking":true,"questions":[{"id":"ask-3:0","callId":"ask-3","index":0,\
            "question":"Which branch?","kind":"decision","multiSelect":false,"options":[]}]}}
            """
        let item = try JSONDecoder().decode(AttentionItem.self, from: Data(json.utf8))
        let batch = try #require(Dock(attention: [item]).pendingDecision)
        #expect(batch.inTurn)
        #expect(!batch.holdsTurn)
    }

    @Test("What the cards got while the turn waited is its receipt, ahead of a later card answered by message")
    func answersComeWithTheResult() throws {
        let entries: [ProjectedEntry] = try JSONDecoder().decode(
            [ProjectedEntry].self,
            from: Data(
                #"""
                [{"seq":1,"id":"a1","timestamp":1000,"kind":"assistant","expectingTools":true,"parts":[{"type":"text","text":"One thing first."},{"type":"tool_call","callId":"ask-3","name":"ask_user","args":{},"step":{"verb":"ask","activity":"ask"},"questions":[{"id":"ask-3:0","callId":"ask-3","index":0,"question":"Which branch?","kind":"decision","multiSelect":false,"options":[]}]}]},
                 {"seq":2,"id":"r2","timestamp":61000,"kind":"tool_result","callId":"ask-3","toolName":"ask_user","isError":false,"durationMs":60000,"answers":[{"question":"Which branch?","answer":"dev"}]},
                 {"seq":3,"id":"a3","timestamp":64000,"turnMs":3000,"kind":"assistant","parts":[{"type":"text","text":"On dev."}]}]
                """#.utf8))
        var results: [String: ToolResultSummary] = [:]
        for entry in entries {
            if let extracted = MessageParser.extractToolResult(from: entry) {
                results[extracted.callId] = extracted.summary
            }
        }
        let assistants = entries.compactMap { entry -> ProjectedAssistantEntry? in
            if case .assistant(let a) = entry { a } else { nil }
        }
        let turn = try #require(MessageParser.buildAssistantTurn(from: assistants, toolResults: results))
        guard case .assistant(_, _, _, _, _, let durationMs, _, _, let asks) = turn else {
            Issue.record("no turn")
            return
        }
        let dev = [AnsweredItem(question: "Which branch?", answer: "dev")]
        #expect(asks == TurnAsks(asked: true, answered: dev))
        // As the server counted it on the last message: less the minute it waited on its person.
        #expect(durationMs == 3_000)

        let rows = ChatRow.rows(items: [turn], draft: [], isGenerating: false)
        #expect(rows.first?.decisionAnswers == dev)
        #expect(rows.first?.absorbedIds == [])

        let later = [AnsweredItem(question: "Which branch?", answer: "main")]
        let both = ChatRow.rows(
            items: [turn, .user(id: "u4", text: "", files: [], answers: later)], draft: [], isGenerating: false)
        #expect(both.count == 1)
        #expect(both[0].decisionAnswers == dev + later)
    }

    @Test("While the turn waits on its card, the live line says so and its steps rest")
    func liveLineWaits() {
        L10n.withLanguage(.zhHans) {
            let asking: DisplayItem = .assistant(
                id: "a1", segments: [.process(id: "p1", steps: [.thinking(id: "t1", text: "想一下")])], toolImages: [],
                stop: nil, files: [:], asks: TurnAsks(asked: true))
            let waiting = ChatRow.rows(items: [asking], draft: [], isGenerating: true, waitingForAnswer: true)
            #expect(waiting.last?.id == "live-thinking")
            #expect(waiting.last?.kind == .thinking(label: "等你回答"))
            guard case .assistant(_, _, _, _, let streaming, _, _, _) = waiting.first?.kind else {
                Issue.record("no turn row")
                return
            }
            #expect(!streaming)

            let working = ChatRow.rows(items: [asking], draft: [], isGenerating: true)
            #expect(working.last?.id != "live-thinking" || working.last?.kind != .thinking(label: "等你回答"))
        }
    }
}
