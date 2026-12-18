import Foundation
import Testing
import UIKit
@testable import Gooko

@Suite("Assistant mentions")
struct ChatMentionTests {
    private let targets =
        [MentionTarget(id: "main", name: "Gooko", conversationId: "main_u")] + [
            MentionTarget(
                id: "biscuit", name: "Biscuit", conversationId: "assistant_biscuit", avatar: .preset("starlight")),
            MentionTarget(
                id: "a2", name: "Starlight", conversationId: "assistant_a2",
                avatar: .art(AvatarArt(v: 1, bg: "#7A5CFF", shapes: []))),
            MentionTarget(id: "star", name: "Star", conversationId: "assistant_star"),
            MentionTarget(id: "cookie", name: "饼干", conversationId: "assistant_cookie"),
            MentionTarget(id: "reviewer", name: "Code Reviewer", conversationId: "assistant_reviewer"),
        ]

    private func found(_ text: String, streaming: Bool = false) -> [String] {
        MentionMatcher.find(text, targets: targets, streaming: streaming).map {
            "\((text as NSString).substring(with: $0.range))>\($0.target.conversationId)"
        }
    }

    private var style: ChatMarkdown.Style {
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        return ChatMarkdown.Style(
            textColor: palette.label, secondaryColor: palette.secondaryLabel, linkColor: palette.link, palette: palette,
            mentions: targets)
    }

    /// Conversation ids of the chips in the text blocks, in order.
    private func chips(_ markdown: String, streaming: Bool = false) -> [String] {
        var style = style
        style.streaming = streaming
        var out: [String] = []
        for block in ChatMarkdown.blocks(markdown, style: style) {
            guard case .text(let text) = block else { continue }
            text.enumerateAttribute(.gookoMention, in: NSRange(location: 0, length: text.length)) { value, range, _ in
                guard value != nil, let url = text.attribute(.link, at: range.location, effectiveRange: nil) as? URL
                else { return }
                out.append(ChatMention.conversationId(from: url) ?? "?")
            }
        }
        return out
    }

    @Test("The person's own assistant answers to the name it was given, with its own picture")
    @MainActor
    func ownAssistantName() {
        func home(_ title: String, avatar: AvatarSpec? = nil) -> ConversationInfo {
            var info = ConversationInfo(
                id: "main_u", kind: "main", title: title, cwd: "/tmp/a", project: nil, branch: nil,
                origin: "owner", setup: "ready", setupStage: nil, error: nil, running: false, createdAt: 100,
                extraDirs: [], workspaces: nil, model: nil, unread: false, unsentMessage: nil, updatedAt: 200,
                preview: nil, lastClientDeviceId: nil, pr: nil
            )
            info.avatar = avatar
            return info
        }
        let renamed = MentionTarget.targets([], home: home("小橘", avatar: .preset("starlight")))
        #expect(MentionMatcher.find("交给@小橘", targets: renamed).map(\.target.conversationId) == ["main_u"])
        // Only its name answers, as on the desktop: once renamed, "@Gooko" is nobody here.
        #expect(MentionMatcher.find("交给@Gooko 和 @main", targets: renamed).isEmpty)
        #expect(ChatMentionAvatar(renamed[0]).asset == "StarlightAvatar")
        // A drawn avatar is drawn into the chip's picture; a chosen picture shows Gooko's own until it has loaded.
        let drawn = MentionTarget.targets(
            [], home: home("小橘", avatar: .art(AvatarArt(v: 1, bg: "#7A5CFF", shapes: []))))
        #expect(drawn[0].picture != nil && ChatMentionAvatar(drawn[0]).asset == nil)
        let chosen = MentionTarget.targets(
            [], home: home("小橘", avatar: .image(fileId: String(repeating: "a", count: 64))))
        #expect(chosen[0].picture == nil && ChatMentionAvatar(chosen[0]).asset == "GookoAvatar")
        #expect(MentionTarget.targets([], home: home(" ")).first?.name == "Gooko")
        #expect(ChatMentionAvatar(MentionTarget.targets([], home: home("Gooko"))[0]).asset == "GookoAvatar")
    }

    @Test("A known name is a mention, Gooko included")
    func knownName() {
        #expect(found("我把这条交给 @Gooko") == ["@Gooko>main_u"])
        #expect(found("@Biscuit 在做周报，@Starlight 在看 PR。") == ["@Biscuit>assistant_biscuit", "@Starlight>assistant_a2"])
        #expect(found("交给@Gooko。") == ["@Gooko>main_u"])
        #expect(found("ask @Code Reviewer first") == ["@Code Reviewer>assistant_reviewer"])
    }

