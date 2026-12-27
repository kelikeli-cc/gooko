import CoreText
import UIKit

/// Chosen messages laid out as one image, always in light and at the standard text size, whatever the phone is set to.
/// Nothing in it scrolls or folds: long messages stand whole, code wraps, and a table is made to fit.
struct ChatShareLayout: @unchecked Sendable {
    static let width: CGFloat = 390
    static let scale: CGFloat = 3
    /// The pixels a picture is asked for at: the width of a reply at `scale`.
    static let imagePixels: CGFloat = 1200

    let size: CGSize
    let nodes: [ChatNode]
    let palette: ChatPalette
    let logo: CGRect
    let qr: CGRect
    /// Empty: a dashed box at `qr`.
    let link: String

    /// The pictures it shows, each once.
    var images: [ChatImageNode] {
        var seen = Set<String>()
        return nodes.compactMap { node in
            guard case .image(_, let image) = node, seen.insert(image.source.cacheKey).inserted else { return nil }
            return image
        }
    }

    static func traits() -> UITraitCollection {
        UITraitCollection {
            $0.userInterfaceStyle = .light
            $0.preferredContentSizeCategory = .large
            $0.displayScale = scale
        }
    }

    /// - Parameter sizes: of the pictures loaded so far, in pixels, by `cacheKey`.
    static func make(
        _ messages: [ChatShareContent], tone: ChatBubbleTone, sizes: [String: CGSize] = [:],
        link: String = ChatShareFooter.link
    ) -> ChatShareLayout {
        var builder = Builder(palette: .resolve(traits(), bubbleTone: tone), sizes: sizes)
        for (index, message) in messages.enumerated() {
            switch message {
            case .question(let text, let files, let answers, let quote):
                if index > 0 {
                    if case .question = messages[index - 1] { builder.y += 10 } else { builder.y += 24 }
                }
                builder.question(text: text, files: files, answers: answers, quote: quote)
            case .answer(let markdown, let files, let answers):
                if index > 0 { builder.y += 14 }
                builder.answer(markdown, files: files, answers: answers)
            }
        }
        return builder.finished(link: link)
    }
}

