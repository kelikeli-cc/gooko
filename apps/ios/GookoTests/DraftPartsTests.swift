import Foundation
import Testing

@testable import Gooko

/// What is streaming now, as ordered parts (`LiveDraft.parts`): the order of the parts is the order things happened
/// in, so a running tool is a step where it started. The same events come to the same parts on the server and in the
/// desktop app (test/draft-parts.test.ts).
@Suite("Draft parts")
struct DraftPartsTests {
    private static func event(_ raw: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(raw.utf8))
    }

    private static func update(_ type: String, _ index: Int, _ rest: String = "") throws -> JSONValue {
        try event(
            #"{"type":"message_update","assistantMessageEvent":{"type":"\#(type)","contentIndex":\#(index)\#(rest)}}"#)
    }

    private static let start = #"{"type":"message_start","message":{"role":"assistant"}}"#

    private static func toolStart(_ callId: String, _ name: String = "bash") throws -> JSONValue {
        try event(
            #"{"type":"tool_execution_start","toolCallId":"\#(callId)","toolName":"\#(name)","args":{},"step":{"verb":"run","activity":"command"}}"#
        )
    }

    /// The parts in a line each: a thought or text by what was written, a tool by its call and its last output line.
    private static func lines(_ draft: LiveDraft) -> [String] {
        draft.parts.map { part in
            guard let callId = part.callId, let tool = part.tool else { return "\(part.type):\(part.text)" }
            return "tool:\(callId):\(tool.name)" + (tool.tail.map { ":\($0)" } ?? "")
        }
    }

    @Test("Keeps the parts in the order things happened, a running tool where it started")
    func keepsOrder() throws {
        var view = ConversationViewState.empty
        func feed(_ events: JSONValue...) {
            for event in events { _ = ConversationReducer.applyLiveEventInPlace(event, to: &view) }
        }

        try feed(
            Self.event(Self.start), Self.update("thinking_delta", 0, #","delta":"Tests ""#),
            Self.update("thinking_delta", 0, #","delta":"first.""#),
            Self.update("thinking_end", 0, #","content":"Tests first.""#),
            // The message's block 1 is a tool call being written (not streamed): the text after it is block 2.
            Self.update("text_delta", 2, #","delta":"Running them""#))
        #expect(Self.lines(view.draft) == ["thinking:Tests first.", "text:", "text:Running them"])

        // A tool that starts before the message is stored comes after what was written, not before it.
        try feed(Self.toolStart("c1"))
        #expect(Self.lines(view.draft) == ["thinking:Tests first.", "text:", "text:Running them", "tool:c1:bash"])

        // The message is stored: what was written goes, the running tool stays.
        view = ConversationReducer.applyEntry(
            .assistant(ProjectedAssistantEntry(seq: 1, id: "a1", parts: [.text(text: "Running them")])), to: view)
        try feed(
            Self.event(#"{"type":"tool_execution_update","toolCallId":"c1","tail":"ok 3 - pairing"}"#),
            Self.toolStart("c2", "read"))
        #expect(Self.lines(view.draft) == ["tool:c1:bash:ok 3 - pairing", "tool:c2:read"])

        // The next message streams while both still run: its blocks are counted without them and come after them.
        try feed(
            Self.event(Self.start), Self.update("thinking_delta", 0, #","delta":"Mean""#),
            Self.update("thinking_delta", 0, #","delta":"while.""#))
        #expect(Self.lines(view.draft) == ["tool:c1:bash:ok 3 - pairing", "tool:c2:read", "thinking:Meanwhile."])

        // A tool that ends leaves the rest in place; one that is not running changes nothing.
        try feed(Self.event(#"{"type":"tool_execution_end","toolCallId":"c1"}"#))
        #expect(Self.lines(view.draft) == ["tool:c2:read", "thinking:Meanwhile."])
        let again = ConversationReducer.applyLiveEventInPlace(
            try Self.event(#"{"type":"tool_execution_end","toolCallId":"c1"}"#), to: &view)
        #expect(!again.draftChanged)
        try feed(Self.update("text_delta", 1, #","delta":"Done.""#))
        #expect(Self.lines(view.draft) == ["tool:c2:read", "thinking:Meanwhile.", "text:Done."])

        // The run ends: nothing of it is left.
        view = ConversationReducer.applyState(.idle, to: view)
        #expect(view.draft.parts.isEmpty)
    }

    private static func tool(_ callId: String) -> DraftPart {
        DraftPart(
            callId: callId,
            tool: DraftTool(
                name: "bash", args: nil, step: ToolStepLabel(verb: .run, activity: .command), startedAt: 1_000))
    }

    /// The draft's segments in a line each: a block of steps by its id and its steps' ids, text by its id.
    private static func rows(_ parts: [DraftPart]) -> [String] {
        MessageParser.buildDraftSegments(from: LiveDraft(parts: parts)).map { segment in
            switch segment {
            case .process(let id, let steps): return "\(id)[\(steps.map(\.id).joined(separator: ","))]"
            case .text(let id, _): return id
            }
        }
    }

    @Test("Draws a running tool as a step where it stands among the draft's parts")
    func placesTools() {
        let thought = DraftPart(type: "thinking", text: "While that runs.")
        let text = DraftPart(type: "text", text: "Here it is")
        // Tools alone (the usual case: their message is stored): one block of steps, in the order they started.
        #expect(Self.rows([Self.tool("c1"), Self.tool("c2")]) == ["draft-proc-tools[draft-tool-c1,draft-tool-c2]"])
        // A tool still running when the next thought streams stays before it, in the same block of steps.
        #expect(Self.rows([Self.tool("c1"), thought]) == ["draft-proc-0[draft-tool-c1,draft-think-0]"])
        // The block keeps its id when the tool ends and when text starts after it.
        #expect(Self.rows([thought]) == ["draft-proc-0[draft-think-0]"])
        #expect(Self.rows([thought, text]) == ["draft-proc-0[draft-think-0]", "draft-text-1"])
        // A tool that started after the text is a block of steps after it; blocks never share an id.
        #expect(
            Self.rows([Self.tool("c1"), text, Self.tool("c2")]) == [
                "draft-proc-tools[draft-tool-c1]", "draft-text-0", "draft-proc-tools-1[draft-tool-c2]",
            ])
        #expect(
            Self.rows([thought, text, Self.tool("c2"), DraftPart(type: "thinking", text: "Next.")]) == [
                "draft-proc-0[draft-think-0]", "draft-text-1", "draft-proc-2[draft-tool-c2,draft-think-2]",
            ])
        // Whitespace is nothing to show, but still a block of the message: the ids after it do not move.
        #expect(Self.rows([DraftPart(type: "text", text: " \n"), thought]) == ["draft-proc-1[draft-think-1]"])
    }

    @Test("Text written in two blocks with no step between is one piece, each block a paragraph, as once it is stored")
    func joinsText() {
        let parts = [
            DraftPart(type: "text", text: "First."), DraftPart(type: "thinking", text: "  "),
            DraftPart(type: "text", text: "Second."),
        ]
        let segments = MessageParser.buildDraftSegments(from: LiveDraft(parts: parts))
        #expect(segments == [.text(id: "draft-text-0", markdown: "First.\n\nSecond.")])
        // The stored message reads the same, so nothing moves when it takes the draft's place.
        let stored = MessageParser.buildAssistantTurn(
            from: [
                ProjectedAssistantEntry(
                    seq: 1, id: "a1", parts: [.text(text: "First."), .thinking(text: "  "), .text(text: "Second.")])
            ], toolResults: [:])
        guard case .assistant(_, let storedSegments, _, _, _, _, _, _, _)? = stored else {
            Issue.record("no turn")
            return
        }
        #expect(storedSegments.map(Self.text) == ["First.\n\nSecond."])
    }

    private static func text(_ segment: TurnSegment) -> String? {
        if case .text(_, let markdown) = segment { markdown } else { nil }
    }

    @Test("Reads and writes a draft's parts as the server sends them")
    func wire() throws {
        let raw = #"""
            {"parts":[{"type":"thinking","text":"Hm","done":true},{"type":"text","text":"On it"},
            {"type":"tool_call","callId":"t1","name":"bash","args":{"command":"pnpm test"},
            "step":{"verb":"run","target":"pnpm test","activity":"test"},"startedAt":1765000000000,"tail":"ok"}]}
            """#
        let draft = try JSONDecoder().decode(LiveDraft.self, from: Data(raw.utf8))
        #expect(Self.lines(draft) == ["thinking:Hm", "text:On it", "tool:t1:bash:ok"])
        #expect(draft.tool("t1")?.step == ToolStepLabel(verb: .run, target: "pnpm test", activity: .test))
        #expect(draft.tool("t1")?.startedAt == 1_765_000_000_000)
        #expect(draft.hasWritten)
        #expect(try JSONDecoder().decode(LiveDraft.self, from: JSONEncoder().encode(draft)) == draft)
        // A tool goes out flat, as it came in: its call and its fields side by side, no text.
        let sent = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(draft))
        guard case .array(let parts)? = sent["parts"], parts.count == 3 else {
            Issue.record("expected three parts")
            return
        }
        #expect(parts[2]["callId"]?.stringValue == "t1")
        #expect(parts[2]["name"]?.stringValue == "bash")
        #expect(parts[2]["text"] == nil)
    }
}
