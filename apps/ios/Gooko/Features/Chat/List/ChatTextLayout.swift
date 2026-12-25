import CoreText
import UIKit

extension NSAttributedString.Key {
    /// Core Text's own color key: `NSForegroundColorAttributeName` is UIKit's and Core Text ignores it.
    static let ctForegroundColor = NSAttributedString.Key(kCTForegroundColorAttributeName as String)
    /// Inline code drawn as a rounded pill behind the run (value: `true`).
    static let gookoPill = NSAttributedString.Key("GookoPill")
    /// A block quote paragraph: a bar is drawn left of its lines (value: nesting depth, Int).
    static let gookoQuote = NSAttributedString.Key("GookoQuote")
    /// Struck-through text (Core Text has no strikethrough; drawn by `ChatTextLayout`).
    static let gookoStrike = NSAttributedString.Key("GookoStrike")
    /// Underlined text (used for links on inverted user bubbles where blue lacks contrast).
    static let gookoUnderline = NSAttributedString.Key("GookoUnderline")
    /// Inline brand/file icon drawn before a link via Core Text (`value: ChatLinkIcon`).
    static let gookoLinkIcon = NSAttributedString.Key("GookoLinkIcon")
    /// A list's paragraph (value: nesting depth, Int), and the bullet or number it starts with (value: `true`): what a
    /// selection leaves out and how its text is copied (`ChatPlainText`).
    static let gookoList = NSAttributedString.Key("GookoList")
    static let gookoListMarker = NSAttributedString.Key("GookoListMarker")
    /// Marks a run sitting on an inverted dark surface (e.g. user bubbles) so brand icons pick dark-surface contrast.
    /// The avatar of a mentioned assistant, drawn in front of its name (`value: ChatMentionAvatar`).
    static let gookoMention = NSAttributedString.Key("GookoMention")
    static let gookoDarkSurface = NSAttributedString.Key("GookoDarkSurface")
}

/// Something drawn into a bitmap off the main thread (text, tables).
protocol ChatDrawable: AnyObject, Sendable {
    var size: CGSize { get }
    /// Points of overflow drawn around `size` (pill outlines, quote bars, italics).
    var overflow: CGFloat { get }
    /// Draws in UIKit coordinates (origin top-left of `size`). `clip`: only what intersects it is needed.
    func draw(in ctx: CGContext, clip: CGRect?)
}

/// A block of text laid out once with Core Text (on any thread) and drawn many times. Immutable after init, which is
/// what makes it safe to build in the background and hand to the main thread (Telegram's TextNode does the same).
final class ChatTextLayout: ChatDrawable, @unchecked Sendable {
    struct Link {
        /// Tight visual rect for the Telegram-style touch-down highlight.
        let highlightRect: CGRect
        /// Forgiving hit-test rect around the glyphs.
        let hitRect: CGRect
        let url: URL
    }

    /// What a selection may do with the text.
    enum Role: Sendable {
        /// The interface's own words (a heading of a step, a file's name): not selected.
        case label
        /// Rendered Markdown: copied as it reads.
        case prose
        /// Shown as it was written (the person's own words, code): copied character for character.
        case asWritten
    }

    let role: Role
    let attributed: NSAttributedString
    let size: CGSize
    /// Lines beyond `maxLines` were cut (the layout is shorter than the full text).
    let isTruncated: Bool

    /// Read through `withLines`.
    private let lines: [CTLine]
    /// Baseline origin of each line, top-left coordinates.
    private let origins: [CGPoint]
    private let pills: [CGRect]
    private let quoteBars: [CGRect]
    private let strikes: [(CGRect, CGColor)]
    private let underlines: [(CGRect, CGColor)]
    private let linkIcons: [(CGRect, ChatLinkIcon, CGColor)]
    private let mentionAvatars: [(CGRect, ChatMentionAvatar, Bool)]
    private let links: [Link]
    private let pillFill: CGColor?
    private let pillStroke: CGColor?
    private let quoteColor: CGColor?

    /// The pill's room around its code: the padding spaces are kerned to the width, the drawn pill uses both.
    static func pillInset(for font: UIFont) -> CGSize {
        font.pointSize < 13.5 ? CGSize(width: 3, height: 1.5) : CGSize(width: 4, height: 2)
    }
    let overflow: CGFloat = 4
    /// Core Text layout objects are not documented as safe to draw from two threads at once; one draw at a time.
    private let drawLock = NSLock()

