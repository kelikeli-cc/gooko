import Foundation
import Testing
import UIKit

@testable import Gooko

/// The shared cases in test/fixtures/markdown-streaming-tail.json (the desktop side: test/markdown-streaming-tail.test.ts).
struct ChatStreamingTailTests {
    private struct Case: Decodable {
        let input: String
        let ios: String
        let source: String
    }

    private static func cases() throws -> [Case] {
        struct File: Decodable { let cases: [Case] }
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/markdown-streaming-tail.json")
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: file)).cases
    }

    @Test("Each unfinished end shows the way it is heading")
    func sharedCases() throws {
        let cases = try Self.cases()
        #expect(cases.count >= 50)
        for item in cases {
            #expect(ChatStreamingTail.repair(item.input) == item.ios, "\(item.input.debugDescription) (\(item.source))")
        }
    }

    @Test("A finished document passes through unchanged")
    func finishedDocuments() {
        for text in [
            "Hello **bold** and `code`.", "- one\n- two\n", "```swift\nlet x = 1\n```\n", "| a |\n| --- |\n| 1 |\n",
            "see [docs](https://example.com)", "",
        ] {
            #expect(ChatStreamingTail.repair(text) == text, "\(text.debugDescription)")
        }
    }

    private var style: ChatMarkdown.Style {
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        var style = ChatMarkdown.Style(
            textColor: palette.label, secondaryColor: palette.secondaryLabel, linkColor: palette.link, palette: palette)
        style.streaming = true
        return style
    }

    @Test("While streaming, half-typed Markdown never shows its markers")
    func streamingBlocksHideMarkers() throws {
        let blocks = ChatMarkdown.blocks("Hello **bold", style: style)
        guard case .text(let text) = try #require(blocks.first) else { return #expect(Bool(false), "a text block") }
        #expect(text.string == "Hello bold")
        let bold = text.attribute(.font, at: (text.string as NSString).range(of: "bold").location, effectiveRange: nil)
        #expect((bold as? UIFont)?.fontDescriptor.symbolicTraits.contains(.traitBold) == true)

        let table = ChatMarkdown.blocks("| a | b |\n", style: style)
        #expect(table.contains { if case .table = $0 { true } else { false } })
    }

    @Test("A stored message is parsed as written")
    func storedMessageUnchanged() throws {
        var stored = style
        stored.streaming = false
        guard case .text(let text) = try #require(ChatMarkdown.blocks("Hello **", style: stored).first) else {
            return #expect(Bool(false), "a text block")
        }
        #expect(text.string == "Hello **")
    }
}
