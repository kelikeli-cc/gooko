import Foundation
import Testing
import UIKit

@testable import Gooko

/// Selecting text over the drawn rows: which character is under a point, what a press selects, and what is copied.
@MainActor
@Suite("Text selected in place in a message")
struct ChatSelectableTextTests {
    static let trip = """
        ## 周末海边计划

        这次先去东边的海湾，**周六上午出发**，周日傍晚回来。路上大约两个半小时，*中途*可以在服务区休息一次。

        出发前要确认三件事：

        - 酒店已经订好 and paid
        - 带一把伞 🌧️，别忘了
          - 蓝色那把
        - 充电器

        1. 交通 300 元
        2. 住宿 680 元

        > 提醒：`Seaside Café` 周日不营业。

        详见 [沿海公路指南](https://example.com/coast)，或 https://example.com/map 。

        ```swift
        func total(_ items: [Int]) -> Int {
            // **keep these**  and	the tab
            items.reduce(0, +)
        }
        ```

        | 项目 | 金额 |
        | --- | ---: |
        | 住宿 | **680** |
        | 吃饭 |  |

        Bring Mia 👩‍👩‍👧 along.
        """

    static let tripAsRead = """
        周末海边计划

        这次先去东边的海湾，周六上午出发，周日傍晚回来。路上大约两个半小时，中途可以在服务区休息一次。

        出发前要确认三件事：

        • 酒店已经订好 and paid
        • 带一把伞 🌧️，别忘了
          ◦ 蓝色那把
        • 充电器
        1. 交通 300 元
        2. 住宿 680 元

        提醒：Seaside Café 周日不营业。

        详见 沿海公路指南，或 https://example.com/map 。

        func total(_ items: [Int]) -> Int {
            // **keep these**  and	the tab
            items.reduce(0, +)
        }

        项目	金额
        住宿	680
        吃饭	

        Bring Mia 👩‍👩‍👧 along.
        """

    private func layout(
        _ kind: ChatRow.Kind, expanded: Set<String> = [], size: UIContentSizeCategory = .large,
        mentions: [MentionTarget] = []
    ) -> ChatRowLayout {
        let traits = UITraitCollection {
            $0.userInterfaceStyle = .light
            $0.preferredContentSizeCategory = size
        }
        return ChatRowLayoutEngine.layout(
            ChatRow(id: "r1", kind: kind, gapAbove: 0),
            context: ChatLayoutContext(
                width: 393, palette: ChatPalette.resolve(traits), expanded: expanded, mentions: mentions))
    }

    private func reply(_ markdown: String) -> ChatRow.Kind {
        .assistant(
            segments: [.text(id: "t1", markdown: markdown)], toolImages: [], stop: nil, files: [:], streaming: false)
    }

    private func message(_ layout: ChatRowLayout) throws -> ChatSelectableText {
        try #require(ChatSelectableText.all(in: layout).first { $0.region == nil })
    }

    /// Where `words` are drawn.
    private func place(_ words: String, in text: ChatSelectableText) throws -> CGPoint {
        let range = text.raw.range(of: words)
        try #require(range.location != NSNotFound, "\(words) is not drawn")
        let rect = try #require(text.rects(range).first)
        return CGPoint(x: rect.midX, y: rect.midY)
    }