    /// One line cut to `maxWidth` with an ellipsis (labels: titles, previews, tool summaries).
    init(singleLine attributed: NSAttributedString, maxWidth: CGFloat, truncation: CTLineTruncationType = .end) {
        self.role = .label
        self.attributed = attributed
        let full = CTLineCreateWithAttributedString(attributed as CFAttributedString)
        var line = full
        var truncated = false
        if CGFloat(CTLineGetTypographicBounds(full, nil, nil, nil)) > maxWidth {
            let attributes = attributed.length > 0 ? attributed.attributes(at: 0, effectiveRange: nil) : [:]
            let token = CTLineCreateWithAttributedString(
                NSAttributedString(string: "\u{2026}", attributes: attributes) as CFAttributedString)
            if let cut = CTLineCreateTruncatedLine(full, Double(maxWidth), truncation, token) {
                line = cut
                truncated = true
            }
        }
        var ascent: CGFloat = 0
        var descent: CGFloat = 0
        let width = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, nil))
        self.lines = [line]
        self.origins = [CGPoint(x: 0, y: ceil(ascent))]
        self.size = CGSize(width: ceil(min(width, maxWidth)), height: ceil(ascent + descent + 1))
        self.isTruncated = truncated
        self.pills = []
        self.quoteBars = []
        self.strikes = []
        self.underlines = []
        self.linkIcons = []
        self.mentionAvatars = []
        self.links = []
        self.pillFill = nil
        self.pillStroke = nil
        self.quoteColor = nil
    }

    /// - Parameters:
    ///   - maxWidth: wrap width; `.greatestFiniteMagnitude` lays out unwrapped (code blocks).
    ///   - maxLines: keep at most this many lines (0 = all).
    init(
        _ attributed: NSAttributedString, maxWidth: CGFloat, maxLines: Int = 0, palette: ChatPalette? = nil,
        role: Role = .label
    ) {
        let attributed = Self.breakableURLs(attributed)
        self.role = role
        self.attributed = attributed
        let framesetter = CTFramesetterCreateWithAttributedString(attributed as CFAttributedString)
        let constraint = CGSize(width: maxWidth, height: .greatestFiniteMagnitude)
        let suggested = CTFramesetterSuggestFrameSizeWithConstraints(
            framesetter, CFRange(location: 0, length: 0), nil, constraint, nil)
        let pathWidth = maxWidth.isFinite && maxWidth < 100_000 ? maxWidth : ceil(suggested.width) + 1
        let pathHeight = ceil(suggested.height) + 2
        let path = CGPath(rect: CGRect(x: 0, y: 0, width: pathWidth, height: pathHeight), transform: nil)
        let frame = CTFramesetterCreateFrame(framesetter, CFRange(location: 0, length: 0), path, nil)

        var allLines = (CTFrameGetLines(frame) as? [CTLine]) ?? []
        var rawOrigins = [CGPoint](repeating: .zero, count: allLines.count)
        if !allLines.isEmpty {
            CTFrameGetLineOrigins(frame, CFRange(location: 0, length: 0), &rawOrigins)
        }
        let truncated = maxLines > 0 && allLines.count > maxLines
        if truncated {
            allLines = Array(allLines.prefix(maxLines))
            rawOrigins = Array(rawOrigins.prefix(maxLines))
        }

        var lineOrigins: [CGPoint] = []
        var width: CGFloat = 0
        var bottom: CGFloat = 0
        for (line, raw) in zip(allLines, rawOrigins) {
            var ascent: CGFloat = 0
            var descent: CGFloat = 0
            var leading: CGFloat = 0
            let lineWidth = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, &leading))
            let origin = CGPoint(x: raw.x, y: pathHeight - raw.y)
            lineOrigins.append(origin)
            width = max(width, raw.x + lineWidth - CGFloat(CTLineGetTrailingWhitespaceWidth(line)))
            bottom = max(bottom, origin.y + descent)
        }
        let height = truncated ? ceil(bottom + 1) : max(ceil(bottom + 1), ceil(suggested.height))
        self.lines = allLines
        self.origins = lineOrigins
        self.size = CGSize(width: ceil(min(width, maxWidth)), height: allLines.isEmpty ? 0 : height)
        self.isTruncated = truncated

        // Decorations: walk runs once and record rects in layout coordinates.
        var pills: [CGRect] = []
        var strikes: [(CGRect, CGColor)] = []
        var underlines: [(CGRect, CGColor)] = []
        var linkIcons: [(CGRect, ChatLinkIcon, CGColor)] = []
        var mentionAvatars: [(CGRect, ChatMentionAvatar, Bool)] = []
        var links: [Link] = []
        var quoteLines: [CGRect] = []
        for (line, origin) in zip(allLines, lineOrigins) {
            var lineAscent: CGFloat = 0
            var lineDescent: CGFloat = 0
            CTLineGetTypographicBounds(line, &lineAscent, &lineDescent, nil)
            let lineRange = CTLineGetStringRange(line)
            if lineRange.length > 0,
                let depth = attributed.attribute(.gookoQuote, at: lineRange.location, effectiveRange: nil) as? Int,
                depth > 0
            {
                quoteLines.append(
                    CGRect(
                        x: 0, y: origin.y - lineAscent - 2, width: CGFloat(depth), height: lineAscent + lineDescent + 4)
                )
            }
            // Pills by attribute range (one span may be several glyph runs: its padding spaces fall back to another
            // font), drawn around the code's own glyphs and sized by the span's own font so every pill on a line has
            // the same height. Not around the padding spaces: one after CJK punctuation (、：) also gets the room
            // Core Text takes from that punctuation. A span wrapped onto two lines is padded only at its closed ends
            // (where its padding spaces are); a line holding nothing of it but a padding space gets no pill.
            let nsRange = NSRange(location: lineRange.location, length: lineRange.length)
            let string = attributed.string as NSString
            attributed.enumerateAttribute(.gookoPill, in: nsRange) { value, range, _ in
                guard value != nil, let (start, end) = Self.codeSpan(range, in: line, string) else { return }
                let font =
                    (attributed.attribute(.font, at: range.location, effectiveRange: nil) as? UIFont)
                    ?? ChatMetrics.mono
                let inset = Self.pillInset(for: font)
                let left = string.character(at: range.location) == 0x202F ? inset.width : 0
                let right = string.character(at: NSMaxRange(range) - 1) == 0x202F ? inset.width : 0
                pills.append(
                    CGRect(
                        x: origin.x + start - left, y: origin.y - font.ascender - inset.height,
                        width: end - start + left + right, height: font.ascender - font.descender + inset.height * 2)
                )
            }
            // Links by attribute range so mixed CJK/ASCII link text forms one clean continuous highlight per line.
            attributed.enumerateAttribute(.link, in: nsRange) { value, range, _ in
                guard let url = (value as? URL) ?? (value as? String).flatMap(URL.init(string:)) else { return }
                let start = CTLineGetOffsetForStringIndex(line, range.location, nil)
                let end = CTLineGetOffsetForStringIndex(line, range.location + range.length, nil)
                let spanWidth = abs(end - start)
                guard spanWidth > 1 else { return }
                let minX = origin.x + min(start, end)
                let rect = CGRect(x: minX, y: origin.y - lineAscent, width: spanWidth, height: lineAscent + lineDescent)
                links.append(
                    Link(
                        highlightRect: rect.insetBy(dx: -3, dy: -2),
                        hitRect: rect.insetBy(dx: -6, dy: -8),
                        url: url
                    ))
            }
            for run in (CTLineGetGlyphRuns(line) as? [CTRun]) ?? [] {
                let attrs = CTRunGetAttributes(run) as NSDictionary as? [NSAttributedString.Key: Any] ?? [:]
                let range = CTRunGetStringRange(run)
                var ascent: CGFloat = 0
                var descent: CGFloat = 0
                let runWidth = CGFloat(
                    CTRunGetTypographicBounds(run, CFRange(location: 0, length: 0), &ascent, &descent, nil))
                let x = origin.x + CTLineGetOffsetForStringIndex(line, range.location, nil)
                let rect = CGRect(x: x, y: origin.y - ascent, width: runWidth, height: ascent + descent)
                if attrs[.gookoStrike] != nil {
                    let value = attrs[.ctForegroundColor] as CFTypeRef?
                    let color =
                        value.flatMap { CFGetTypeID($0) == CGColor.typeID ? ($0 as! CGColor) : nil } ?? palette?.label
                        ?? CGColor(gray: 0, alpha: 1)
                    strikes.append(
                        (CGRect(x: rect.minX, y: origin.y - ascent * 0.32, width: rect.width, height: 1), color))
                }
                if attrs[.gookoUnderline] != nil {
                    let value = attrs[.ctForegroundColor] as CFTypeRef?
                    let color =
                        value.flatMap { CFGetTypeID($0) == CGColor.typeID ? ($0 as! CGColor) : nil } ?? palette?.label
                        ?? CGColor(gray: 0, alpha: 1)
                    underlines.append((CGRect(x: rect.minX, y: origin.y + 1.5, width: rect.width, height: 1), color))
                }
                if let icon = attrs[.gookoLinkIcon] as? ChatLinkIcon {
                    let font = (attrs[.font] as? UIFont) ?? ChatMetrics.body
                    // Where the mark's own room starts: the caret position (`x`) is before the gap of the character
                    // in front (`addMarkGap`).
                    var position = CGPoint.zero
                    CTRunGetPositions(run, CFRange(location: 0, length: 1), &position)
                    let iconRect = icon.textRect(
                        x: origin.x + position.x, midY: origin.y - font.capHeight * 0.48, font: font)
                    let value = attrs[.ctForegroundColor] as CFTypeRef?
                    let fallback =
                        value.flatMap { CFGetTypeID($0) == CGColor.typeID ? ($0 as! CGColor) : nil } ?? palette?.link
                        ?? CGColor(gray: 0, alpha: 1)
                    let onDark = (palette?.isDark ?? false) || (attrs[.gookoDarkSurface] != nil)
                    linkIcons.append((iconRect, icon, icon.color(isDark: onDark, fallback: fallback)))
                }
                if let avatar = attrs[.gookoMention] as? ChatMentionAvatar {
                    let font = (attrs[.font] as? UIFont) ?? ChatMetrics.body
                    mentionAvatars.append(
                        (ChatMentionAvatar.rect(x: x, baseline: origin.y, font: font), avatar, palette?.isDark ?? false)
                    )
                }
            }
        }
        self.pills = pills
        self.strikes = strikes
        self.underlines = underlines
        self.linkIcons = linkIcons
        self.mentionAvatars = mentionAvatars
        self.links = links
        self.quoteBars = Self.quoteBars(quoteLines)
        self.pillFill = palette?.pillFill
        self.pillStroke = palette?.pillStroke
        self.quoteColor = palette?.quoteBar
    }

    /// Where a pill's code sits on a line (its glyphs but spaces: the padding, or the one a wrap leaves at the line's
    /// end), from glyph positions and advances. Caret offsets would not do: the padding is narrowed with kern, and Core
    /// Text puts half a kern each side of a caret.
    private static func codeSpan(_ range: NSRange, in line: CTLine, _ ns: NSString) -> (CGFloat, CGFloat)? {
        var span: (CGFloat, CGFloat)?
        for run in (CTLineGetGlyphRuns(line) as? [CTRun]) ?? [] {
            let count = CTRunGetGlyphCount(run)
            guard count > 0 else { continue }
            var indices = [CFIndex](repeating: 0, count: count)
            var positions = [CGPoint](repeating: .zero, count: count)
            var advances = [CGSize](repeating: .zero, count: count)
            CTRunGetStringIndices(run, CFRange(location: 0, length: count), &indices)
            CTRunGetPositions(run, CFRange(location: 0, length: count), &positions)
            CTRunGetAdvances(run, CFRange(location: 0, length: count), &advances)
            for i in 0..<count
            where NSLocationInRange(indices[i], range) && ![0x20, 0x202F].contains(ns.character(at: indices[i])) {
                let x0 = positions[i].x
                let x1 = x0 + advances[i].width
                span = span.map { (min($0.0, x0), max($0.1, x1)) } ?? (x0, x1)
            }
        }
        return span
    }

    /// One bar per contiguous quote, per nesting level.
    private static func quoteBars(_ lines: [CGRect]) -> [CGRect] {
        var bars: [CGRect] = []
        for line in lines {
            let depth = Int(line.width)
            for level in 0..<depth {
                let x = CGFloat(level) * ChatMetrics.quoteIndent + 1
                let bar = CGRect(x: x, y: line.minY, width: 2, height: line.height)
                if let i = bars.lastIndex(where: { abs($0.minX - x) < 0.5 }), bars[i].maxY >= bar.minY - 8 {
                    bars[i] = bars[i].union(bar)
                } else {
                    bars.append(bar)
                }
            }
        }
        return bars
    }

    /// The lines and their baselines, while nothing draws them.
    func withLines<T>(_ body: ([CTLine], [CGPoint]) -> T) -> T {
        drawLock.lock()
        defer { drawLock.unlock() }
        return body(lines, origins)
    }

    func draw(in ctx: CGContext) {
        draw(in: ctx, clip: nil)
    }

    func draw(in ctx: CGContext, clip: CGRect?) {
        drawLock.lock()
        defer { drawLock.unlock() }
        if let quoteColor {
            ctx.setFillColor(quoteColor)
            for bar in quoteBars where clip?.intersects(bar) ?? true {
                if let path = Self.roundedPath(bar, radius: 1) { ctx.addPath(path) }
            }
            ctx.fillPath()
        }
        if let pillFill {
            for pill in pills where clip?.intersects(pill) ?? true {
                guard let path = Self.roundedPath(pill, radius: 5) else { continue }
                ctx.addPath(path)
                ctx.setFillColor(pillFill)
                ctx.fillPath()
                if let pillStroke, let stroke = Self.roundedPath(pill.insetBy(dx: 0.25, dy: 0.25), radius: 4.75) {
                    ctx.addPath(stroke)
                    ctx.setStrokeColor(pillStroke)
                    ctx.setLineWidth(0.5)
                    ctx.strokePath()
                }
            }
        }
        ctx.saveGState()
        ctx.textMatrix = .identity
        ctx.scaleBy(x: 1, y: -1)
        for (line, origin) in zip(lines, origins) {
            if let clip, origin.y + 40 < clip.minY || origin.y - 60 > clip.maxY { continue }
            ctx.textPosition = CGPoint(x: origin.x, y: -origin.y)
            CTLineDraw(line, ctx)
        }
        ctx.restoreGState()
        for (rect, icon, color) in linkIcons where clip?.intersects(rect) ?? true {
            icon.draw(in: ctx, rect: rect, color: color, inText: true)
        }
        for (rect, avatar, isDark) in mentionAvatars where clip?.intersects(rect) ?? true {
            avatar.draw(in: ctx, rect: rect, isDark: isDark)
        }
        for (rect, color) in strikes {
            ctx.setFillColor(color)
            ctx.fill(rect)
        }
        for (rect, color) in underlines {
            ctx.setFillColor(color)
            ctx.fill(rect)
        }
    }

    /// `CGPath(roundedRect:)` traps when a corner is more than half the side; clamp, and skip empty rects.
    static func roundedPath(_ rect: CGRect, radius: CGFloat) -> CGPath? {
        guard rect.width > 0.5, rect.height > 0.5 else { return nil }
        let r = max(0, min(radius, rect.width / 2 - 0.01, rect.height / 2 - 0.01))
        return CGPath(roundedRect: rect, cornerWidth: r, cornerHeight: r, transform: nil)
    }

    func link(at point: CGPoint) -> URL? {
        linkHit(at: point)?.url
    }

    /// Matches a link at `point` (preferring tight visual hits over expanded touch padding) and returns all highlight
    /// rects belonging to that URL so wrapped links highlight together.
    func linkHit(at point: CGPoint) -> (url: URL, highlightRects: [CGRect])? {
        guard
            let hit = links.first(where: { $0.highlightRect.contains(point) })
                ?? links.first(where: { $0.hitRect.contains(point) })
        else { return nil }
        let rects = links.filter { $0.url == hit.url }.map(\.highlightRect)
        return (hit.url, rects)
    }

    var hasLinks: Bool { !links.isEmpty }
    var linkEntries: [Link] { links }
    var linkIconRects: [CGRect] { linkIcons.map(\.0) }
    var mentionAvatarRects: [CGRect] { mentionAvatars.map(\.0) }
    var pillRects: [CGRect] { pills }
}

