import UIKit

extension ChatNode {
    func offsetBy(dx: CGFloat, dy: CGFloat) -> ChatNode {
        switch self {
        case .fill(let r, let color, let radius, let stroke):
            return .fill(r.offsetBy(dx: dx, dy: dy), color: color, radius: radius, stroke: stroke)
        case .text(let r, let layout): return .text(r.offsetBy(dx: dx, dy: dy), layout)
        case .symbol(let r, let name, let size, let weight, let color):
            return .symbol(r.offsetBy(dx: dx, dy: dy), name: name, size: size, weight: weight, color: color)
        case .fileMark(let r, let icon): return .fileMark(r.offsetBy(dx: dx, dy: dy), icon)
        case .spinner(let r): return .spinner(r.offsetBy(dx: dx, dy: dy))
        case .code(let r, let node): return .code(r.offsetBy(dx: dx, dy: dy), node)
        case .table(let r, let node): return .table(r.offsetBy(dx: dx, dy: dy), node)
        case .image(let r, let node): return .image(r.offsetBy(dx: dx, dy: dy), node)
        case .imageStrip(let r, let items, let side): return .imageStrip(r.offsetBy(dx: dx, dy: dy), items, side: side)
        case .scrollText(let r, let layout): return .scrollText(r.offsetBy(dx: dx, dy: dy), layout)
        case .button(let r, let title, let action, let style):
            return .button(r.offsetBy(dx: dx, dy: dy), title: title, action: action, style: style)
        case .tap(let r, let action): return .tap(r.offsetBy(dx: dx, dy: dy), action)
        case .fade(let r, let color): return .fade(r.offsetBy(dx: dx, dy: dy), color: color)
        }
    }
}

extension ChatRowLayout {
    /// True if any image or imageStrip node inside this layout matches `cacheKey` (enables per-row image-size invalidation).
    func containsImage(cacheKey: String) -> Bool {
        for node in nodes {
            switch node {
            case .image(_, let img):
                if img.source.cacheKey == cacheKey { return true }
            case .imageStrip(_, let items, _):
                if items.contains(where: { $0.source.cacheKey == cacheKey }) { return true }
            default:
                break
            }
        }
        return false
    }
}

/// Caches laid-out Markdown chunks (reusing exact `ChatTextLayout`/`ChatCodeNode`/`ChatTableNode` instances)
/// so streaming replies only parse, lay out, and rasterize the active trailing block instead of the full reply.
final class StreamingProseBlockCache: @unchecked Sendable {
    final class Entry: @unchecked Sendable {
        let nodes: [ChatNode]
        let height: CGFloat
        init(nodes: [ChatNode], height: CGFloat) {
            self.nodes = nodes
            self.height = height
        }
    }

    static let shared = StreamingProseBlockCache()
    private let cache: NSCache<NSString, Entry> = {
        let c = NSCache<NSString, Entry>()
        c.countLimit = 256
        return c
    }()

