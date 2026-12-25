import Foundation
import Testing
import UIKit

@testable import Gooko

/// Selected text in the real list (`ChatLab`): it stays put and stays selected while the list goes on around it.
@Suite("Selected text while the list changes", .serialized)
@MainActor
struct ChatTextSelectionTests {
    private let fixture = LabFixture.conversation()

    private func target(_ words: String, in rowId: String, _ lab: ChatLab) throws -> ChatTextSelection.Target {
        let layout = try #require(lab.controller.displayed[rowId])
        let text = try #require(ChatSelectableText.all(in: layout).first { $0.region == nil })
        let range = text.raw.range(of: words)
        try #require(range.location != NSNotFound)
        return .init(rowId: rowId, text: text, range: range)
    }

    private func selected(_ lab: ChatLab) -> String? {
        let view = lab.controller.textSelection.view
        return view.text?.text(in: view.range)
    }

    /// Where the selection starts on screen.
    private func top(_ lab: ChatLab) -> CGFloat {
        let view = lab.controller.textSelection.view
        return view.convert(view.caret(of: .start), to: lab.window).minY
    }

    @Test("At the bottom of a reply being written: the page stops following, the words stay selected to the end of it")
    func whileStreaming() async throws {
        let lab = try ChatLab("select-streaming", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        try await lab.replay(fixture.next, until: "answer1")
        await lab.pass(1200)
        #expect(abs(lab.dist) <= ChatLab.pixel, "follows until something is selected")
        let row = try #require(lab.controller.rows.last { lab.controller.displayed[$0.id] != nil })
        lab.controller.textSelection.select(try target("滚动位置的计算", in: row.id, lab))
        let was = top(lab)
        for tag in ["answer3", "answerEnd", "answerStored", "settle"] {
            try await lab.replay(fixture.next, until: tag)
            #expect(selected(lab) == "滚动位置的计算", "after \(tag)")
            #expect(abs(top(lab) - was) <= ChatLab.pixel, "after \(tag): moved by \(top(lab) - was)")
        }
        #expect(lab.dist > 24, "the reply went on below the screen")
        lab.controller.textSelection.clear()
        #expect(lab.controller.textSelection.view.superview == nil)
        #expect(!lab.controller.reader.holding)
    }

    @Test("Scrolled away until its cell shows another row, and back: still selected, over the same words")
    func scrolledAway() async throws {
        let lab = try ChatLab("select-scroll", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let row = try #require(lab.controller.rows.last)
        lab.controller.textSelection.select(try target("偏移量", in: row.id, lab))
        let view = lab.controller.textSelection.view
        let frame = view.frame
        await lab.scroll(by: -4000)
        lab.cv.layoutIfNeeded()
        #expect(!lab.cv.visibleCells.contains { ($0 as? ChatRowCell)?.rowView.currentRowId == row.id })
        #expect(selected(lab) == "偏移量")
        await lab.scroll(by: 4000)
        #expect(view.frame == frame)
        #expect(view.frame == lab.rowFrame(row.id))
        #expect(view.superview === lab.cv)
    }

    @Test("Its message goes, or its words change: nothing stays behind")
    func letsGo() async throws {
        let lab = try ChatLab("select-gone", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let row = try #require(lab.controller.rows.last)
        lab.controller.textSelection.select(try target("偏移量", in: row.id, lab))
        #expect(lab.controller.textSelection.isActive)
        let earlier = Array(fixture.history.prefix(8))
        lab.vm.applySnapshot(ChatLab.snapshot("select-gone", earlier, epoch: 2))
        await lab.pass(300)
        #expect(!lab.controller.textSelection.isActive)
        #expect(lab.controller.textSelection.view.superview == nil)
    }

    @Test(
        "A long message of the person's opens so that all of what was pressed is selected, its top staying where it is")
    func foldedMessage() async throws {
        let lines = (1...30).map { "第 \($0) 行，写得长一点，好让它在屏幕上折成两行再多一点点。" }
        let entries: [ProjectedEntry] =
            fixture.history + [
                .user(ProjectedUserEntry(seq: 9000, id: "long", text: lines.joined(separator: "\n")))
            ]
        let lab = try ChatLab("select-folded", history: entries)
        defer { lab.close() }
        await lab.pass(800)
        let was = try #require(lab.top(of: "long"))
        lab.controller.textSelection.select(try target(lines[4], in: "long", lab))
        await lab.pass(300)
        #expect(selected(lab) == lines[4])
        #expect(abs(try #require(lab.top(of: "long")) - was) <= ChatLab.pixel)
    }

    @Test("At the bottom, an earlier reply's steps opened from its menu stay on screen once the menu has closed")
    func stepsFromAMenuAtTheBottom() async throws {
        let lab = try ChatLab("menu-steps-bottom", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        #expect(lab.controller.reader.mode == .following)
        let earlier = lab.controller.rows.last(where: \.stepsAside)
        let row = try #require(earlier)
        // As UIKit does it: the menu opens, its action runs, then it has closed.
        lab.controller.holdStill(true)
        lab.controller.showSteps(of: row)
        await lab.settle()
        let opened = try #require(lab.top(of: row.id))
        lab.controller.holdStill(false, resume: true)
        await lab.pass(800)
        let after = try #require(lab.top(of: row.id))
        #expect(abs(after - opened) <= ChatLab.pixel)
        #expect(lab.controller.displayed[row.id]?.asideTop != nil)
        #expect(lab.dist > 24, "the steps push the end of the page below the screen")
    }

    private func reply(_ markdown: String, seq: Int) -> ProjectedEntry {
        .assistant(ProjectedAssistantEntry(seq: seq, id: "reply\(seq)", parts: [.text(text: markdown)]))
    }

    @Test("Over a code block scrolled sideways, away and back: the highlight is where the code is drawn now")
    func sidewaysAwayAndBack() async throws {
        let wide = "```swift\nlet names = " + String(repeating: "alpha beta gamma ", count: 12) + "\n```"
        // Enough of them that another row's cell shows it when it comes back.
        let entries = (0..<30).flatMap { n -> [ProjectedEntry] in
            [.user(ProjectedUserEntry(seq: 9000 + n * 2, id: "u\(n)", text: "Next")), reply(wide, seq: 9001 + n * 2)]
        }
        let lab = try ChatLab("select-sideways", history: fixture.history + entries)
        defer { lab.close() }
        await lab.pass(800)
        let row = try #require(lab.controller.rows.last)
        func shown() -> ChatRowView? {
            lab.cv.visibleCells.compactMap { ($0 as? ChatRowCell)?.rowView }.first { $0.currentRowId == row.id }
        }
        let code = try #require(shown()?.codes.first)
        let scroller = try #require(code.subviews.compactMap { $0 as? UIScrollView }.first)
        scroller.contentOffset.x = 200
        lab.controller.textSelection.select(try target("gamma", in: row.id, lab))
        let view = lab.controller.textSelection.view
        #expect(view.text?.offsets == shown()?.sidewaysOffsets)
        await lab.scroll(by: -3000)
        await lab.scroll(by: 3000)
        let offsets = try #require(shown()?.sidewaysOffsets)
        #expect(view.text?.offsets == offsets)
    }

    @Test("Going to the bottom lets go of the selection, so a reply coming in is followed again")
    func toTheBottom() async throws {
        let lab = try ChatLab("select-bottom", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let row = try #require(lab.controller.rows.last)
        lab.controller.textSelection.select(try target("偏移量", in: row.id, lab))
        await lab.scroll(by: -600)
        #expect(lab.controller.textSelection.isActive)
        lab.controller.scrollToBottom()
        await lab.pass(1500)
        #expect(!lab.controller.textSelection.isActive)
        #expect(lab.controller.reader.sticksToBottom)
    }

    @Test("Select all in a reply still being written takes what has come since the menu opened")
    func selectAllWhileStreaming() async throws {
        let lab = try ChatLab("select-all", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        try await lab.replay(fixture.next, until: "answer1")
        await lab.pass(1200)
        let row = try #require(lab.controller.rows.last { lab.controller.displayed[$0.id] != nil })
        lab.controller.textSelection.select(try target("滚动位置的计算", in: row.id, lab))
        let before = try #require(lab.controller.textSelection.view.text?.length)
        try await lab.replay(fixture.next, until: "answer3")
        lab.controller.textSelection.selectAll()
        let view = lab.controller.textSelection.view
        #expect(view.range.length > before)
        #expect(view.range.length == view.text?.length)
    }

    /// The actions of a row's menu pressed on `words`, group by group.
    private func menu(on words: String, of rowId: String, _ lab: ChatLab) throws -> [[UIAction]] {
        let row = try #require(lab.controller.rows.first { $0.id == rowId })
        let pressed = try target(words, in: rowId, lab)
        let point = pressed.text.caret(at: pressed.range.location)
        let range = try #require(pressed.text.block(at: CGPoint(x: point.midX + 4, y: point.midY)))
        var press = ChatPress(point: CGPoint(x: point.midX, y: point.midY))
        press.inMessage = .init(rowId: rowId, text: pressed.text, range: range)
        return lab.controller.rowMenu(row, link: nil, press: press).children.compactMap {
            ($0 as? UIMenu)?.children.compactMap { $0 as? UIAction }
        }
    }

    @Test("Copy in a message's menu takes the paragraph pressed; a message of one paragraph offers no second copy")
    func menuOfAPassage() async throws {
        let table = "| a |\n| --- |\n| x<br>y |"
        let lab = try ChatLab(
            "select-menu",
            history: fixture.history + [
                .user(ProjectedUserEntry(seq: 9000, id: "ask1", text: "Go")),
                reply("First\n\n**Second**\n\n" + table, seq: 9001),
                .user(ProjectedUserEntry(seq: 9002, id: "ask2", text: "Go")),
                reply("Alone", seq: 9003),
            ])
        defer { lab.close() }
        await lab.pass(800)
        let rows = ["reply9001", "reply9003"]
        let saved = UIPasteboard.general.string
        defer { UIPasteboard.general.string = saved }

        let long = try menu(on: "Second", of: rows[0], lab)
        long[0][0].performWithSender(nil, target: nil)
        #expect(UIPasteboard.general.string == "Second")
        long[1][0].performWithSender(nil, target: nil)
        #expect(UIPasteboard.general.string == "First\n\nSecond\n\na\nx\ny")
        long[1][1].performWithSender(nil, target: nil)
        #expect(UIPasteboard.general.string?.hasSuffix(table) == true, "the Markdown exactly as written")

        let alone = try menu(on: "Alone", of: rows[1], lab)
        #expect(alone[1].map(\.title) == [L10n.t("tasks.new")])
    }

    @Test("A selection never takes a touch meant for the list, only those on its handles")
    func touches() async throws {
        let lab = try ChatLab("select-touch", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let row = try #require(lab.controller.rows.last)
        lab.controller.textSelection.select(try target("内容在读者上方变高", in: row.id, lab))
        let view = lab.controller.textSelection.view
        let start = view.caret(of: .start)
        let end = view.caret(of: .end)
        #expect(view.handle(at: CGPoint(x: start.midX, y: start.minY - 6)) == .start)
        #expect(view.handle(at: CGPoint(x: end.midX, y: end.maxY + 6)) == .end)
        #expect(view.hitTest(CGPoint(x: end.midX + 80, y: end.maxY + 60), with: nil) == nil)
    }
}