/// Bitmaps of text and tables, rendered off the main thread (Telegram draws its text nodes asynchronously). Keyed by
/// the immutable layout object, so a bitmap never goes stale; a new layout (edit, appearance) is a new key. At most two
/// renders run at once (each can be several megabytes in flight), every request for one object shares one render, and
/// the cache empties on a memory warning.
final class ChatTextRenderer: @unchecked Sendable {
    static let shared = ChatTextRenderer()
    /// Above this many pixels a drawable is shown as strips (`ChatStrip`, `ChatBitmapView`) instead of one bitmap.
    static let maxBitmapPixels: CGFloat = 6_000_000

    private let cache: NSCache<AnyObject, CGImage> = {
        let cache = NSCache<AnyObject, CGImage>()
        cache.totalCostLimit = 64 * 1024 * 1024
        return cache
    }()
    private let queue: OperationQueue = {
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 2
        queue.qualityOfService = .userInitiated
        return queue
    }()
    private let lock = NSLock()
    private var inFlight: [ObjectIdentifier: [@Sendable (CGImage?) -> Void]] = [:]
    /// Renders queued and not started yet: a drawable drawn ahead at low priority and then needed on screen moves up,
    /// or is drawn at once (`renderNow`), instead of waiting behind everything drawn ahead.
    private var queued: [ObjectIdentifier: Operation] = [:]
    /// Completions posted to the main thread that have not run yet.
    private var delivering = 0