    private init() {
        NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: nil
        ) { [weak self] _ in
            self?.cache.removeAllObjects()
        }
    }

    func get(_ key: String) -> Entry? { cache.object(forKey: key as NSString) }
    func set(_ key: String, nodes: [ChatNode], height: CGFloat) {
        cache.setObject(Entry(nodes: nodes, height: height), forKey: key as NSString)
    }

    /// Splits Markdown into independent top-level chunks separated by blank lines outside fenced code/math blocks
    /// and loose list continuations. Returns nil when reference link definitions (`[id]:`) appear.
    static func splitTopLevelChunks(_ markdown: String) -> [String]? {
        guard markdown.contains("\n\n"), !markdown.contains("]:") else { return nil }
        var chunks: [String] = []
        var current: [Substring] = []
        var fenceChar: Character?
        var fenceLen = 0
        var inMathBlock = false
        let lines = markdown.split(separator: "\n", omittingEmptySubsequences: false)
        var i = 0
        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if let openChar = fenceChar {
                current.append(line)
                if trimmed.allSatisfy({ $0 == openChar }) && trimmed.count >= fenceLen {
                    fenceChar = nil
                    fenceLen = 0
                }
                i += 1
                continue
            }
            if inMathBlock {
                current.append(line)
                if trimmed == "$$" { inMathBlock = false }
                i += 1
                continue
            }
            let leadingSpaces = line.prefix(while: { $0 == " " }).count
            if leadingSpaces <= 3, !line.hasPrefix("\t"), let first = trimmed.first, first == "`" || first == "~" {
                let run = trimmed.prefix(while: { $0 == first }).count
                if run >= 3 && (first == "~" || !trimmed.dropFirst(run).contains("`")) {
                    fenceChar = first
                    fenceLen = run
                    current.append(line)
                    i += 1
                    continue
                }
            }
            if trimmed == "$$" {
                inMathBlock = true
                current.append(line)
                i += 1
                continue
            }
            if trimmed.isEmpty {
                // Peek past consecutive blank lines to keep loose lists / indented continuations in one chunk.
                var nextIdx = i + 1
                while nextIdx < lines.count && lines[nextIdx].trimmingCharacters(in: .whitespaces).isEmpty {
                    nextIdx += 1
                }
                let nextLine = nextIdx < lines.count ? lines[nextIdx] : nil
                let isContinuation: Bool = {
                    guard let next = nextLine else { return false }
                    if next.hasPrefix("  ") || next.hasPrefix("\t") { return true }
                    let nextTrimmed = next.trimmingCharacters(in: .whitespaces)
                    // Keep ordered-list continuations (`2. `, `3) `) attached so numbering never resets to 1.
                    if let first = nextTrimmed.first, first.isNumber {
                        let rest = nextTrimmed.drop(while: \.isNumber)
                        if rest.hasPrefix(". ") || rest.hasPrefix(") ") { return true }
                    }
                    // Keep loose unordered-list continuations (`- `, `* `, `+ `) attached to preserve 5pt list spacing.
                    let isUnordered = { (s: String) -> Bool in
                        s.hasPrefix("- ") || s.hasPrefix("* ") || s.hasPrefix("+ ")
                    }
                    if isUnordered(nextTrimmed),
                        let prevNonEmpty = current.last(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }),
                        isUnordered(prevNonEmpty.trimmingCharacters(in: .whitespaces))
                    {
                        return true
                    }
                    return false
                }()
                if isContinuation {
                    current.append(line)
                } else if !current.isEmpty {
                    chunks.append(current.joined(separator: "\n"))
                    current.removeAll(keepingCapacity: true)
                }
            } else {
                current.append(line)
            }
            i += 1
        }
        if !current.isEmpty {
            chunks.append(current.joined(separator: "\n"))
        }
        return chunks.count > 1 ? chunks : nil
    }
}