    private func pressed(_ words: String, in text: ChatSelectableText) throws -> String {
        text.text(in: try #require(text.block(at: place(words, in: text))))
    }

    @Test(
        "A point on a character finds it, at every text size: Chinese, Latin, emoji, links, code and cells",
        arguments: [UIContentSizeCategory.large, .accessibilityExtraExtraExtraLarge])
    func pointsAndCharacters(size: UIContentSizeCategory) async throws {
        let text = try message(layout(reply(Self.trip), size: size))
        var at = 0
        var checked = 0
        while at < text.length {
            let next = text.index(at, movedBy: 1)
            defer { at = next }
            // Every character in turn: the tests with a clock share the main thread.
            if at.isMultiple(of: 16) { await Task.yield() }
            let rects = text.rects(NSRange(location: at, length: next - at))
            // Line breaks, joiners and what a code block has scrolled out of sight have no place of their own.
            let shown = !text.text(in: NSRange(location: at, length: next - at)).isEmpty
            guard shown, rects.count == 1, let rect = rects.first, rect.width > 3 else { continue }
            let leading = text.index(at: CGPoint(x: rect.minX + 0.2 * rect.width, y: rect.midY))
            let trailing = text.index(at: CGPoint(x: rect.maxX - 0.2 * rect.width, y: rect.midY))
            let words = text.raw.substring(with: NSRange(location: at, length: next - at))
            // What has no width beside it (a joiner, a tab the marker fills) stands at the same place.
            func beside(_ a: Int, _ b: Int) -> String {
                text.text(in: NSRange(min(a, b)..<max(a, b))).trimmingCharacters(in: .whitespaces)
            }
            #expect(beside(leading, at).isEmpty, "\(words)")
            #expect(beside(trailing, next).isEmpty, "\(words)")
            #expect(leading < trailing, "\(words)")
            checked += 1
        }
        #expect(checked > 200)
    }

    @Test("An emoji of several characters is one: a selection never ends inside it")
    func wholeEmoji() throws {
        let text = try message(layout(reply("ab👩‍👩‍👧cd")))
        let family = text.raw.range(of: "👩‍👩‍👧")
        let rect = try #require(text.rects(family).first)
        for x in stride(from: rect.minX, through: rect.maxX, by: 1) {
            let index = text.index(at: CGPoint(x: x, y: rect.midY))
            #expect(index <= family.location || index >= NSMaxRange(family))
        }
        #expect(text.index(family.location, movedBy: 1) == NSMaxRange(family))
        #expect(text.index(NSMaxRange(family), movedBy: -1) == family.location)
    }

    @Test("A press selects the paragraph, heading, quote, list item without its marker, code block or cell it is on")
    func pressSelectsItsBlock() throws {
        let text = try message(layout(reply(Self.trip)))
        #expect(try pressed("海边", in: text) == "周末海边计划")
        #expect(
            try pressed("服务区", in: text) == "这次先去东边的海湾，周六上午出发，周日傍晚回来。路上大约两个半小时，中途可以在服务区休息一次。")
        #expect(try pressed("带一把伞", in: text) == "带一把伞 🌧️，别忘了")
        #expect(try pressed("蓝色", in: text) == "蓝色那把")
        #expect(try pressed("680 元", in: text) == "住宿 680 元")
        #expect(try pressed("不营业", in: text) == "提醒：Seaside Café 周日不营业。")
        #expect(try pressed("沿海公路", in: text) == "详见 沿海公路指南，或 https://example.com/map 。")
        #expect(
            try pressed("reduce", in: text)
                == "func total(_ items: [Int]) -> Int {\n    // **keep these**  and\tthe tab\n    items.reduce(0, +)\n}"
        )
        #expect(try pressed("吃饭", in: text) == "吃饭")
        // On the marker itself, and right of the words.
        let item = text.raw.range(of: "•\t带一把伞")
        let marker = try #require(text.rects(NSRange(location: item.location, length: 1)).first)
        let onMarker = try #require(text.block(at: CGPoint(x: marker.midX, y: marker.midY)))
        #expect(text.text(in: onMarker) == "带一把伞 🌧️，别忘了")
        let beside = try #require(text.block(at: CGPoint(x: 380, y: marker.midY)))
        #expect(beside == onMarker)
    }

    @Test("Away from any words, a press means the nearest ones")
    func pressBesideTheText() throws {
        let text = try message(layout(reply("第一段\n\n第二段\n\n---\n\n第三段")))
        #expect(text.block(at: CGPoint(x: 200, y: -300)).map(text.text) == "第一段")
        #expect(text.block(at: CGPoint(x: 200, y: 4000)).map(text.text) == "第三段")
        let table = try message(layout(reply("| a | b |\n| --- | --- |\n| c |  |")))
        let empty = try #require(table.pieces.last)
        #expect(table.block(at: CGPoint(x: empty.box.midX, y: empty.box.midY)).map(table.text) == "c")
        #expect(ChatSelectableText.all(in: layout(.thinking(label: "Thinking"))).isEmpty)
    }

    @Test("The person's own words: a line as they typed it, asterisks, links and blank lines included")
    func ownMessage() throws {
        let written = "先看 **这个**\n\n- https://example.com/a/b?c=1\n@gooko 再说 🙂"
        let main = MentionTarget(id: "main", name: "Gooko", conversationId: "main_u1")
        let text = try message(
            layout(.user(text: written, files: [], answers: []), mentions: [main]))
        #expect(try pressed("先看", in: text) == "先看 **这个**")
        #expect(try pressed("再说", in: text) == "@Gooko 再说 🙂")
        let all = text.text(in: NSRange(location: 0, length: text.length))
        #expect(all == written.replacingOccurrences(of: "@gooko", with: "@Gooko"))
        // The blank line means the nearest line with words.
        let first = try place("先看", in: text)
        let third = try place("- ", in: text)
        let blank = text.block(at: CGPoint(x: first.x, y: (first.y + third.y) / 2)).map(text.text)
        #expect(blank == "先看 **这个**" || blank == "- https://example.com/a/b?c=1")
    }

    @Test("A selection across paragraphs, list items, code and a table is copied as it reads")
    func acrossBlocks() throws {
        let text = try message(layout(reply(Self.trip)))
        func between(_ from: String, _ to: String) -> String {
            let start = text.raw.range(of: from).location
            return text.text(in: NSRange(start..<NSMaxRange(text.raw.range(of: to))))
        }
        #expect(between("三件事", "带一把伞") == "三件事：\n\n• 酒店已经订好 and paid\n• 带一把伞")
        #expect(between("别忘了", "充电") == "别忘了\n  ◦ 蓝色那把\n• 充电")
        #expect(between("680 元", "Seaside") == "680 元\n\n提醒：Seaside")
        #expect(between("reduce", "金额") == "reduce(0, +)\n}\n\n项目\t金额")
        // Ending right after a paragraph takes no blank line along.
        let start = text.raw.range(of: "三件事")
        #expect(text.text(in: NSRange(location: start.location, length: 5)) == "三件事：")
    }

    @Test("Copy all, and everything selected, give the message as it reads, its code character for character")
    func wholeMessage() throws {
        let row = ChatRow(id: "r1", kind: reply(Self.trip), gapAbove: 0)
        #expect(row.readableText == Self.tripAsRead)
        #expect(row.copyableText == Self.trip)
        let text = try message(layout(row.kind))
        #expect(text.text(in: NSRange(location: 0, length: text.length)) == Self.tripAsRead)
        // The person's own words are copied as typed.
        let own = ChatRow(id: "r2", kind: .user(text: "Is it **ready**?", files: [], answers: []), gapAbove: 0)
        #expect(own.readableText == "Is it **ready**?")
    }

    @Test("An empty cell keeps the columns after it in place, and a handle on it has a height")
    func emptyFirstCell() throws {
        let markdown = "|  | Q1 | Q2 |\n| --- | --- | --- |\n| Cost | 10 | 20 |"
        #expect(ChatPlainText.render(markdown) == "\tQ1\tQ2\nCost\t10\t20")
        let text = try message(layout(reply(markdown)))
        #expect(text.wholeText == "\tQ1\tQ2\nCost\t10\t20")
        #expect(text.caret(at: 0).height > 10)
        let first = text.raw.range(of: "Q1")
        #expect(text.text(in: first) == "Q1")
    }

    @Test("From the end of a list item, what is copied starts with the next one")
    func fromTheEndOfAnItem() throws {
        let text = try message(layout(reply("- one\n- two")))
        let end = NSMaxRange(text.raw.range(of: "one"))
        #expect(text.text(in: NSRange(location: end, length: text.length - end)) == "• two")
    }

    @Test("A reply that is only a picture without a description still has something to copy")
    func pictureAlone() {
        let row = ChatRow(id: "r1", kind: reply("![](https://example.com/a.png)"), gapAbove: 0)
        #expect(row.readableText == "![](https://example.com/a.png)")
    }

    @Test("A thought and a note are texts of their own beside the message")
    func regions() throws {
        let kind = ChatRow.Kind.assistant(
            segments: [
                .process(
                    id: "p1", steps: [.thinking(id: "k1", text: "First **this**.\nThen that.")]),
                .text(id: "t1", markdown: "Done."),
            ], toolImages: [], stop: nil, files: [:], streaming: false)
        let row = layout(kind, expanded: ["proc:p1", "thought:k1"])
        let texts = ChatSelectableText.all(in: row)
        #expect(
            texts.map { $0.text(in: NSRange(location: 0, length: $0.length)) } == ["Done.", "First this.\nThen that."])
        #expect(texts[0].region == nil)
        #expect(texts[1].region.map { row.regions[$0].title } == L10n.t("process.thinkingTitle"))
    }

    @Test("The highlight covers the words selected, follows a code block scrolled sideways and stays inside it")
    func highlight() throws {
        let long = String(repeating: "abcdefghij ", count: 20)
        let row = layout(reply("Before\n\n```\n\(long)\n```\n\nAfter"))
        let text = try message(row)
        let block = try #require(text.pieces.first { $0.scroller != nil })
        let window = try #require(block.window)
        let whole = NSRange(block.start..<block.end)
        #expect(text.rects(whole).allSatisfy { window.contains($0) })
        let atRest = text.caret(at: block.start + 10).minX
        text.offsets[try #require(block.scroller)] = 40
        #expect(abs(text.caret(at: block.start + 10).minX - (atRest - 40)) < 0.5)
        // Scrolled out on the left, an end waits at the edge.
        #expect(text.caret(at: block.start).minX == window.minX)
        // One line's height per line: nothing between two lines of a paragraph is left unmarked.
        let paragraph = try message(layout(reply(String(repeating: "很长的一段话，", count: 20))))
        let lines = paragraph.rects(NSRange(location: 0, length: paragraph.length))
        #expect(lines.count > 3)
        for (above, below) in zip(lines, lines.dropFirst()) { #expect(abs(above.maxY - below.minY) < 1) }
    }

    @Test("A reply that goes on keeps the words selected; they are let go when they themselves change")
    func followsAGrowingReply() throws {
        let before = try message(layout(reply("第一段说明\n\n第二段还在")))
        let range = before.raw.range(of: "一段说")
        let grown = ChatSelectableText.all(in: layout(reply("第一段说明\n\n第二段还在写\n\n- 新的")))
        let same = try #require(ChatSelectableText.follow(range, of: before, in: grown))
        #expect(same.range == range)
        // Something came in above them.
        let moved = ChatSelectableText.all(in: layout(reply("新开头\n\n第一段说明\n\n第二段")))
        let found = try #require(ChatSelectableText.follow(range, of: before, in: moved))
        #expect(found.text.text(in: found.range) == "一段说")
        #expect(
            ChatSelectableText.follow(range, of: before, in: ChatSelectableText.all(in: layout(reply("第一条说明")))) == nil)
        // Not a guess between two places.
        let twice = ChatSelectableText.all(in: layout(reply("开头\n\n一段说\n\n一段说")))
        #expect(ChatSelectableText.follow(range, of: before, in: twice) == nil)
    }
}