    private init() {
        NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: nil
        ) { [weak self] _ in
            self?.clearCache()
        }
    }

    private func clearCache() {
        cache.removeAllObjects()
    }

    static func fitsBitmap(_ drawable: ChatDrawable, scale: CGFloat) -> Bool {
        let size = drawable.size
        return (size.width + drawable.overflow * 2) * (size.height + drawable.overflow * 2) * scale * scale
            <= maxBitmapPixels
    }

    /// Lets one bitmap go, as the cache does under pressure (tests use it to stand for that).
    func evict(_ drawable: ChatDrawable) {
        cache.removeObject(forKey: drawable)
    }

    func cached(_ drawable: ChatDrawable) -> CGImage? {
        cache.object(forKey: drawable)
    }

    /// Whether a render is under way or queued, or a completion has yet to run on the main thread. The scroll lab waits
    /// for none before letting its own time pass: how fast a machine draws is not what it checks.
    var isRendering: Bool {
        lock.lock()
        defer { lock.unlock() }
        return !inFlight.isEmpty || delivering > 0
    }

    /// Runs `completions` on the main thread. The caller counted them in `delivering`, under the lock, as it took them
    /// out of `inFlight`: no moment between the two when nothing is rendering yet a completion is still to come.
    private func post(_ completions: [@Sendable (CGImage?) -> Void], _ image: CGImage?) {
        DispatchQueue.main.async { [self] in
            for completion in completions { completion(image) }
            lock.lock()
            delivering -= 1
            lock.unlock()
        }
    }

    private func post(_ completion: @escaping @Sendable (CGImage?) -> Void, _ image: CGImage?) {
        lock.lock()
        delivering += 1
        lock.unlock()
        post([completion], image)
    }

    /// Renders in the background unless cached or already rendering; `completion` runs on the main thread.
    func render(
        _ drawable: ChatDrawable,
        scale: CGFloat,
        priority: Operation.QueuePriority = .high,
        completion: (@Sendable (CGImage?) -> Void)? = nil
    ) {
        if let image = cache.object(forKey: drawable) {
            if let completion { post(completion, image) }
            return
        }
        guard Self.fitsBitmap(drawable, scale: scale) else {
            if let completion { post(completion, nil) }
            return
        }
        let id = ObjectIdentifier(drawable)
        lock.lock()
        if let image = cache.object(forKey: drawable) {
            lock.unlock()
            if let completion { post(completion, image) }
            return
        }
        if inFlight[id] != nil {
            if let completion { inFlight[id]?.append(completion) }
            // Still queued: moves up if now wanted sooner (`queued` holds only operations that have not started).
            if priority.rawValue > (queued[id]?.queuePriority.rawValue ?? .max) { queued[id]?.queuePriority = priority }
            lock.unlock()
            return
        }
        inFlight[id] = completion.map { [$0] } ?? []
        let op = BlockOperation()
        op.queuePriority = priority
        op.addExecutionBlock { [self, unowned op] in
            lock.lock()
            // Taken over by `renderNow`, which draws it and answers the waiters.
            guard queued[id] === op else { return lock.unlock() }
            queued[id] = nil
            lock.unlock()
            let image = Self.bitmap(drawable, scale: scale)
            if let image { cache.setObject(image, forKey: drawable, cost: image.bytesPerRow * image.height) }
            lock.lock()
            let waiters = inFlight.removeValue(forKey: id) ?? []
            if !waiters.isEmpty { delivering += 1 }
            lock.unlock()
            if !waiters.isEmpty { post(waiters, image) }
        }
        queued[id] = op
        lock.unlock()
        queue.addOperation(op)
    }

    /// On the calling thread: tiny labels (cheaper than a round trip) and a first open's first screenful (drawn on the
    /// layout task before it is shown). Shares the in-flight registry: a drawable already rendering elsewhere is skipped.
    func renderNow(_ drawable: ChatDrawable, scale: CGFloat) -> CGImage? {
        if let image = cache.object(forKey: drawable) { return image }
        guard Self.fitsBitmap(drawable, scale: scale) else { return nil }
        let id = ObjectIdentifier(drawable)
        lock.lock()
        if let image = cache.object(forKey: drawable) {
            lock.unlock()
            return image
        }
        if inFlight[id] != nil {
            // Being drawn: not twice. Only queued: taken over here (the queued operation then does nothing).
            guard let op = queued.removeValue(forKey: id) else {
                lock.unlock()
                return nil
            }
            op.cancel()
        } else {
            inFlight[id] = []
        }
        lock.unlock()
        let image = Self.bitmap(drawable, scale: scale)
        if let image { cache.setObject(image, forKey: drawable, cost: image.bytesPerRow * image.height) }
        lock.lock()
        let waiters = inFlight.removeValue(forKey: id) ?? []
        if !waiters.isEmpty { delivering += 1 }
        lock.unlock()
        if !waiters.isEmpty { post(waiters, image) }
        return image
    }

    private static func bitmap(_ drawable: ChatDrawable, scale: CGFloat) -> CGImage? {
        let pad = drawable.overflow
        let size = CGSize(width: drawable.size.width + pad * 2, height: drawable.size.height + pad * 2)
        let width = Int(ceil(size.width * scale))
        let height = Int(ceil(size.height * scale))
        guard width > 0, height > 0, CGFloat(width * height) <= maxBitmapPixels * 1.1,
            let ctx = CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
            )
        else { return nil }
        // UIKit coordinates (origin top-left, y down), shifted by the overflow margin.
        ctx.translateBy(x: 0, y: CGFloat(height))
        ctx.scaleBy(x: scale, y: -scale)
        ctx.translateBy(x: pad, y: pad)
        drawable.draw(in: ctx, clip: nil)
        return ctx.makeImage()
    }
}

