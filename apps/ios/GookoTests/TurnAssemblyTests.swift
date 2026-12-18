import Foundation
import Testing

@testable import Gooko

/// One assistant turn put together from its stored entries, their tool results and what streams now, said in the words
/// of test/fixtures/turn-assembly.json: the cases the desktop app runs too (test/turn-assembly.test.ts), so a turn has
/// the same steps, states, times, receipts and ending in both apps.
@Suite("Turn assembly")
struct TurnAssemblyTests {
    private struct Case: Decodable {
        struct Input: Decodable {
            let entries: [ProjectedEntry]
            let streaming: Bool
            let triggerAt: Double?
            let draft: LiveDraft?
        }

        struct Step: Decodable, Equatable {
            let kind: String
            var text: String? = nil
            var id: String? = nil
            var status: String? = nil
            var interrupted: Bool? = nil
            var durationMs: Int? = nil
        }

        struct Segment: Decodable, Equatable {
            let kind: String
            var steps: [Step]? = nil
            var text: String? = nil
        }

        struct Turn: Decodable {
            let segments: [Segment]
            let stop: String?
            let todo: String?
            let images: [String]?
            let asks: [String]?
            let answers: [AnsweredItem]?
            let receipts: [ToolReceipt]?
            let durationMs: Int?

            /// The segments without the thoughts' times: this app says a thought's time on the call it led to
            /// (`thoughtMs`), and has no row of its own to say it on.
            var segmentsWithoutThoughtTimes: [Segment] {
                segments.map { segment in
                    var segment = segment
                    segment.steps = segment.steps?.map { step in
                        var step = step
                        if step.kind == "thinking" { step.durationMs = nil }
                        return step
                    }
                    return segment
                }
            }

            /// How long the thoughts right before each call took, by call id: back-to-back thoughts count together.
            var thoughtMs: [String: Int] {
                var out: [String: Int] = [:]
                for segment in segments {
                    var trailing: Int?
                    for step in segment.steps ?? [] {
                        if step.kind == "thinking" {
                            if let ms = step.durationMs { trailing = (trailing ?? 0) + ms }
                            continue
                        }
                        if let trailing, let id = step.id { out[id] = trailing }
                        trailing = nil
                    }
                }
                return out
            }
        }

        let name: String
        let rule: String
        let input: Input
        let turn: Turn
    }

    /// What this app makes of a case, in the fixture's words.
    private struct Assembled {
        let segments: [Case.Segment]
        let stop: String?
        let todo: String?
        let images: [String]
        let asked: Bool
        let answers: [AnsweredItem]
        let receipts: [ToolReceipt]
        let thoughtMs: [String: Int]
        let durationMs: Int?
    }

    /// Where this app still differs from the fixture, by case name. A case listed here must fail: once it agrees, the
    /// test says so and the entry goes.
    private static let differs: [String: Comment] = [
        "an answer streaming after stored text":
            "the streamed text is the draft's own row here, not a continuation of the stored text before it"
    ]

