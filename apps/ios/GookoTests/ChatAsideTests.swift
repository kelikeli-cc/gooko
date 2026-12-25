import Testing
import UIKit

@testable import Gooko

@Suite("What an earlier reply no longer says at rest")
@MainActor
struct ChatAsideTests {
    private let step = ProcessStep.tool(
        id: "t", name: "bash", summary: "Ran", isError: false, output: "ok", isRunning: false, detail: nil)

    private func reply(_ id: String, stop: EntryStop? = nil) -> DisplayItem {
        .assistant(
            id: id,
            segments: [
                .process(id: "p-\(id)", steps: [step]), .text(id: "t-\(id)", markdown: "Done, two were fixed."),
            ],
            toolImages: [], stop: stop, files: [:], durationMs: 52_000)
    }
    private func message(_ id: String) -> DisplayItem {
        .user(id: id, text: "And the rest?", files: [], answers: [])
    }
    private func card(_ id: String) -> DisplayItem {
        let card = RunResultCardItem(
            conversationId: "c", title: "Offline maps", state: .done, reply: "Four pictures.", at: 1,
            preview: "Four pictures.")
        return .runResultCards(id: id, cards: [card], rest: nil, time: "10:00")
    }
    private func rows(_ items: [DisplayItem]) -> [ChatRow] {
        ChatRow.rows(items: items, draft: [], isGenerating: false, isCompacting: false)
    }
    private func words(_ row: ChatRow, expanded: Set<String> = []) -> [String] {
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        let context = ChatLayoutContext(width: 393, palette: palette, expanded: expanded, collapsed: [])
        return ChatRowLayoutEngine.layout(row, context: context).nodes.compactMap {
            if case .text(_, let text) = $0 { text.attributed.string } else { nil }
        }
    }
    private var worked: String { L10n.t("process.processed", MessageParser.formatTurnDuration(52_000)) }

    @Test("The line of the steps is over the latest reply only; an earlier one opens them under itself")
    func earlierReply() throws {
        let shown = rows([reply("a"), message("u"), reply("b")])
        #expect(words(shown[2]).first == worked)
        #expect(!words(shown[0]).contains(worked))
        #expect(shown[0].stepsMenu {} != nil)
        #expect(shown[2].stepsMenu {} == nil)
        #expect(shown[0].stepsMenu(expanded: ["proc:p-a"]) {} == nil, "open over the reply already")
        let opened = words(shown[0], expanded: [shown[0].asideKey])
        let line = try #require(opened.firstIndex(of: worked))
        #expect(line > 0, "under the reply, not over it")
    }

    @Test("A turn that was stopped keeps its line, which says so")
    func stoppedReply() {
        let shown = rows([reply("a", stop: .aborted()), message("u"), reply("b")])
        #expect(words(shown[0]).first?.contains(L10n.t("chat.row.stopped")) == true)
    }

    @Test("A result's preview goes once the assistant replied to it, and not because of a reply to the person")
    func previewAfterReply() {
        #expect(words(rows([card("n")])[0]).contains("Four pictures."))
        #expect(!words(rows([card("n"), reply("a")])[0]).contains("Four pictures."))
        #expect(words(rows([card("n"), reply("a", stop: .aborted())])[0]).contains("Four pictures."), "cut off")
        #expect(words(rows([card("n"), message("u"), reply("a")])[0]).contains("Four pictures."))
    }

    @Test("Scrolled up when a newer turn begins, the line stays; at the bottom it goes")
    func heldWhileReading() {
        for reading in [true, false] {
            var held = ChatHeldLines()
            var before = rows([reply("a")])
            held.update(&before, reading: reading)
            var after = rows([reply("a"), message("u"), reply("b")])
            held.update(&after, reading: reading)
            #expect(after[0].stepsAside == !reading)
        }
    }
}