/// A horizontal slice of a drawable too large for one bitmap, itself an ordinary drawable: rendered off the main thread
/// by the same queue and cache. Only the first and last strips carry the vertical overflow margin, so neighbours never
/// draw the same pixels twice.
final class ChatStrip: ChatDrawable, @unchecked Sendable {
    /// Weak: the strip table maps parents weakly to their strips, so a strong reference back would keep every
    /// striped text alive forever. Whoever shows a strip holds its parent.
    private weak var parent: ChatDrawable?
    /// The strip's bitmap in the parent's coordinates (overflow margin included).
    let rect: CGRect
    var size: CGSize { rect.size }
    let overflow: CGFloat = 0

    init(parent: ChatDrawable, rect: CGRect) {
        self.parent = parent
        self.rect = rect
    }

    func draw(in ctx: CGContext, clip _: CGRect?) {
        ctx.translateBy(x: -rect.minX, y: -rect.minY)
        parent?.draw(in: ctx, clip: rect)
    }

    /// 2D tile size (~700×700 pt = 4.41 MP at 3x, safely under `maxBitmapPixels = 6 MP`) so both tall prose and
    /// very wide unwrapped code blocks / Markdown tables stay within the per-bitmap pixel budget.
    static let tileWidth: CGFloat = 700
    static let tileHeight: CGFloat = 700
    static let height: CGFloat = tileHeight
    private static let lock = NSLock()
    nonisolated(unsafe) private static let table = NSMapTable<AnyObject, NSArray>.weakToStrongObjects()

