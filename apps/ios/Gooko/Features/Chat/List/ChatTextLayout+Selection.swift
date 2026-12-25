import CoreText
import UIKit

/// Where characters are, for selecting text in place. Indices are UTF-16 offsets into `attributed`, points and rects in
/// the layout's own coordinates.
extension ChatTextLayout {
    /// The caret position nearest to a point: on the nearest line, never inside a character (an emoji, a combining mark).
    func selectionIndex(at point: CGPoint) -> Int {
        let ns = attributed.string as NSString
        let index = withLines { lines, origins -> Int in
            guard !lines.isEmpty else { return 0 }
            var nearest = 0
            var least = CGFloat.greatestFiniteMagnitude
            for (i, line) in lines.enumerated() {
                let box = Self.glyphBox(of: line, at: origins[i])
                let distance = max(box.minY - point.y, point.y - box.maxY, 0)
                if distance < least { (nearest, least) = (i, distance) }
            }
            let line = lines[nearest]
            let range = CTLineGetStringRange(line)
            let end = Self.visibleEnd(of: range, ns)
            let x = point.x - origins[nearest].x
            let guess = CTLineGetStringIndexForPosition(line, CGPoint(x: x, y: 0))
            var at = guess == kCFNotFound ? range.location : min(max(guess, range.location), end)
            // Core Text is a character off beside a tab: the caret position that really is the nearest.
            func away(_ index: Int) -> CGFloat { abs(Self.offset(of: index, in: line) - x) }
            while at < end, away(at + 1) <= away(at) { at += 1 }
            while at > range.location, away(at - 1) < away(at) { at -= 1 }
            return at
        }
        guard index > 0, index < ns.length else { return min(max(index, 0), ns.length) }
        return ns.rangeOfComposedCharacterSequence(at: index).location
    }

    /// The highlight of a range, one rect per line. Lines of one paragraph touch, and a line wrapped onto the next is
    /// filled to the edge of the text.
    func selectionRects(_ range: NSRange) -> [CGRect] {
        guard range.length > 0 else { return [] }
        let ns = attributed.string as NSString
        let width = size.width
        return withLines { lines, origins in
            var rects: [CGRect] = []
            for (i, line) in lines.enumerated() {
                let cf = CTLineGetStringRange(line)
                let part = NSIntersectionRange(range, NSRange(location: cf.location, length: cf.length))
                guard part.length > 0 else { continue }
                let end = Self.visibleEnd(of: cf, ns)
                let from = Self.offset(of: min(part.location, end), in: line)
                let to = Self.offset(of: min(NSMaxRange(part), end), in: line)
                var box = Self.lineBox(i, lines, origins)
                box.origin.x = origins[i].x + min(from, to)
                box.size.width = abs(to - from)
                let wraps = end == cf.location + cf.length && end < ns.length && NSMaxRange(range) > end
                if wraps { box.size.width = max(box.width, width - box.minX) }
                rects.append(box)
            }
            return rects
        }
    }

    /// The caret before `index`; `upstream`: at the end of the line above when `index` starts a wrapped line.
    func selectionCaret(at index: Int, upstream: Bool = false) -> CGRect {
        let ns = attributed.string as NSString
        return withLines { lines, origins in
            guard !lines.isEmpty else { return .zero }
            var at = lines.count - 1
            for (i, line) in lines.enumerated() {
                let range = CTLineGetStringRange(line)
                let end = range.location + range.length
                if index < end || (upstream && index == end && Self.visibleEnd(of: range, ns) == end) {
                    at = i
                    break
                }
            }
            let range = CTLineGetStringRange(lines[at])
            let shown = min(max(index, range.location), Self.visibleEnd(of: range, ns))
            var box = Self.lineBox(at, lines, origins)
            box.origin.x = origins[at].x + Self.offset(of: shown, in: lines[at]) - 1
            box.size.width = 2
            return box
        }
    }

    /// Where the caret before `index` stands in its line. Before a zero-width space a line wraps after (`breakableURLs`)
    /// Core Text says 0: it is where the next caret is.
    private static func offset(of index: Int, in line: CTLine) -> CGFloat {
        let offset = CTLineGetOffsetForStringIndex(line, index, nil)
        let range = CTLineGetStringRange(line)
        guard offset == 0, index > range.location, index < range.location + range.length,
            CTLineGetOffsetForStringIndex(line, index - 1, nil) > 0
        else { return offset }
        return CTLineGetOffsetForStringIndex(line, index + 1, nil)
    }

    /// Where a line's text ends: before the line break that closes it.
    private static func visibleEnd(of range: CFRange, _ ns: NSString) -> Int {
        var end = range.location + range.length
        while end > range.location, [0x0A, 0x0D, 0x2028, 0x2029].contains(ns.character(at: end - 1)) { end -= 1 }
        return end
    }

    private static func glyphBox(of line: CTLine, at origin: CGPoint) -> CGRect {
        var ascent: CGFloat = 0
        var descent: CGFloat = 0
        let width = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, nil))
        return CGRect(x: origin.x, y: origin.y - ascent, width: width, height: ascent + descent)
    }

    /// A line with its half of the space to its neighbours, up to 4 pt, so the highlight of a paragraph has no gaps.
    private static func lineBox(_ i: Int, _ lines: [CTLine], _ origins: [CGPoint]) -> CGRect {
        let box = glyphBox(of: lines[i], at: origins[i])
        let above = i > 0 ? box.minY - glyphBox(of: lines[i - 1], at: origins[i - 1]).maxY : 4
        let below = i + 1 < lines.count ? glyphBox(of: lines[i + 1], at: origins[i + 1]).minY - box.maxY : 4
        let top = box.minY - min(max(above / 2, 0), 4)
        let bottom = box.maxY + min(max(below / 2, 0), 4)
        return CGRect(x: box.minX, y: top, width: box.width, height: bottom - top)
    }
}