    @Test("Puts a turn together like the desktop app")
    func sharedCases() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/turn-assembly.json")
        let cases = try JSONDecoder().decode([Case].self, from: Data(contentsOf: file))
        #expect(cases.count > 10)
        #expect(Set(Self.differs.keys).isSubset(of: Set(cases.map(\.name))))
        for item in cases {
            guard let turn = Self.assemble(item.input) else {
                Issue.record("\(item.name): no turn")
                continue
            }
            let expected = item.turn.segmentsWithoutThoughtTimes
            if let why = Self.differs[item.name] {
                withKnownIssue(why) {
                    #expect(turn.segments == expected, "\(item.name): \(item.rule)")
                }
                continue
            }
            #expect(turn.segments == expected, "\(item.name): \(item.rule)")
            #expect(turn.thoughtMs == item.turn.thoughtMs, "\(item.name): how long the thought before a call took")
            #expect(turn.receipts == (item.turn.receipts ?? []), "\(item.name): what the turn kept")
            #expect(turn.stop == item.turn.stop, "\(item.name): how it stopped")
            #expect(turn.todo == item.turn.todo, "\(item.name): its to-do line")
            #expect(turn.images == (item.turn.images ?? []), "\(item.name): the tool pictures left to show")
            #expect(turn.asked == !(item.turn.asks ?? []).isEmpty, "\(item.name): a question asked as a card")
            #expect(turn.answers == (item.turn.answers ?? []), "\(item.name): what its cards got while it waited")
            #expect(turn.durationMs == item.turn.durationMs, "\(item.name): how long it took")
        }
    }

    @Test("A stored call with its result is over though the draft still holds its run; a running one keeps its thought")
    func liveTurnKeepsWhatIsStored() {
        let label = ToolStepLabel.unlabeled("bash")
        func stored(_ detail: ToolStepDetail, output: String? = nil) -> [TurnSegment] {
            [
                .process(
                    id: "p",
                    steps: [
                        .tool(
                            id: "c1", name: "bash", summary: "bash", isError: false, output: output, isRunning: false,
                            detail: detail)
                    ])
            ]
        }
        let run: [TurnSegment] = [
            .process(
                id: "draft-proc-tools",
                steps: [
                    .tool(
                        id: "draft-tool-c1", name: "bash", summary: "bash", isError: false, output: nil,
                        isRunning: true,
                        detail: ToolStepDetail(label: label, input: "ls", tail: "a.txt", startedAt: 1_000))
                ])
        ]
        // The result was stored before the word that the tool ended: what is stored says more than the draft's run.
        let done = stored(ToolStepDetail(label: label, input: "ls", durationMs: 1_200, thoughtMs: 300), output: "a.txt")
        let over = ChatRow.liveTurn(done, draft: run)
        #expect(over.stored == done)
        #expect(over.draft.isEmpty)

        // Still running: the draft's run (its output line, when it started) under the thought the stored call followed.
        let waiting = stored(ToolStepDetail(label: label, input: "ls", thoughtMs: 300, unanswered: true))
        let running = ChatRow.liveTurn(waiting, draft: run)
        guard case .process(_, let steps)? = running.stored.first,
            case .tool(let id, _, _, _, _, let isRunning, let detail?)? = steps.first
        else {
            Issue.record("no running step")
            return
        }
        #expect(id == "c1")
        #expect(isRunning)
        #expect(detail.tail == "a.txt")
        #expect(detail.startedAt == 1_000)
        #expect(detail.thoughtMs == 300)
        #expect(running.draft.isEmpty)
    }

    private static func assemble(_ input: Case.Input) -> Assembled? {
        let assistants = input.entries.compactMap { entry -> ProjectedAssistantEntry? in
            if case .assistant(let assistant) = entry { assistant } else { nil }
        }
        var results: [String: ToolResultSummary] = [:]
        for entry in input.entries {
            if let extracted = MessageParser.extractToolResult(from: entry) {
                results[extracted.callId] = extracted.summary
            }
        }
        guard
            case .assistant(_, let stored, let toolImages, let stop, _, let durationMs, let todo, _, let asks) =
                MessageParser.buildAssistantTurn(from: assistants, toolResults: results, triggerMs: input.triggerAt)
        else { return nil }
        // While it streams, the stored part and the draft share one timeline (`ChatRow.liveTurn`): the stored row, then
        // what is left of the draft in its own row.
        var segments = stored
        if input.streaming {
            let live = ChatRow.liveTurn(stored, draft: MessageParser.buildDraftSegments(from: input.draft ?? .empty))
            segments = live.stored + live.draft
        }
        return Assembled(
            segments: segments.map(describeSegment),
            stop: stopName(stop, segments: segments, streaming: input.streaming),
            todo: todo,
            images: toolImages.map(\.file.id),
            asked: asks.asked,
            answers: asks.answered,
            receipts: TurnReceipts.of(stored),
            thoughtMs: thoughtTimes(stored),
            // A turn still streaming has no duration yet (`ChatRow.rows` drops it for the live turn).
            durationMs: input.streaming ? nil : durationMs
        )
    }

    private static func stopName(_ stop: EntryStop?, segments: [TurnSegment], streaming: Bool) -> String? {
        switch stop {
        case .aborted?: return "aborted"
        case .length?: return "length"
        case .error?: return "error"
        case nil: return MessageParser.isCut(segments: segments, stop: nil, streaming: streaming) ? "cut" : nil
        }
    }

    private static func thoughtTimes(_ segments: [TurnSegment]) -> [String: Int] {
        var out: [String: Int] = [:]
        for case .process(_, let steps) in segments {
            for case .tool(let id, _, _, _, _, _, let detail?) in steps {
                if let ms = detail.thoughtMs { out[id] = ms }
            }
        }
        return out
    }

    private static func describeSegment(_ segment: TurnSegment) -> Case.Segment {
        switch segment {
        case .text(_, let markdown):
            return Case.Segment(kind: "text", text: markdown)
        case .process(_, let steps):
            return Case.Segment(kind: "process", steps: steps.compactMap(describeStep))
        }
    }

    private static func describeStep(_ step: ProcessStep) -> Case.Step? {
        switch step {
        case .thinking(_, let text):
            return Case.Step(kind: "thinking", text: text)
        case .narration:
            // Folding makes these, and nothing here folds.
            return nil
        case .tool(let id, _, _, let isError, _, let isRunning, let detail):
            // The draft's run of a call the stored turn does not hold yet carries the draft's prefix.
            let draftPrefix = "draft-tool-"
            let callId = id.hasPrefix(draftPrefix) ? String(id.dropFirst(draftPrefix.count)) : id
            if isRunning { return Case.Step(kind: "tool", id: callId, status: "running") }
            // A call left without its result was broken off, like one a stop ended: the row says interrupted, not failed.
            let interrupted = detail?.interrupted == true || detail?.unanswered == true
            return Case.Step(
                kind: "tool", id: callId, status: isError || interrupted ? "error" : "success",
                interrupted: interrupted ? true : nil, durationMs: detail?.durationMs)
        }
    }
}