extension ChatRowLayoutEngine.Builder {
    /// Bubbleless full-width prose (matching desktop Gooko / ChatGPT / Claude), leaving cards only for code, tables, and tools.
    mutating func proseBlock(_ markdown: String, files: [String: FileObject], streaming: Bool) {
        let inner = contentRight - contentLeft
        let blockGap = ChatMetrics.blockGap(for: palette.typography.body)
        // Reuse cached CoreText/table layouts (and therefore their CGImage bitmaps in ChatTextRenderer!) for every
        // completed top-level block in multi-paragraph messages, parsing only the active trailing chunk while streaming.
        if let chunks = StreamingProseBlockCache.splitTopLevelChunks(markdown) {
            let mentionsKey = context.mentions
                .map {
                    "\($0.id)=\($0.name)=\($0.conversationId)=\($0.avatar?.hashValue ?? 0)=\($0.picture.map { ObjectIdentifier($0).hashValue } ?? 0)"
                }
                .joined(separator: ",")
            let stylePrefix =
                "\(Int(inner.rounded()))|\(palette.isDark ? 1 : 0)|\(palette.typography.contentSizeCategory.rawValue)|\(mentionsKey)"
            let startY = y
            let body = palette.typography.body
            for (idx, chunk) in chunks.enumerated() {
                let isLast = idx == chunks.count - 1
                // A block that names no picture and links to nothing does not depend on the message's files.
                let cacheable =
                    (!streaming || !isLast) && !chunk.contains("![") && (files.isEmpty || !chunk.contains("]("))
                let prevY = y
                if prevY > startY {
                    y +=
                        Self.opensWithHeading(chunk)
                        ? ChatMetrics.headingGap(for: body)
                        : Self.endsWithHeading(chunks[idx - 1])
                            ? ChatMetrics.afterHeadingGap(for: body) : blockGap
                }
                let chunkStartY = y
                if cacheable {
                    let key = "\(stylePrefix)|\(chunk)"
                    if let cached = StreamingProseBlockCache.shared.get(key) {
                        for node in cached.nodes {
                            nodes.append(node.offsetBy(dx: contentLeft, dy: y))
                        }
                        y += cached.height
                    } else {
                        var s = style(text: palette.label, streaming: false)
                        s.files = files
                        let blocks = ChatMarkdown.blocks(chunk, style: s)
                        var localNodes: [ChatNode] = []
                        let endY = appendMarkdownBlocks(
                            blocks, at: .zero, width: inner, spacing: blockGap, rulePad: 6, files: files,
                            streaming: false,
                            imageMaxPixelSize: 1200, imageMaxSize: CGSize(width: inner, height: 320),
                            imageFallbackSize: CGSize(width: inner, height: 200),
                            showUnknownImageFallback: true, into: &localNodes
                        )
                        StreamingProseBlockCache.shared.set(key, nodes: localNodes, height: endY)
                        for node in localNodes {
                            nodes.append(node.offsetBy(dx: contentLeft, dy: y))
                        }
                        y += endY
                    }
                } else {
                    let chunkStreaming = streaming && isLast
                    var s = style(text: palette.label, streaming: chunkStreaming)
                    s.files = files
                    let blocks = ChatMarkdown.blocks(chunk, style: s)
                    y = appendMarkdownBlocks(
                        blocks, at: CGPoint(x: contentLeft, y: y), width: inner, spacing: blockGap, rulePad: 6,
                        files: files,
                        streaming: streaming,
                        imageMaxPixelSize: 1200, imageMaxSize: CGSize(width: inner, height: 320),
                        imageFallbackSize: CGSize(width: inner, height: 200),
                        showUnknownImageFallback: true, into: &nodes
                    )
                }
                if y == chunkStartY { y = prevY }
            }
            if y == startY { y += palette.typography.body.lineHeight }
            return
        }
        var s = style(text: palette.label, streaming: streaming)
        s.files = files
        let blocks = ChatMarkdown.blocks(markdown, style: s)
        y = appendMarkdownBlocks(
            blocks, at: CGPoint(x: contentLeft, y: y), width: inner, spacing: blockGap, rulePad: 6, files: files,
            streaming: streaming,
            imageMaxPixelSize: 1200, imageMaxSize: CGSize(width: inner, height: 320),
            imageFallbackSize: CGSize(width: inner, height: 200),
            showUnknownImageFallback: true, into: &nodes
        )
        if blocks.isEmpty { y += palette.typography.body.lineHeight }
    }

    /// An ATX heading (`## Title`) as the chunk's first line.
    private static func opensWithHeading(_ chunk: String) -> Bool {
        isHeadingLine(chunk.prefix { $0 != "\n" })
    }

    private static func endsWithHeading(_ chunk: String) -> Bool {
        guard let last = chunk.split(separator: "\n").last(where: { !$0.allSatisfy(\.isWhitespace) }) else {
            return false
        }
        return isHeadingLine(last)
    }

    private static func isHeadingLine(_ line: Substring) -> Bool {
        let trimmed = line.drop { $0 == " " }
        guard line.count - trimmed.count <= 3 else { return false }
        let hashes = trimmed.prefix { $0 == "#" }.count
        guard (1...6).contains(hashes) else { return false }
        let rest = trimmed.dropFirst(hashes)
        return rest.isEmpty || rest.first == " " || rest.first == "\t"
    }
}
