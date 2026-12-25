import Foundation
import Testing
import UIKit
@testable import Gooko

@Suite("Chat text rendering")
struct ChatTextLayoutTests {
    private var style: ChatMarkdown.Style {
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        return ChatMarkdown.Style(
            textColor: palette.label, secondaryColor: palette.secondaryLabel, linkColor: palette.link, palette: palette)
    }

    private func text(_ block: ChatMarkdownBlock?) -> NSAttributedString? {
        if case .text(let s) = block { return s }
        return nil
    }

    @Test("Bold beside Chinese quote marks is bold, as on desktop; code keeps its asterisks")
    func cjkBold() {
        let md = "3. **《算法之美》**里的「调度」\n\n读**《算法之美》**和**「排队」**两章，`**《不动》**里`。"
        let blocks = ChatMarkdown.blocks(md, style: style)
        let all = blocks.compactMap(text)
        let joined = all.map(\.string).joined(separator: "\n")
        #expect(!joined.contains("\u{2006}"))
        #expect(joined.contains("《算法之美》里的「调度」"))
        #expect(joined.contains("读《算法之美》和「排队」两章"))
        #expect(joined.contains("**《不动》**里"))
        func isBold(_ word: String) -> Bool {
            for s in all {
                let range = (s.string as NSString).range(of: word)
                guard range.location != NSNotFound else { continue }
                return (s.attribute(.font, at: range.location, effectiveRange: nil) as? UIFont)?.fontDescriptor
                    .symbolicTraits.contains(.traitBold) == true
            }
            return false
        }
        #expect(isBold("算法之美"))
        #expect(isBold("排队"))
        #expect(!isBold("里的"))
        #expect(!isBold("两章"))
        // Already bold by the rules stays as written; a mark with no partner stays text.
        #expect(ChatMarkdown.cjkFriendlyEmphasis("a **b** c") == "a **b** c")
        #expect(text(ChatMarkdown.blocks("x ** 2 和**《y", style: style).first)?.string == "x ** 2 和**《y")
    }