    /// The 2D tiles of `drawable`, the same objects on every call (so their bitmaps are cached by identity).
    static func strips(for drawable: ChatDrawable) -> [ChatStrip] {
        lock.lock()
        defer { lock.unlock() }
        if let existing = table.object(forKey: drawable) as? [ChatStrip] { return existing }
        let pad = drawable.overflow
        let size = drawable.size
        let cols = max(1, Int(ceil(size.width / tileWidth)))
        let rows = max(1, Int(ceil(size.height / tileHeight)))
        var tiles: [ChatStrip] = []
        tiles.reserveCapacity(cols * rows)
        for row in 0..<rows {
            let top = CGFloat(row) * tileHeight - (row == 0 ? pad : 0)
            let bottom = min(CGFloat(row + 1) * tileHeight, size.height) + (row == rows - 1 ? pad : 0)
            for col in 0..<cols {
                let left = CGFloat(col) * tileWidth - (col == 0 ? pad : 0)
                let right = min(CGFloat(col + 1) * tileWidth, size.width) + (col == cols - 1 ? pad : 0)
                tiles.append(
                    ChatStrip(
                        parent: drawable, rect: CGRect(x: left, y: top, width: right - left, height: bottom - top)))
            }
        }
        table.setObject(tiles as NSArray, forKey: drawable)
        return tiles
    }
}