extension ChatShareLayout {
    fileprivate struct Builder {
        let palette: ChatPalette
        let sizes: [String: CGSize]
        var nodes: [ChatNode] = []
        var y: CGFloat = 28

        private let left: CGFloat = 16
        private let right = ChatShareLayout.width - 16
        private static let cardPadding: CGFloat = 16
        private static let gridGap: CGFloat = 8

        init(palette: ChatPalette, sizes: [String: CGSize]) {
            self.palette = palette
            self.sizes = sizes
        }

        private var typography: ChatTypography { palette.typography }

        private func label(_ text: String, _ font: UIFont, _ color: CGColor, width: CGFloat) -> ChatTextLayout {
            ChatTextLayout(ChatMarkdown.label(text, font: font, color: color), maxWidth: width)
        }

        private mutating func text(_ layout: ChatTextLayout, x: CGFloat, y: CGFloat) {
            nodes.append(.text(CGRect(origin: CGPoint(x: x, y: y), size: layout.size), layout))
        }

        // MARK: Question

        mutating func question(text: String, files: [FileObject], answers: [AnsweredItem], quote: String?) {
            let maxWidth = right - left - ChatMetrics.userLeadingInset
            let top = y
            func gap() -> CGFloat { y > top ? 6 : 0 }
            if let quote {
                let font = typography.footnote
                let layout = ChatTextLayout(
                    singleLine: ChatMarkdown.label(quote, font: font, color: palette.secondaryLabel), maxWidth: maxWidth
                )
                self.text(layout, x: right - layout.size.width, y: y)
                y += layout.size.height
            }
            let pictures = files.filter { $0.isRenderableInlineImage || $0.isVideo }.map { file in
                ChatImageNode(
                    source: .file(file), alt: file.name, maxPixelSize: ChatShareLayout.imagePixels, fill: false,
                    video: file.isVideo ? ChatVideoInfo(file) : nil)
            }
            if !pictures.isEmpty {
                y += gap()
                let width = pictures.count == 1 ? min(240, maxWidth) : maxWidth
                images(pictures, x: right - width, width: width, trailing: true)
            }
            for file in files where !file.isRenderableInlineImage && !file.isVideo {
                y += gap()
                chip(file.name, mark: .forFile(file.name), x: nil, maxWidth: maxWidth, fill: .assistantFill)
            }
            if !answers.isEmpty {
                y += gap()
                receipt(answers, x: left, width: right - left, trailing: true, fill: .assistantFill)
            } else if !text.isEmpty {
                y += gap()
                let padding = ChatMetrics.userBubblePadding
                let style = ChatMarkdown.Style(
                    textColor: palette.userBubbleText, secondaryColor: palette.userBubbleText,
                    linkColor: palette.userBubbleText, palette: palette, baseFont: typography.body)
                let layout = ChatTextLayout(
                    ChatMarkdown.plain(text, style: style), maxWidth: maxWidth - padding.left - padding.right,
                    palette: palette, role: .asWritten)
                let width = layout.size.width + padding.left + padding.right
                let bubble = CGRect(
                    x: right - width, y: y, width: width, height: layout.size.height + padding.top + padding.bottom)
                nodes.append(.fill(bubble, color: palette.userBubbleFillColor, radius: ChatMetrics.bubbleRadius))
                self.text(layout, x: bubble.minX + padding.left, y: bubble.minY + padding.top)
                y = bubble.maxY
            }
        }

        // MARK: Answer

        mutating func answer(_ markdown: String, files: [String: FileObject], answers: [AnsweredItem]) {
            let top = y
            // Its height is known once what is on it is laid out.
            let card = nodes.count
            nodes.append(.fill(.zero, color: ChatPalette.assistantBubbleFill, radius: ChatMetrics.bubbleRadius))
            y += Self.cardPadding
            let x = left + Self.cardPadding
            let width = right - left - Self.cardPadding * 2
            var style = ChatMarkdown.Style(
                textColor: palette.label, secondaryColor: palette.secondaryLabel, linkColor: palette.link,
                palette: palette, baseFont: typography.body)
            style.files = files
            let start = y
            for block in ChatMarkdown.blocks(markdown, style: style) {
                if y > start { y += gapAbove(block) }
                self.block(block, files: files, x: x, width: width)
            }
            if !answers.isEmpty {
                if y > start { y += 12 }
                receipt(answers, x: x, width: width, trailing: false, fill: .canvas)
            }
            y += Self.cardPadding
            nodes[card] = .fill(
                CGRect(x: left, y: top, width: right - left, height: y - top), color: ChatPalette.assistantBubbleFill,
                radius: ChatMetrics.bubbleRadius)
        }

        private func gapAbove(_ block: ChatMarkdownBlock) -> CGFloat {
            if case .text(let text) = block, text.length > 0,
                let paragraph = text.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle,
                paragraph.lineSpacing == ChatMetrics.headingLineSpacing
            {
                return ChatMetrics.headingGap(for: typography.body)
            }
            return ChatMetrics.blockGap(for: typography.body)
        }

        private mutating func block(
            _ block: ChatMarkdownBlock, files: [String: FileObject], x: CGFloat, width: CGFloat
        ) {
            switch block {
            case .text(let attributed):
                let layout = ChatTextLayout(attributed, maxWidth: width, palette: palette, role: .prose)
                text(layout, x: x, y: y)
                y += layout.size.height
            case .code(let language, let code):
                self.code(code, language: language, x: x, width: width)
            case .table(let rows):
                for (index, table) in tables(rows, width: width).enumerated() {
                    if index > 0 { y += Self.gridGap }
                    let height = table.size.height * min(1, width / table.size.width)
                    nodes.append(.table(CGRect(x: x, y: y, width: width, height: height), table))
                    y += height
                }
            case .rule:
                nodes.append(
                    .fill(CGRect(x: x, y: y + 6, width: width, height: 1), color: .separator, radius: 0))
                y += 13
            case .image(let alt, let source):
                picture(alt: alt, source: source, files: files, x: x, width: width)
            case .imageStrip(let items):
                let pictures = items.compactMap { image(alt: $0.alt, source: $0.source, files: files) }
                images(pictures, x: x, width: width, trailing: false)
            }
        }

        private mutating func code(_ code: String, language: String?, x: CGFloat, width: CGFloat) {
            let padding = ChatCodeNode.padding
            let layout = ChatTextLayout(
                wrapped(code.isEmpty ? " " : code, width: width - padding * 2), maxWidth: width - padding * 2,
                role: .asWritten)
            let name = language.flatMap { $0.isEmpty ? nil : $0 }
            let header = name == nil ? 0 : ChatCodeNode.headerHeight(for: palette)
            let card = CGRect(x: x, y: y, width: width, height: header + layout.size.height + padding * 2)
            nodes.append(
                .fill(
                    card, color: ChatPalette.canvasBackground, radius: 12, stroke: UIColor.separator.fading(0.6)))
            if let name {
                let title = label(name, typography.captionMono, palette.secondaryLabel, width: width - padding * 2)
                text(title, x: x + padding, y: y + (header - title.size.height) / 2)
                nodes.append(
                    .fill(
                        CGRect(x: x, y: y + header, width: width, height: 0.5), color: UIColor.separator.fading(0.5),
                        radius: 0))
            }
            text(layout, x: x + padding, y: y + header + padding)
            y = card.maxY
        }

        /// Whole lines of code: what goes on in the next one stands four characters further in than its own line does,
        /// so the code's levels can still be told.
        private func wrapped(_ code: String, width: CGFloat) -> NSAttributedString {
            let font = typography.captionMono
            let character = ("0" as NSString).size(withAttributes: [.font: font]).width
            let text = NSMutableAttributedString()
            for line in code.split(separator: "\n", omittingEmptySubsequences: false) {
                let columns = line.prefix { $0 == " " || $0 == "\t" }.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
                let paragraph = NSMutableParagraphStyle()
                paragraph.lineSpacing = 4
                paragraph.lineBreakMode = .byWordWrapping
                paragraph.defaultTabInterval = character * 4
                paragraph.tabStops = []
                paragraph.headIndent = min(width / 2, character * CGFloat(columns + 4))
                if text.length > 0 { text.append(NSAttributedString(string: "\n", attributes: [.font: font])) }
                text.append(
                    NSAttributedString(
                        string: String(line),
                        attributes: [.font: font, .ctForegroundColor: palette.label, .paragraphStyle: paragraph]))
            }
            return text
        }

        // MARK: Pictures and files

        private mutating func picture(
            alt: String, source: String, files: [String: FileObject], x: CGFloat, width: CGFloat
        ) {
            if let node = image(alt: alt, source: source, files: files) {
                return images([node], x: x, width: width, trailing: false)
            }
            switch GookoURI.parse(source) {
            case .file(let id, _, _):
                let name = alt.isEmpty ? files[id]?.name ?? L10n.t("common.file") : alt
                chip(name, mark: .forFile(files[id]?.name ?? name), x: x, maxWidth: width, fill: .canvas)
            case .fs(let path, let kind, _, _):
                let name = alt.isEmpty ? (path as NSString).lastPathComponent : alt
                chip(name, mark: kind == "dir" ? nil : .forFile(path), x: x, maxWidth: width, fill: .canvas)
            case .pending, .unknown, nil:
                // One on another server is never fetched (`ChatRowLayout+Media`): its words stand for it, as in the chat.
                let words =
                    ChatMarkdown.remoteImageLink(
                        alt: alt, source: source, font: typography.footnote, linkColor: palette.link)
                    ?? ChatMarkdown.label(
                        alt.isEmpty ? L10n.t("common.image") : alt, font: typography.footnote,
                        color: palette.secondaryLabel)
                let layout = ChatTextLayout(words, maxWidth: width)
                text(layout, x: x, y: y)
                y += layout.size.height
            }
        }

        private func image(alt: String, source: String, files: [String: FileObject]) -> ChatImageNode? {
            ChatRowLayoutEngine.Builder(
                context: ChatLayoutContext(width: ChatShareLayout.width, palette: palette, expanded: [])
            ).makeMarkdownImageNode(
                alt: alt, source: source, files: files, streaming: false,
                imageMaxPixelSize: ChatShareLayout.imagePixels,
                fill: false)
        }

        /// One by itself, several two by two. None is cut: a long screenshot, cut to its top in the chat, stands whole.
        private mutating func images(_ pictures: [ChatImageNode], x: CGFloat, width: CGFloat, trailing: Bool) {
            guard !pictures.isEmpty else { return }
            let columns = pictures.count == 1 ? 1 : 2
            let cell = (width - Self.gridGap * CGFloat(columns - 1)) / CGFloat(columns)
            for start in stride(from: 0, to: pictures.count, by: columns) {
                if start > 0 { y += Self.gridGap }
                let row = pictures[start..<min(start + columns, pictures.count)]
                let boxes = row.map { box(of: $0.source, width: cell) }
                let taken = boxes.reduce(0) { $0 + $1.width } + Self.gridGap * CGFloat(boxes.count - 1)
                var at = trailing ? x + width - taken : x
                for (picture, box) in zip(row, boxes) {
                    nodes.append(.image(CGRect(origin: CGPoint(x: at, y: y), size: box), picture))
                    at += box.width + Self.gridGap
                }
                y += boxes.map(\.height).max() ?? 0
            }
        }

        /// A small picture is not blown up past twice its pixels.
        private func box(of source: ChatImageSource, width: CGFloat) -> CGSize {
            var pixels = sizes[source.cacheKey] ?? ChatImageSizes.shared.size(for: source.cacheKey)
            if pixels == nil, case .file(let file) = source, let width = file.width, let height = file.height {
                pixels = CGSize(width: width, height: height)
            }
            guard let pixels, pixels.width > 0, pixels.height > 0 else {
                return CGSize(width: width, height: (width * 0.6).rounded())
            }
            let aspect = pixels.width / pixels.height
            var box = CGSize(width: min(width, max(80, pixels.width / 1.5)), height: 0)
            box.height = box.width / aspect
            if !FilePreviewRules.isTall(aspect: aspect), box.height > 400 {
                box = CGSize(width: 400 * aspect, height: 400)
            }
            return CGSize(width: floor(box.width), height: max(1, floor(box.height)))
        }

        private enum Ground {
            case canvas, assistantFill
            var color: UIColor { self == .canvas ? ChatPalette.canvasBackground : ChatPalette.assistantBubbleFill }
        }

        /// A file by its name. `x` nil: at the trailing edge.
        private mutating func chip(
            _ name: String, mark: ChatLinkIcon?, x: CGFloat?, maxWidth: CGFloat, fill: Ground
        ) {
            let name = label(name, typography.caption, palette.secondaryLabel, width: maxWidth - 40)
            let size = CGSize(width: name.size.width + 40, height: max(28, name.size.height + 12))
            let chip = CGRect(origin: CGPoint(x: x ?? right - size.width, y: y), size: size)
            nodes.append(.fill(chip, color: fill.color, radius: 14))
            let icon = CGRect(x: chip.minX + 10, y: chip.midY - 8, width: 16, height: 16)
            if let mark {
                nodes.append(.fileMark(icon, mark))
            } else {
                nodes.append(.symbol(icon, name: "folder", size: 12, weight: .regular, color: .label))
            }
            text(name, x: chip.minX + 30, y: chip.midY - name.size.height / 2)
            y = chip.maxY
        }

        /// What the person chose on a card, as the chat shows it.
        private mutating func receipt(
            _ answers: [AnsweredItem], x: CGFloat, width: CGFloat, trailing: Bool, fill: Ground
        ) {
            let inset = ChatMetrics.sideInset
            var row = ChatRowLayoutEngine.Builder(
                context: ChatLayoutContext(width: width + inset * 2, palette: palette, expanded: []))
            row.decisionReceipt(answers, hasContentAbove: false, alignTrailing: trailing)
            for node in row.nodes {
                let placed = node.offsetBy(dx: x - inset, dy: y)
                if case .fill(let frame, _, let radius, _) = placed {
                    nodes.append(.fill(frame, color: fill.color, radius: radius))
                } else {
                    nodes.append(placed)
                }
            }
            y += row.y
        }

        // MARK: Tables

        /// Below this a table made smaller is hard to read: each of its rows gets a table of its own instead.
        private static let smallestTable: CGFloat = 0.6

        /// The whole table within `width`. Columns get narrower and their words wrap; one that is still too wide comes
        /// back wider than `width`, to be drawn smaller; one with too many columns for that comes back as one table a
        /// row, with the headings down the side.
        private func tables(_ rows: [[NSAttributedString]], width: CGFloat) -> [ChatTableNode] {
            let columns = rows.map(\.count).max() ?? 0
            guard columns > 0 else { return [] }
            let rows = rows.map { $0 + Array(repeating: NSAttributedString(), count: columns - $0.count) }
            let padding = ChatTableNode.cellPadding.width * 2
            var natural = [CGFloat](repeating: 44, count: columns)
            var least = [CGFloat](repeating: 44, count: columns)
            for row in rows {
                for (column, cell) in row.enumerated() {
                    let wide = ChatTextLayout(cell, maxWidth: 220, palette: palette).size.width + padding
                    natural[column] = max(natural[column], wide)
                    // Three Chinese characters, or the longest word up to a point.
                    let word = min(140, max(48, Self.longestWord(in: cell)))
                    least[column] = max(least[column], min(wide, word + padding))
                }
            }
            let wanted = natural.reduce(0, +)
            let needed = least.reduce(0, +)
            if wanted <= width {
                natural[columns - 1] += width - wanted
                return [node(rows, widths: natural)]
            }
            if needed <= width {
                return [node(rows, widths: Self.shared(width, natural: natural, least: least))]
            }
            if columns > 2, rows.count > 1, width / needed < Self.smallestTable {
                return rows.dropFirst().flatMap { row in
                    tables(zip(rows[0], row).map { [$0, $1] }, width: width)
                }
            }
            return [node(rows, widths: least)]
        }

        /// Short columns stay on one line where the others can spare the room; those share what is left.
        private static func shared(_ width: CGFloat, natural: [CGFloat], least: [CGFloat]) -> [CGFloat] {
            var widths = least
            var spare = width - least.reduce(0, +)
            var wanting = natural.indices.sorted { natural[$0] - least[$0] < natural[$1] - least[$1] }
            while let column = wanting.first, natural[column] - least[column] <= spare / CGFloat(wanting.count) {
                widths[column] = natural[column]
                spare -= natural[column] - least[column]
                wanting.removeFirst()
            }
            for column in wanting { widths[column] += spare / CGFloat(wanting.count) }
            return widths
        }

        private func node(_ rows: [[NSAttributedString]], widths: [CGFloat]) -> ChatTableNode {
            let padding = ChatTableNode.cellPadding
            let cells = rows.map { row in
                zip(row, widths).map { cell, width in
                    ChatTextLayout(cell, maxWidth: width - padding.width * 2, palette: palette, role: .prose)
                }
            }
            let heights = cells.map { ($0.map(\.size.height).max() ?? 0) + padding.height * 2 }
            return ChatTableNode(cells: cells, columnWidths: widths, rowHeights: heights, palette: palette)
        }

        private static let word = try! NSRegularExpression(pattern: "[!-~]+")

        private static func longestWord(in cell: NSAttributedString) -> CGFloat {
            word.matches(in: cell.string, range: NSRange(location: 0, length: cell.length)).map { match in
                let line = CTLineCreateWithAttributedString(cell.attributedSubstring(from: match.range))
                return ceil(CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))) + 1
            }.max() ?? 0
        }

        // MARK: Footer

        mutating func finished(link: String) -> ChatShareLayout {
            y += 24
            nodes.append(.fill(CGRect(x: 20, y: y, width: 350, height: 1), color: .separator, radius: 0))
            y += 19
            let qr = CGRect(x: 370 - 61, y: y, width: 61, height: 61)
            let logo = CGRect(x: 20, y: qr.midY - 23, width: 46, height: 46)
            let x = logo.maxX + 12
            let width = qr.minX - 12 - x
            let name = label("Gooko", typography.heading2, palette.label, width: width)
            let tagline = label(ChatShareFooter.tagline, typography.footnote, palette.secondaryLabel, width: width)
            let height = name.size.height + 3 + tagline.size.height
            let top = max(qr.minY, qr.midY - height / 2)
            text(name, x: x, y: top)
            text(tagline, x: x, y: top + name.size.height + 3)
            if link.isEmpty {
                let words = NSMutableAttributedString(
                    attributedString: ChatMarkdown.label(
                        L10n.t("chat.share.qrPlaceholder"), font: typography.caption, color: palette.secondaryLabel))
                let centered = NSMutableParagraphStyle()
                centered.alignment = .center
                centered.lineSpacing = 2
                words.addAttribute(
                    .paragraphStyle, value: centered, range: NSRange(location: 0, length: words.length))
                let layout = ChatTextLayout(words, maxWidth: qr.width - 4)
                text(layout, x: qr.minX + 2, y: qr.midY - layout.size.height / 2)
            }
            y = max(qr.maxY, top + height) + 24
            return ChatShareLayout(
                size: CGSize(width: ChatShareLayout.width, height: ceil(y)), nodes: nodes, palette: palette, logo: logo,
                qr: qr, link: link)
        }
    }
}