    @Test("Italic and strikethrough beside Chinese marks, a single ~, and bare URLs read as on desktop")
    func cjkMarksTildesAndURLs() {
        func render(_ md: String) -> NSAttributedString {
            text(ChatMarkdown.blocks(md, style: style).first) ?? NSAttributedString()
        }
        func at(_ s: NSAttributedString, _ word: String, _ key: NSAttributedString.Key) -> Any? {
            let range = (s.string as NSString).range(of: word)
            return range.location == NSNotFound ? nil : s.attribute(key, at: range.location, effectiveRange: nil)
        }
        let italic = render("看*《斜体》*里")
        #expect(italic.string == "看《斜体》里")
        #expect((at(italic, "斜体", .font) as? UIFont)?.fontDescriptor.symbolicTraits.contains(.traitItalic) == true)
        let struck = render("把~~「旧方案」~~改成新的")
        #expect(struck.string == "把「旧方案」改成新的")
        #expect(at(struck, "旧方案", .gookoStrike) != nil)
        #expect(at(struck, "改成", .gookoStrike) == nil)
        // A single ~ is a range or a home path, never a strike; `~~` and a URL's own ~ are as written.
        let ranges = render("范围是 25~30，31~35，从 ~/Code 复制，见 https://a.com/~u 和 ~~删~~")
        #expect(ranges.string == "范围是 25~30，31~35，从 ~/Code 复制，见 https://a.com/~u 和 删")
        #expect(at(ranges, "30", .gookoStrike) == nil)
        #expect(at(ranges, "删", .gookoStrike) != nil)
        #expect((at(ranges, "https://a.com/~u", .link) as? URL)?.absoluteString == "https://a.com/~u")
        // A bold URL before Chinese punctuation: the link stops at the URL and the bold closes (vercel/streamdown#672).
        let boldURL = render("**https://example.com/**、后面")
        #expect(boldURL.string.hasSuffix("https://example.com/、后面"))
        #expect((at(boldURL, "https://example.com/", .link) as? URL)?.absoluteString == "https://example.com/")
        #expect(
            (at(boldURL, "https://example.com/", .font) as? UIFont)?.fontDescriptor.symbolicTraits.contains(.traitBold)
                == true)
        // A Chinese path stays in the link; Chinese punctuation ends it.
        let wiki = render("地址：https://zh.wikipedia.org/wiki/排队论 很全，看 https://a.com/x，然后")
        #expect((at(wiki, "排队论", .link) as? URL) != nil)
        #expect(at(wiki, "，然后", .link) == nil)
    }

    @Test("A link showing its URL breaks anywhere and fills the line, instead of leaving https:// alone on one")
    func longURLsFillTheLine() {
        let md = "中文全译（专栏）：https://column.example.com/p/1234567890123456789"
        guard let linked = text(ChatMarkdown.blocks(md, style: style).first) else {
            Issue.record("no text block")
            return
        }
        let unlinked = NSMutableAttributedString(attributedString: linked)
        unlinked.removeAttribute(.link, range: NSRange(location: 0, length: unlinked.length))
        let width: CGFloat = 300
        let layout = ChatTextLayout(linked, maxWidth: width)
        // As Core Text breaks a URL (only after `/`): three lines; filled, two.
        #expect(layout.size.height < ChatTextLayout(unlinked, maxWidth: width).size.height)
        #expect(layout.attributed.string.replacingOccurrences(of: "\u{200B}", with: "") == linked.string)
        let urlStart = (linked.string as NSString).range(of: "https://").location
        #expect(
            (layout.attributed.attribute(.link, at: urlStart + 2, effectiveRange: nil) as? URL)?.absoluteString
                == "https://column.example.com/p/1234567890123456789")
        // A link with its own words is left to break as words.
        let named = ChatTextLayout.breakableURLs(
            text(ChatMarkdown.blocks("[专栏文章](https://column.example.com/p/1)", style: style).first)!)
        #expect(!named.string.contains("\u{200B}"))
    }

    @Test("Splits Markdown into text, code, table, rule and image blocks in order")
    func blocks() {
        let md = """
            # Title

            Intro with `code` and **bold**.

            ```swift
            let x = 1
            ```

            | A | B |
            |---|---|
            | 1 | 2 |
            | 3 | 4 |

            ---

            ![house](/tmp/house.png)

            After.
            """
        let blocks = ChatMarkdown.blocks(md, style: style)
        let kinds = blocks.map { block -> String in
            switch block {
            case .text: "text"
            case .code(let lang, let code): "code:\(lang ?? "-"):\(code)"
            case .table(let rows): "table:\(rows.count)x\(rows.first?.count ?? 0)"
            case .rule: "rule"
            case .image(_, let source): "image:\(source)"
            case .imageStrip(let items): "strip:\(items.map(\.source).joined(separator: ","))"
            }
        }
        #expect(kinds == ["text", "code:swift:let x = 1", "table:3x2", "rule", "image:/tmp/house.png", "text"])
        if case .table(let rows) = blocks[2] {
            #expect(rows[0].map(\.string) == ["A", "B"])
            #expect(rows[2].map(\.string) == ["3", "4"])
        }
        let first = text(blocks.first)
        #expect(first?.string == "Title\nIntro with \u{202F}code\u{202F} and bold.")
    }

    @Test("Lists get one marker per item, nested items their own, ordered ones their number")
    func lists() {
        let md = """
            - one
            - two
              - inner
            1. first
            2. second
            """
        let s = text(ChatMarkdown.blocks(md, style: style).first)?.string ?? ""
        #expect(s.contains("•\tone"))
        #expect(s.contains("•\ttwo"))
        #expect(s.contains("◦\tinner"))
        #expect(s.contains("1.\tfirst"))
        #expect(s.contains("2.\tsecond"))
    }

    @Test("A numbered list that starts past 1 right under a line of text is still a list, with its own numbers")
    func numberedListAfterText() {
        let md = """
            **第二档：少走弯路**
            5. **补项目指令**，几行就够：
               - 推送前跑检查。
            6. **加几个快捷动作**：
            7. 清理
            """
        let s = text(ChatMarkdown.blocks(md, style: style).first)?.string ?? ""
        #expect(s.contains("第二档：少走弯路\n"))
        #expect(s.contains("5.\t补项目指令"))
        #expect(s.contains("◦\t推送前跑检查"))
        #expect(s.contains("6.\t加几个快捷动作"))
        #expect(s.contains("7.\t清理"))
        #expect(ChatMarkdown.separateNumberedLists("intro\n1. x") == "intro\n1. x")
        #expect(ChatMarkdown.separateNumberedLists("```\na\n2. b\n```") == "```\na\n2. b\n```")
    }

    @Test("A single newline ends the line, in a quote and a list item too; beside a <br> it adds no second break")
    func singleNewlines() {
        let string = { (md: String) in text(ChatMarkdown.blocks(md, style: style).first)?.string }
        #expect(string("> Two fields:\n> • level\n> • ratio") == "Two fields:\u{2028}• level\u{2028}• ratio")
        #expect(string("- one\n  more") == "•\tone\u{2028}more")
        #expect(string("a<br>\nb") == "a\u{2028}b")
    }

    @Test("<br>: dropped on its own line, a line break inline and in table cells, kept in code; copied as a newline")
    func breakTags() {
        let blocks = ChatMarkdown.blocks(
            "<br>\n\n午安。a<br>b\n\n| A | B |\n|---|---|\n| x<br/>y | `<br>` |\n\n```\n<br>\n```", style: style)
        let first = text(blocks.first)?.string ?? ""
        #expect(!first.contains("<br"))
        #expect(first == "午安。a\u{2028}b")
        if case .table(let rows) = blocks[1] {
            #expect(rows[1][0].string == "x\u{2028}y")
            #expect(rows[1][1].string.contains("<br>"))
        } else {
            Issue.record("expected a table")
        }
        if case .code(_, let code) = blocks[2] { #expect(code == "<br>") } else { Issue.record("expected code") }
        #expect(ChatMarkdown.copyable("<br>\n\n午安。a<br>b `<br>`") == "午安。a\nb `<br>`")
        #expect(ChatMarkdown.copyable("a\n<br>\nb ``x<br>y`` c<br>d") == "a\nb ``x<br>y`` c\nd")
    }

    @Test("An image inside prose becomes an image block between its text")
    func inlineImage() {
        let kinds = ChatMarkdown.blocks("看这张 ![shot](/tmp/s.png) 截图", style: style).map { block -> String in
            switch block {
            case .text(let s): "text:\(s.string.trimmingCharacters(in: .whitespaces))"
            case .image(_, let source): "image:\(source)"
            default: "other"
            }
        }
        #expect(kinds == ["text:看这张", "image:/tmp/s.png", "text:截图"])
    }

    @MainActor
    @Test("A text too large for one bitmap is split into strips that cover it, each drawing real pixels")
    func strips() throws {
        let long = ChatMarkdown.plain((1...400).map { "第 \($0) 行：一段很长的粘贴内容" }.joined(separator: "\n"), style: style)
        let layout = ChatTextLayout(long, maxWidth: 280, palette: style.palette)
        #expect(!ChatTextRenderer.fitsBitmap(layout, scale: 3))
        let strips = ChatStrip.strips(for: layout)
        #expect(strips.count > 1)
        #expect(ChatStrip.strips(for: layout).first === strips.first)
        for (a, b) in zip(strips, strips.dropFirst()) {
            #expect(a.rect.maxY == b.rect.minY)
        }
        #expect(strips.first!.rect.minY <= 0)
        #expect(strips.last!.rect.maxY >= layout.size.height)
        for strip in [strips[0], strips[strips.count / 2], strips[strips.count - 1]] {
            let image = try #require(ChatTextRenderer.shared.renderNow(strip, scale: 2))
            #expect(Self.hasInk(image))
        }
        let view = ChatTextView(frame: CGRect(origin: .zero, size: layout.size))
        view.setLayout(layout)
        #expect(view.isStriped)
    }

    /// Any pixel with alpha: the bitmap is not blank.
    static func hasInk(_ image: CGImage) -> Bool {
        guard let data = image.dataProvider?.data, let bytes = CFDataGetBytePtr(data) else { return false }
        let length = CFDataGetLength(data)
        var index = 3
        while index < length {
            if bytes[index] != 0 || bytes[index - 3] != 0 { return true }
            index += 4
        }
        return false
    }

    @Test("Narrow pills and tiny rects never reach CGPath with an impossible corner radius")
    func roundedRects() {
        #expect(ChatTextLayout.roundedPath(CGRect(x: 0, y: 0, width: 3, height: 20), radius: 5) != nil)
        #expect(ChatTextLayout.roundedPath(CGRect(x: 0, y: 0, width: 0.2, height: 20), radius: 5) == nil)
        // Inline code wrapping at a line end, drawn into a context: must not trap.
        let md = String(repeating: "很长的文字", count: 11) + " `abc`"
        if case .text(let attributed) = ChatMarkdown.blocks(md, style: style).first {
            for width in stride(from: 120, through: 300, by: 7) {
                let layout = ChatTextLayout(attributed, maxWidth: CGFloat(width), palette: style.palette)
                let ctx = CGContext(
                    data: nil, width: 400, height: 400, bitsPerComponent: 8, bytesPerRow: 0,
                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue)!
                layout.draw(in: ctx)
            }
        }
    }

    @Test("Core Text honors paragraph styles, keeps line limits, and finds pills and links")
    func coreText() throws {
        let blocks = ChatMarkdown.blocks(
            "See `pill` and [link](https://example.com).\n\nSecond paragraph.", style: style)
        let attributed = try #require(text(blocks.first))
        let layout = ChatTextLayout(attributed, maxWidth: 300, palette: style.palette)
        #expect(layout.size.height > 0)
        #expect(layout.hasLinks)

        // Paragraph spacing must change the height, or Core Text ignored NSParagraphStyle.
        let flat = NSMutableAttributedString(attributedString: attributed)
        flat.removeAttribute(.paragraphStyle, range: NSRange(location: 0, length: flat.length))
        #expect(ChatTextLayout(flat, maxWidth: 300).size.height < layout.size.height)

        let long = ChatMarkdown.plain(String(repeating: "很长的一行文字，", count: 80), style: style)
        let cut = ChatTextLayout(long, maxWidth: 280, maxLines: 10)
        let full = ChatTextLayout(long, maxWidth: 280)
        #expect(cut.isTruncated)
        #expect(cut.size.height < full.size.height)
        #expect(!full.isTruncated)
    }

    @Test("An inline code pill hugs its code: 4 pt each side, not a monospaced cell, after CJK punctuation too")
    func inlineCodePillPadding() throws {
        let mono = style.palette.typography.mono
        let width = { (s: NSAttributedString) in
            CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(s), nil, nil, nil))
        }
        let codeWidth = width(NSAttributedString(string: "whoami", attributes: [.font: mono]))
        for prefix in ["Run ", "比如、"] {
            let attributed = try #require(text(ChatMarkdown.blocks("\(prefix)`whoami` now.", style: style).first))
            let layout = ChatTextLayout(attributed, maxWidth: 300, palette: style.palette)
            let pill = try #require(layout.pillRects.first)
            #expect(abs(pill.width - (codeWidth + 8)) < 0.5, "\(prefix)")
            // The padding is room in the line, not drawn over the text beside it: the pill starts where that text ends.
            let before = width(attributed.attributedSubstring(from: NSRange(location: 0, length: prefix.utf16.count)))
            #expect(pill.minX >= before - 0.5, "\(prefix)")
            if prefix == "Run " { #expect(abs(pill.minX - before) < 0.5) }
        }
    }

    @Test("Table inline code pills do not overlap across wrapped lines and long paths skip pills")
    func tableInlineCodePills() throws {
        let md = """
            | 项目 | 状态 |
            |---|---|
            | worktree | `~/Code/gooko-worktrees/acme-storeapp/fix-1234-order-detail-load-more` |
            | 分支 | 从 `yarn install` 切出来，基于最新的 `de137f6683` 和 `main-branch` 提交 |
            """
        guard case .table(let rows) = ChatMarkdown.blocks(md, style: style).first else {
            Issue.record("expected table block")
            return
        }
        let longPathLayout = ChatTextLayout(rows[1][1], maxWidth: 220, palette: style.palette)
        #expect(longPathLayout.pillRects.isEmpty)

        let multiPillLayout = ChatTextLayout(rows[2][1], maxWidth: 160, palette: style.palette)
        // `main-branch` wraps at its hyphen (inline code may wrap, as on the web): two pills, padded only at their
        // closed ends, so neither reaches past the text column.
        #expect(multiPillLayout.pillRects.count == 4)
        #expect(multiPillLayout.pillRects.allSatisfy { $0.minX >= 0 && $0.maxX <= 160 })
        let byLine = multiPillLayout.pillRects.sorted { $0.minY < $1.minY }
        for (a, b) in zip(byLine, byLine.dropFirst()) where abs(a.minY - b.minY) > 1 {
            #expect(a.maxY < b.minY)
        }
    }

    @Test("Links open in prose, bare URLs and tables; gooko:// links open in QuickLook, raw local paths stay plain")
    func clickableLinksAndFiltering() throws {
        let fid = String(repeating: "a", count: 64)
        // 1. Openable URL filtering: web/mailto kept, local file:// and code filenames ignored; gooko:// routed separately.
        #expect(
            ChatMarkdown.openableURL(from: URL(string: "https://example.com/pr/42")!)?.absoluteString
                == "https://example.com/pr/42")
        #expect(ChatMarkdown.openableURL(from: URL(string: "file:///Users/test/app.swift")!) == nil)
        #expect(ChatMarkdown.openableURL(from: URL(string: "ChatView.swift")!) == nil)
        #expect(ChatMarkdown.openableURL(from: URL(string: "gooko://files/\(fid)")!) == nil)
        #expect(
            ChatMarkdown.gookoLinkURL(from: URL(string: "gooko://files/\(fid)")!)?.absoluteString
                == "gooko://files/\(fid)")
        #expect(ChatMarkdown.gookoLinkURL(from: URL(string: "gooko://fs?kind=file&path=%2Ftmp%2Fa.swift")!) != nil)
        #expect(ChatMarkdown.gookoLinkURL(from: URL(string: "gooko://pending?path=%2Ftmp%2Fa.png")!) == nil)
        #expect(ChatMarkdown.gookoLinkURL(from: URL(string: "gooko://evil/path")!) == nil)
        #expect(ChatMarkdown.hostFilePath(raw: "file:///tmp/%E4%BA%A4%E6%8E%A5.pdf") == "/tmp/交接.pdf")
        // The server reads a query `+` as a space: a path with `+` must arrive as written.
        let download = try #require(
            PinnedHTTPSClient.requestURL(
                base: URL(string: "https://mac:8443")!, path: "/v1/fs",
                query: [URLQueryItem(name: "kind", value: "file"), URLQueryItem(name: "path", value: "/x/C++ 交接.pdf")]))
        #expect(download.absoluteString.contains("C%2B%2B") && !download.absoluteString.contains("+"))

        // 2. Bare URL detection in prose (never swallows adjacent Chinese prose) and gooko:// links.
        let bareBlocks = ChatMarkdown.blocks(
            "详情见 https://example.com/docs/guide，以及 [本地文件](gooko://fs?kind=file&path=%2Ftmp%2Fa.swift)。",
            style: style)
        let bareAttr = try #require(text(bareBlocks.first))
        let bareLayout = ChatTextLayout(bareAttr, maxWidth: 280, palette: style.palette)
        #expect(
            Set(bareLayout.linkEntries.map(\.url.absoluteString))
                == ["https://example.com/docs/guide", "gooko://fs?kind=file&path=%2Ftmp%2Fa.swift"])
        let entry = try #require(bareLayout.linkEntries.first { $0.url.scheme == "https" })
        let hitCenter = CGPoint(x: entry.highlightRect.midX, y: entry.highlightRect.midY)
        #expect(bareLayout.link(at: hitCenter)?.absoluteString == "https://example.com/docs/guide")

        let plain = ChatMarkdown.plain("看下 https://example.com/test(1)。", style: style)
        let plainLayout = ChatTextLayout(plain, maxWidth: 280, palette: style.palette)
        #expect(plainLayout.linkEntries.first?.url.absoluteString == "https://example.com/test(1)")

        // 3. Links inside Markdown tables hit-test cleanly in table coordinates.
        let md = """
            | 项 | 链接 |
            |---|---|
            | PR | [查看 #12](https://example.com/pr/12) |
            """
        let row = ChatRow(
            id: "t1",
            kind: .assistant(
                segments: [.text(id: "s1", markdown: md)], toolImages: [], stop: nil,
                files: [:], streaming: false), gapAbove: 0)
        let rowLayout = ChatRowLayoutEngine.layout(
            row, context: ChatLayoutContext(width: 360, palette: style.palette, expanded: []))
        let tableNode: ChatTableNode? = rowLayout.nodes.compactMap { if case .table(_, let t) = $0 { t } else { nil } }
            .first
        let table = try #require(tableNode)
        let cell = table.cells[1][1]
        let cellLink = try #require(cell.linkEntries.first)
        let ptInTable = CGPoint(
            x: table.columnWidths[0] + ChatTableNode.cellPadding.width + cellLink.highlightRect.midX,
            y: table.rowHeights[0] + ChatTableNode.cellPadding.height + cellLink.highlightRect.midY
        )
        #expect(table.linkHit(at: ptInTable)?.url.absoluteString == "https://example.com/pr/12")
    }

    @MainActor
    @Test("Tiny labels already rendering on the background queue still receive their bitmap when attached to a view")
    func tinyLabelInFlightRenderDoesNotDropBitmap() async throws {
        let dark = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .dark))
        let attributed = NSAttributedString(
            string: "已思考 · 2 个工具",
            attributes: [.font: ChatMetrics.footnoteMedium, .ctForegroundColor: dark.secondaryLabel]
        )
        let layout = ChatTextLayout(singleLine: attributed, maxWidth: 200)
        // Queue a background prefetch first so `renderNow` sees it as `inFlight` and returns nil.
        ChatTextRenderer.shared.render(layout, scale: 3)
        let view = ChatTextView(frame: CGRect(origin: .zero, size: layout.size))
        view.setLayout(layout)

        for _ in 0..<40 where view.layer.sublayers?.first?.contents == nil {
            try? await Task.sleep(for: .milliseconds(15))
        }
        #expect(view.layer.sublayers?.first?.contents != nil, "in-flight tiny label must not stay permanently blank")
    }

    @Test("Link brand icons match platforms and document URLs and every SVG path renders real pixels")
    func linkBrandIconsMatchAndDraw() throws {
        #expect(
            ChatLinkIcon.match(url: URL(string: "https://github.com/org/repo/blob/main/src/index.ts#L10")!) == .github)
        #expect(ChatLinkIcon.match(url: URL(string: "https://gitlab.com/team/app/-/merge_requests/1")!) == .gitlab)
        #expect(ChatLinkIcon.match(url: URL(string: "https://acme.atlassian.net/browse/ENG-101")!) == .jira)
        #expect(
            ChatLinkIcon.match(url: URL(string: "https://acme.atlassian.net/wiki/spaces/ENG/pages/42")!) == .confluence)
        #expect(ChatLinkIcon.match(url: URL(string: "https://confluence.example.com/display/DOC/Spec")!) == .confluence)
        #expect(ChatLinkIcon.match(url: URL(string: "https://linear.app/team/issue/ENG-42")!) == .linear)
        #expect(ChatLinkIcon.match(url: URL(string: "https://www.figma.com/design/abc/UI")!) == .figma)
        #expect(ChatLinkIcon.match(url: URL(string: "https://www.notion.so/Page-123")!) == .notion)
        #expect(
            ChatLinkIcon.match(url: URL(string: "https://docs.google.com/spreadsheets/d/123/edit")!) == .spreadsheet)
        #expect(ChatLinkIcon.match(url: URL(string: "https://docs.google.com/document/d/123/edit")!) == .document)
        #expect(ChatLinkIcon.match(url: URL(string: "https://team.feishu.cn/sheets/shtcn123")!) == .spreadsheet)
        #expect(ChatLinkIcon.match(url: URL(string: "https://dashboard.stripe.com/payments/pi_123")!) == .stripe)
        #expect(ChatLinkIcon.match(url: URL(string: "https://supabase.com/dashboard/project/abc")!) == .supabase)
        #expect(ChatLinkIcon.match(url: URL(string: "https://my-app.vercel.app/")!) == .vercel)
        #expect(
            ChatLinkIcon.match(url: URL(string: "https://cdn.example.com/files/report.xlsx?sig=1")!) == .spreadsheet)
        #expect(ChatLinkIcon.match(url: URL(string: "https://cdn.example.com/dl?filename=spec.pdf")!) == .pdf)
        #expect(ChatLinkIcon.match(url: URL(string: "https://example.com/plain-page")!) == nil)

        for icon in ChatLinkIcon.allCases {
            let bounds = icon.cgPath.boundingBoxOfPath
            #expect(
                !bounds.isEmpty && bounds.width > 1 && bounds.height > 1, "icon \(icon.rawValue) path must be non-empty"
            )
            #expect(
                bounds.minX >= -1 && bounds.minY >= -1 && bounds.maxX <= 25 && bounds.maxY <= 25,
                "icon \(icon.rawValue) path out of 24x24 viewBox")
            let ctx = try #require(
                CGContext(
                    data: nil, width: 48, height: 48, bitsPerComponent: 8, bytesPerRow: 0,
                    space: CGColorSpace(name: CGColorSpace.sRGB)!,
                    bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
                ))
            icon.draw(in: ctx, rect: CGRect(x: 4, y: 4, width: 40, height: 40), color: style.palette.link)
            let img = try #require(ctx.makeImage())
            #expect(Self.hasInk(img), "icon \(icon.rawValue) must draw visible pixels")
        }
    }

    @MainActor
    @Test(
        "Core Text attaches one inline icon per styled link, hits on the icon rect, and strips replacement chars from accessibility"
    )
    func linkIconsInCoreTextLayout() throws {
        let md =
            "下载 [Excel 样表](https://cdn.example.com/sample.xlsx)，查看 [**现有**详情抽屉](https://github.com/org/repo/blob/main/a.tsx) 和 https://acme.atlassian.net/browse/ENG-7。"
        let attributed = try #require(text(ChatMarkdown.blocks(md, style: style).first))
        let layout = ChatTextLayout(attributed, maxWidth: 320, palette: style.palette)
        #expect(layout.linkIconRects.count == 3)

        // Tapping directly on the first icon (spreadsheet) must hit its URL.
        let firstIcon = try #require(layout.linkIconRects.first)
        #expect(
            layout.link(at: CGPoint(x: firstIcon.midX, y: firstIcon.midY))?.absoluteString
                == "https://cdn.example.com/sample.xlsx")

        let image = try #require(ChatTextRenderer.shared.renderNow(layout, scale: 2))
        #expect(Self.hasInk(image))

        let view = ChatTextView(frame: CGRect(origin: .zero, size: layout.size))
        view.setLayout(layout)
        let label = try #require(view.accessibilityLabel)
        #expect(!label.contains("\u{FFFC}"))
        #expect(!label.contains("\u{2060}"))
        #expect(label.contains("Excel 样表"))
        #expect(label.contains("现有详情抽屉"))
    }

    @Test("A mark stands off the text it follows, but not a space, an opening bracket or a full-width comma")
    func gapBeforeLinkIcon() throws {
        func gap(_ before: String) throws -> CGFloat {
            let blocks = ChatMarkdown.blocks("\(before)[报告](https://example.com/a.pdf)", style: style)
            let attributed = try #require(text(blocks.first))
            let mark = (attributed.string as NSString).range(of: "\u{FFFC}").location
            return attributed.attribute(.kern, at: mark - 1, effectiveRange: nil) as? CGFloat ?? 0
        }
        #expect(try gap("今年的") > 0)
        #expect(try gap("see ") == 0)
        #expect(try gap("看（") == 0)
        #expect(try gap("还有，") == 0)
    }

    @Test("ChatMarkdown gooko:// links and prose images vs table images work cleanly while raw paths stay plain")
    func hostLinksAndProseVsTableImagesBaseline() {
        let fid = String(repeating: "c", count: 64)
        let md = """
            [cas](gooko://files/\(fid)#L10) [live](gooko://fs?kind=file&path=%2Fabs%2Fa.pdf) [dir](gooko://fs?kind=dir&path=%2Fabs%2Fdir) [rel](pkg/a.ts) [bad](gooko://unknown/x)

            Inline ![pic](gooko://files/\(fid)) here.

            | Col |
            | --- |
            | ![cell](gooko://files/\(fid)) |
            """
        let blocks = ChatMarkdown.blocks(md, style: style)
        guard case .text(let first) = blocks.first else {
            Issue.record("Expected leading text block")
            return
        }
        var gookoLinks: [String] = []
        first.enumerateAttribute(.link, in: NSRange(location: 0, length: first.length)) { value, _, _ in
            if let url = value as? URL {
                gookoLinks.append(url.absoluteString)
            }
        }
        #expect(
            gookoLinks == [
                "gooko://files/\(fid)#L10",
                "gooko://fs?kind=file&path=%2Fabs%2Fa.pdf",
                "gooko://fs?kind=dir&path=%2Fabs%2Fdir",
            ])
        // Each has the mark of its file; a folder has none, nor has a file this message does not know.
        let report = FileObject(id: fid, name: "q4.xlsx", mediaType: "application/octet-stream", size: 9)
        let marks = gookoLinks.map { ChatLinkIcon.forHostLink(URL(string: $0)!, files: [fid: report]) }
        #expect(marks == [.spreadsheet, .pdf, nil])
        #expect(ChatLinkIcon.forHostLink(URL(string: gookoLinks[0])!, files: [:]) == nil)
        // Inline prose image is extracted into a standalone `.image` block; table cell image becomes an `.imageStrip` below the table.
        let imageSources = blocks.compactMap { block -> String? in
            if case .image(_, let source) = block { return source }
            return nil
        }
        #expect(imageSources == ["gooko://files/\(fid)"])
        let stripSources = blocks.flatMap { block -> [String] in
            if case .imageStrip(let items) = block { return items.map(\.source) }
            return []
        }
        #expect(stripSources == ["gooko://files/\(fid)"])

        // Formatted alt text inside a table cell produces a single deduplicated table image entry.
        let formattedTableMd = """
            | Col |
            | --- |
            | ![**bold** cap](gooko://files/\(fid)) |
            """
        let formattedBlocks = ChatMarkdown.blocks(formattedTableMd, style: style)
        let formattedStrip = formattedBlocks.flatMap { block -> [(alt: String, source: String)] in
            if case .imageStrip(let items) = block { return items }
            return []
        }
        #expect(formattedStrip.count == 1)
        #expect(formattedStrip.first?.source == "gooko://files/\(fid)")
    }
}