    @Test("An id is not a mention, and case does not matter")
    func idAndCase() {
        #expect(found("问问 @a2 和 @reviewer 和 @main").isEmpty)
        #expect(
            found("@gooko @BISCUIT @starLIGHT") == [
                "@gooko>main_u", "@BISCUIT>assistant_biscuit", "@starLIGHT>assistant_a2",
            ])
    }

    @Test("An unknown name stays text")
    func unknown() {
        #expect(found("@nobody 和 @main 和 @ 和 @@Gooko").isEmpty)
        #expect(MentionMatcher.find("@Gooko", targets: []).isEmpty)
    }

    @Test("Only the whole word")
    func wholeWord() {
        #expect(found("@Gookoo @Biscuits @Gooko_2 @gooko.com @gooko-2 me@gooko x/@gooko").isEmpty)
        #expect(
            found("@Gooko's turn. Then @Gooko. And @Gooko-") == ["@Gooko>main_u", "@Gooko>main_u", "@Gooko>main_u"])
        #expect(found("@Starlight @Star @Stars") == ["@Starlight>assistant_a2", "@Star>assistant_star"])
        #expect(found("让@饼干在做周报，@Gooko在等") == ["@饼干>assistant_cookie", "@Gooko>main_u"])
        #expect(found("😀@Gooko 😀") == ["@Gooko>main_u"])
    }

    @Test("The streaming tail waits for the name to end")
    func streamingTail() {
        #expect(found("交给 @Star", streaming: true).isEmpty)
        #expect(found("交给 @Star 了", streaming: true) == ["@Star>assistant_star"])
        #expect(MentionMatcher.holdStreamingTail("交给 @Star", targets: targets) == "交给 @\u{2060}Star")
        #expect(MentionMatcher.holdStreamingTail("交给 @Star。", targets: targets) == "交给 @Star。")
        #expect(chips("@Gooko 交给 @Star", streaming: true) == ["main_u"])
        #expect(chips("@Gooko 交给 @Star", streaming: false) == ["main_u", "assistant_star"])
        #expect(chips("@Gooko 交给 @Starlight 了", streaming: true) == ["main_u", "assistant_a2"])
    }

    @Test("Markdown: chips in text, never in code or links")
    func markdown() {
        let md = """
            交给 @gooko 和 **@Biscuit**，不是 `@Gooko`、[@Starlight](https://example.com/@gooko)、https://example.com/@Biscuit 或 @nobody。

            ```sh
            echo @Gooko
            ```

            | 谁 | 做什么 |
            |---|---|
            | @Star | 周报 |
            """
        #expect(chips(md) == ["main_u", "assistant_biscuit"])
        let blocks = ChatMarkdown.blocks(md, style: style)
        guard case .table(let rows) = blocks.last else {
            Issue.record("expected a table")
            return
        }
        #expect(rows[1][0].attribute(.gookoMention, at: 0, effectiveRange: nil) != nil)
    }

    @Test("A chip is the avatar and the display name, laid out inline and tappable")
    func chip() throws {
        guard case .text(let text) = ChatMarkdown.blocks("交给 @biscuit 了", style: style).first else {
            Issue.record("expected text")
            return
        }
        #expect(text.string == "交给 \u{FFFC}\u{2060}Biscuit 了")
        let avatar = try #require(text.attribute(.gookoMention, at: 3, effectiveRange: nil) as? ChatMentionAvatar)
        #expect(avatar.asset == "StarlightAvatar")
        #expect(ChatMentionAvatar(targets[3]).asset == nil)
        #expect(ChatMentionAvatar(targets[3]).monogram == "S")
        #expect(ChatMentionAvatar(targets[0]).asset == "GookoAvatar")

        let layout = ChatTextLayout(text, maxWidth: 300, palette: style.palette)
        let rect = try #require(layout.mentionAvatarRects.first)
        let link = try #require(layout.linkEntries.first)
        #expect(ChatMention.conversationId(from: link.url) == "assistant_biscuit")
        #expect(link.highlightRect.intersects(rect))
        // One line, as tall as the same text without a chip.
        let plain = ChatTextLayout(
            ChatMarkdown.plain(
                "交给 Biscuit 了",
                style: ChatMarkdown.Style(
                    textColor: style.textColor, secondaryColor: style.secondaryColor, linkColor: style.linkColor,
                    palette: style.palette)), maxWidth: 300)
        #expect(abs(layout.size.height - plain.size.height) <= 1)
        #expect(ChatMarkdown.openableURL(from: link.url) == nil)
    }

    @Test("A user message shows chips too, and its text copies as written")
    func userMessage() {
        let plain = ChatMarkdown.plain("@Gooko 看下 https://example.com/@biscuit", style: style)
        var ids: [String] = []
        plain.enumerateAttribute(.gookoMention, in: NSRange(location: 0, length: plain.length)) { value, range, _ in
            guard value != nil, let url = plain.attribute(.link, at: range.location, effectiveRange: nil) as? URL else {
                return
            }
            ids.append(ChatMention.conversationId(from: url) ?? "?")
        }
        #expect(ids == ["main_u"])
        let written = ChatMarkdown.plain(
            "`@Gooko` [@Biscuit](https://example.com) <@gooko>\n```\n@Biscuit\n```\n@biscuit", style: style)
        var chips = 0
        written.enumerateAttribute(.gookoMention, in: NSRange(location: 0, length: written.length)) { value, _, _ in
            if value != nil { chips += 1 }
        }
        #expect(chips == 1)
        #expect(ChatMarkdown.copyable("交给 @Gooko") == "交给 @Gooko")
    }
}