/// A `ChatTextLayout` on screen, with Telegram-style touch-down link highlight, tap-to-open and VoiceOver.
final class ChatTextView: ChatBitmapView {
    var textLayout: ChatTextLayout? { drawable as? ChatTextLayout }
    var onLink: ((URL) -> Void)?

    private let linkHighlightLayer = CAShapeLayer()
    private var clearHighlightTask: Task<Void, Never>?

    override init(frame: CGRect) {
        super.init(frame: frame)
        linkHighlightLayer.fillColor = Palette.link.withAlphaComponent(0.18).cgColor
        linkHighlightLayer.opacity = 0
        linkHighlightLayer.actions = ["path": NSNull()]
        layer.addSublayer(linkHighlightLayer)
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.cancelsTouchesInView = false
        addGestureRecognizer(tap)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func setLayout(_ layout: ChatTextLayout?, keepStale: Bool = false) {
        hideLinkHighlight(animated: false)
        setDrawable(layout, keepStale: keepStale)
        isAccessibilityElement = layout != nil
        accessibilityTraits = .staticText
        updateAccessibilityLinkActions(from: layout)
    }

    override var accessibilityLabel: String? {
        get {
            textLayout?.attributed.string
                .replacingOccurrences(of: "\u{FFFC}", with: "")
                .replacingOccurrences(of: "\u{2060}", with: "")
                .replacingOccurrences(of: "\u{200B}", with: "")
        }
        set {}
    }

    override func point(inside point: CGPoint, with _: UIEvent?) -> Bool {
        // Only claim touches on links (including expanded top/bottom hit area on first/last lines); everything else
        // falls through to the cell (long-press context menu, scrolling).
        guard bounds.insetBy(dx: -6, dy: -8).contains(point) else { return false }
        return textLayout?.linkHit(at: point) != nil
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        super.touchesBegan(touches, with: event)
        if let point = touches.first?.location(in: self), let hit = textLayout?.linkHit(at: point) {
            showLinkHighlight(hit.highlightRects)
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        super.touchesEnded(touches, with: event)
        scheduleHideHighlight(delayMs: 140)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        super.touchesCancelled(touches, with: event)
        hideLinkHighlight(animated: true)
    }

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        let point = gesture.location(in: self)
        if let hit = textLayout?.linkHit(at: point) {
            showLinkHighlight(hit.highlightRects)
            scheduleHideHighlight(delayMs: 180)
            onLink?(hit.url)
        }
    }

    private func showLinkHighlight(_ rects: [CGRect]) {
        clearHighlightTask?.cancel()
        let path = CGMutablePath()
        for rect in rects {
            if let rounded = ChatTextLayout.roundedPath(rect, radius: 5) {
                path.addPath(rounded)
            }
        }
        linkHighlightLayer.fillColor =
            Palette.link.resolvedColor(with: traitCollection).withAlphaComponent(0.18).cgColor
        linkHighlightLayer.path = path
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        linkHighlightLayer.opacity = 1
        CATransaction.commit()
    }

    private func scheduleHideHighlight(delayMs: Int) {
        clearHighlightTask?.cancel()
        clearHighlightTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(delayMs))
            guard !Task.isCancelled else { return }
            self?.hideLinkHighlight(animated: true)
        }
    }

    private func hideLinkHighlight(animated: Bool) {
        clearHighlightTask?.cancel()
        clearHighlightTask = nil
        if !animated { CATransaction.begin(); CATransaction.setDisableActions(true) }
        linkHighlightLayer.opacity = 0
        if !animated { CATransaction.commit() }
    }
}
