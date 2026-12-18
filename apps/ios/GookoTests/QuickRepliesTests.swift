import Foundation
import Testing
import UIKit
@testable import Gooko

/// The quick replies under the latest turn (`Dock.next`).
@Suite("Quick replies under the latest turn")
struct QuickRepliesTests {
    private let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
    private let next = DockNext(callId: "call-9", replies: ["继续 P1", "先停一下"])

    private func turn(_ id: String, todo: String? = "看看 PR") -> DisplayItem {
        .assistant(
            id: id, segments: [.text(id: "\(id)-t", markdown: "Done. Go on?")], toolImages: [], stop: nil, files: [:],
            durationMs: nil, todo: todo)
    }

    private func buttons(_ row: ChatRow) -> [(String, ChatAction)] {
        let layout = ChatRowLayoutEngine.layout(
            row, context: ChatLayoutContext(width: 393, palette: palette, expanded: []))
        return layout.nodes.compactMap {
            if case .button(_, let title, let action, _) = $0 { (title, action) } else { nil }
        }
    }

    @Test("The latest finished turn shows them under its to-do; an earlier turn and a running one do not")
    func onlyTheLatestSettledTurn() {
        let rows = ChatRow.rows(items: [turn("a"), turn("b")], draft: [], isGenerating: false, next: next)
        #expect(rows[0].quickReplies == nil)
        #expect(rows[1].quickReplies == next)
        let shown = buttons(rows[1])
        #expect(shown.map(\.0) == ["继续 P1", "先停一下"])
        #expect(shown.first?.1 == .quickReply(callId: "call-9", label: "继续 P1"))
        #expect(
            ChatRow.rows(items: [turn("a")], draft: [], isGenerating: true, next: next).allSatisfy {
                $0.quickReplies == nil
            })
        #expect(
            ChatRow.rows(items: [turn("a")], draft: [], isGenerating: false, atLatest: false, next: next)[0]
                .quickReplies == nil)
    }

    @Test("Replies stand in for the to-do line, also after a tap; the recommended one is solid, the other outlined")
    func repliesReplaceTheTodoLine() {
        let offered = ChatRow.rows(items: [turn("a")], draft: [], isGenerating: false, next: next)[0]
        #expect(offered.ownerTodo == nil)
        let layout = ChatRowLayoutEngine.layout(
            offered, context: ChatLayoutContext(width: 393, palette: palette, expanded: []))
        let styles: [ChatButtonStyle] = layout.nodes.compactMap {
            if case .button(_, _, _, let style) = $0 { style } else { nil }
        }
        #expect(styles == [.primary, .outline])
        let tapped = ChatRow.rows(items: [turn("a")], draft: [], isGenerating: false, next: next, replySent: true)[0]
        #expect(tapped.ownerTodo == nil)
        #expect(tapped.quickReplies == nil)
        #expect(ChatRow.rows(items: [turn("a")], draft: [], isGenerating: false)[0].ownerTodo == "看看 PR")
    }

    @Test("Buttons without a to-do line; the dock decodes them and a server without them decodes too")
    func withoutTodoAndDecoding() throws {
        let rows = ChatRow.rows(items: [turn("a", todo: nil)], draft: [], isGenerating: false, next: next)
        #expect(buttons(rows[0]).count == 2)
        let dock = try JSONDecoder().decode(
            Dock.self,
            from: Data(
                #"{"queue":[],"handoff":[],"notes":[],"attention":[],"notices":[],"next":{"callId":"c","replies":["Yes"]}}"#
                    .utf8))
        #expect(dock.next == DockNext(callId: "c", replies: ["Yes"]))
        let old = try JSONDecoder().decode(
            Dock.self, from: Data(#"{"queue":[],"handoff":[],"notes":[],"attention":[],"notices":[]}"#.utf8))
        #expect(old.next == nil)
        let sent = try JSONEncoder().encode(Command.prompt(message: "Yes", next: "c"))
        let json = try JSONSerialization.jsonObject(with: sent) as? [String: String]
        #expect(json == ["type": "prompt", "message": "Yes", "next": "c"])
    }
}
