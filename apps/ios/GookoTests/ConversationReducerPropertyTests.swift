import Foundation
import TearPBT
import TearPBTSwiftTesting
import Testing
@testable import Gooko

@Suite("ConversationReducer Properties")
struct ConversationReducerPropertyTests {
    private static func makeEntry(seq: Int, role: String = "user", text: String = "msg") -> ProjectedEntry {
        switch role {
        case "assistant":
            .assistant(ProjectedAssistantEntry(seq: seq, id: "e-\(seq)", parts: [.text(text: text)]))
        case "toolResult":
            .toolResult(ProjectedToolResultEntry(seq: seq, id: "e-\(seq)", callId: "c-\(seq)", output: text))
        default:
            .user(ProjectedUserEntry(seq: seq, id: "e-\(seq)", text: text))
        }
    }

    private enum SampleLiveEvent: Sendable {
        case messageStart(role: String)
        case textDelta(index: Int, delta: String)
        case thinkingDelta(index: Int, delta: String)
        case textEnd(index: Int, content: String)
        case compactionStart
        case compactionEnd
        case interrupted(messages: [String])

        var json: JSONValue {
            switch self {
            case let .messageStart(role):
                return .object(["type": .string("message_start"), "message": .object(["role": .string(role)])])
            case let .textDelta(index, delta):
                return .object([
                    "type": .string("message_update"),
                    "assistantMessageEvent": .object([
                        "type": .string("text_delta"),
                        "contentIndex": .number(Double(index)),
                        "delta": .string(delta),
                    ]),
                ])
            case let .thinkingDelta(index, delta):
                return .object([
                    "type": .string("message_update"),
                    "assistantMessageEvent": .object([
                        "type": .string("thinking_delta"),
                        "contentIndex": .number(Double(index)),
                        "delta": .string(delta),
                    ]),
                ])
            case let .textEnd(index, content):
                return .object([
                    "type": .string("message_update"),
                    "assistantMessageEvent": .object([
                        "type": .string("text_end"),
                        "contentIndex": .number(Double(index)),
                        "content": .string(content),
                    ]),
                ])
            case .compactionStart:
                return .object(["type": .string("compaction_start"), "reason": .string("manual")])
            case .compactionEnd:
                return .object(["type": .string("compaction_end")])
            case let .interrupted(messages):
                return .object([
                    "type": .string("gooko_interrupted"), "messages": .array(messages.map(JSONValue.string)),
                ])
            }
        }

        static let gen: Gen<SampleLiveEvent> = Gen.oneOf([
            Gen.oneOf([Gen.constant("assistant"), Gen.constant("user")]).map { .messageStart(role: $0) },
            Gen.tuple(Gen.int(in: 0...3), Gen.string(maxLength: 16, charset: .unicode)).map {
                .textDelta(index: $0.0, delta: $0.1)
            },
            Gen.tuple(Gen.int(in: 0...3), Gen.string(maxLength: 16, charset: .unicode)).map {
                .thinkingDelta(index: $0.0, delta: $0.1)
            },
            Gen.tuple(Gen.int(in: 0...3), Gen.string(maxLength: 16, charset: .unicode)).map {
                .textEnd(index: $0.0, content: $0.1)
            },
            Gen.constant(.compactionStart),
            Gen.constant(.compactionEnd),
            Gen.array(Gen.string(minLength: 1, maxLength: 12, charset: .ascii), minLength: 1, maxLength: 3).map {
                .interrupted(messages: $0)
            },
        ])
    }

    @Test(
        "applyLiveEvent and applyLiveEventInPlace are equivalent across arbitrary event sequences",
        .tearProperty(profile: .pr))
    func liveEventValueAndInPlaceEquivalence() throws {
        try checkProperty(
            Gen.array(SampleLiveEvent.gen, minLength: 1, maxLength: 12),
            config: PropertyConfig(failureDir: "none")
        ) { cx, events in
            var valueView = ConversationViewState.empty
            valueView.loaded = true
            valueView.state = ConversationState(running: true, streaming: true, model: nil, thinkingLevel: nil)
            var inPlaceView = valueView

            for ev in events {
                valueView = ConversationReducer.applyLiveEvent(ev.json, to: valueView)
                ConversationReducer.applyLiveEventInPlace(ev.json, to: &inPlaceView)
                try cx.assert(valueView == inPlaceView, "in-place and value live reducers diverged")
            }
        }
    }

    @Test(
        "prependHistory and applySnapshot(preserving:) keep entry sequences strictly unique and ordered",
        .tearProperty(profile: .pr))
    func entriesRemainUniqueAndOrdered() throws {
        let paramsGen = Gen.tuple(
            Gen.int(in: 1...8),
            Gen.int(in: 1...6),
            Gen.int(in: 0...5),
            Gen.int(in: 1...3),
            Gen.int(in: 1...3)
        )
        try checkProperty(paramsGen, config: PropertyConfig(failureDir: "none")) { cx, tuple in
            let (baseStart, prevLen, overlapOffset, prevEpoch, nextEpoch) = tuple
            let prevEntries = (baseStart..<(baseStart + prevLen)).map { Self.makeEntry(seq: $0) }
            var view = ConversationViewState(
                loaded: true,
                epoch: prevEpoch,
                entries: prevEntries,
                total: prevEntries.count,
                state: .idle,
                draft: .empty,
                interrupted: [],
                loadingHistory: true
            )

            // Prepend a history page overlapping or strictly older than current window.
            let histStart = max(1, baseStart - 2)
            let histPage = (histStart...baseStart).map { Self.makeEntry(seq: $0) }
            view = ConversationReducer.prependHistory(histPage, to: view)
            let seqsAfterPrepend = view.entries.map(\.seq)
            try cx.assert(Set(seqsAfterPrepend).count == seqsAfterPrepend.count, "duplicate seq after prependHistory")
            try cx.assert(seqsAfterPrepend == seqsAfterPrepend.sorted(), "unsorted seq after prependHistory")
            try cx.assert(!view.loadingHistory, "loadingHistory must clear after prependHistory")

            // Apply a new snapshot with optional overlap and same/different epoch.
            let snapStart = baseStart + overlapOffset
            let snapEntries = (snapStart..<(snapStart + 4)).map { Self.makeEntry(seq: $0) }
            let payload = SnapshotPayload(
                conversation: "main",
                epoch: nextEpoch,
                seq: snapEntries.last?.seq ?? snapStart,
                entries: snapEntries,
                total: snapEntries.count,
                state: .idle,
                draft: .empty,
                interrupted: []
            )
            let merged = ConversationReducer.applySnapshot(payload, preserving: view)
            let mergedSeqs = merged.entries.map(\.seq)
            try cx.assert(Set(mergedSeqs).count == mergedSeqs.count, "duplicate seq after applySnapshot(preserving:)")
            try cx.assert(mergedSeqs == mergedSeqs.sorted(), "unsorted seq after applySnapshot(preserving:)")
        }
    }

    @Test("draft clearing obeys role and streaming invariants", .tearProperty(profile: .pr))
    func draftClearingInvariants() throws {
        let genInput = Gen.tuple(
            Gen.oneOf([Gen.constant("user"), Gen.constant("toolResult"), Gen.constant("assistant")]),
            Gen.string(minLength: 1, maxLength: 20, charset: .unicode),
            Gen.bool()
        )
        try checkProperty(genInput, config: PropertyConfig(failureDir: "none")) { cx, tuple in
            let (role, delta, nextStreaming) = tuple
            var view = ConversationViewState.empty
            view.loaded = true
            view.state = ConversationState(running: true, streaming: true, model: nil, thinkingLevel: nil)
            view = ConversationReducer.applyLiveEvent(SampleLiveEvent.textDelta(index: 0, delta: delta).json, to: view)
            try cx.assert(view.draft.hasWritten, "delta must populate the draft")

            let afterEntry = ConversationReducer.applyEntry(Self.makeEntry(seq: 1, role: role), to: view)
            if role == "assistant" {
                try cx.assert(afterEntry.draft.parts.isEmpty, "assistant entry must clear what was streamed")
            } else {
                try cx.assert(
                    afterEntry.draft.parts == view.draft.parts, "non-assistant entry must preserve the draft")
            }

            let afterState = ConversationReducer.applyState(
                ConversationState(running: nextStreaming, streaming: nextStreaming, model: nil, thinkingLevel: nil),
                to: view
            )
            if !nextStreaming {
                try cx.assert(afterState.draft == view.draft.withoutRun, "non-streaming state must clear draft run")
            }
        }
    }

    @Test("requiresResubscribe matches exact cursor continuity condition", .tearProperty(profile: .pr))
    func requiresResubscribeExact() throws {
        let genInput = Gen.tuple(
            Gen.option(Gen.tuple(Gen.int(in: 0...4), Gen.int(in: 0...10))),
            Gen.int(in: 0...4),
            Gen.int(in: 0...11)
        )
        try checkProperty(genInput, config: PropertyConfig(failureDir: "none")) { cx, tuple in
            let (rawCursor, epoch, seq) = tuple
            let cursor = rawCursor.map { ConversationCursor(epoch: $0.0, seq: $0.1) }
            let expected = cursor == nil || cursor!.epoch != epoch || cursor!.seq + 1 != seq
            try cx.assert(
                ConversationReducer.requiresResubscribe(cursor: cursor, epoch: epoch, seq: seq) == expected,
                "requiresResubscribe mismatch"
            )
        }
    }
}
