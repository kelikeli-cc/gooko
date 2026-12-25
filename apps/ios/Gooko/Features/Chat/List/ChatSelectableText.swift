import UIKit

/// The text of one row that can be selected as one: the message itself, or one of its regions (a thought, a note). The
/// texts it is drawn from in reading order, one character apart, so a selection runs across paragraphs, code and table
/// cells. Made when a row is pressed, never while the list lays rows out.
@MainActor
final class ChatSelectableText {
    /// A code block or a table: its text scrolls sideways under a window of its own.
    struct Scroller: Hashable {
        enum Kind: Hashable { case code, table }
        let kind: Kind
        /// Which one of its kind in the row.
        let index: Int
    }

    struct Piece {
        let part: ChatPlainText.Part
        let layout: ChatTextLayout
        /// The layout's origin in the row, with its scroller at rest.
        let origin: CGPoint
        /// Where a press belongs to this piece (a cell's whole box, a code block with its header).
        let box: CGRect
        let scroller: Scroller?
        /// What shows of the scroller, in the row.
        let window: CGRect?
        /// Its first character in the whole text.
        let start: Int

        var length: Int { part.text.length }
        var end: Int { start + length }
    }

    /// The region these pieces are in (`ChatRowLayout.regions`); nil for the message itself.
    let region: Int?
    let pieces: [Piece]
    let length: Int
    /// Every character the pieces are drawn with, a line break between two: what says whether text changed.
    private(set) lazy var raw = pieces.map(\.part.text.string).joined(separator: "\n") as NSString
    /// How far each scroller is scrolled.
    var offsets: [Scroller: CGFloat] = [:]

    private init?(region: Int?, pieces: [Piece]) {
        guard let last = pieces.last else { return nil }
        self.region = region
        self.pieces = pieces
        length = last.end
    }

    /// The texts of a row, the message's own first.
    static func all(in layout: ChatRowLayout) -> [ChatSelectableText] {
        var grouped: [Int?: [Piece]] = [:]
        func add(
            _ text: ChatTextLayout, _ frame: CGRect, origin: CGPoint, box: CGRect, scroller: Scroller? = nil,
            window: CGRect? = nil, place: ChatPlainText.Part.Place = .block
        ) {
            guard text.role != .label else { return }
            let center = CGPoint(x: frame.midX, y: frame.midY)
            let region = layout.regions.firstIndex { $0.rect.contains(center) }
            let start = grouped[region]?.last.map { $0.end + 1 } ?? 0
            grouped[region, default: []].append(
                Piece(
                    part: .init(text: text.attributed, role: text.role, place: place), layout: text, origin: origin,
                    box: box, scroller: scroller, window: window, start: start))
        }
        var codes = 0
        var tables = 0
        for node in layout.nodes {
            switch node {
            case .text(let frame, let text): add(text, frame, origin: frame.origin, box: frame)
            case .code(let frame, let code):
                let top = code.headerHeight + 0.5
                let window = CGRect(x: frame.minX, y: frame.minY + top, width: frame.width, height: frame.height - top)
                add(
                    code.text, frame,
                    origin: CGPoint(x: window.minX + ChatCodeNode.padding, y: window.minY + ChatCodeNode.padding),
                    box: frame, scroller: Scroller(kind: .code, index: codes), window: window)
                codes += 1
            case .table(let frame, let table):
                let pad = ChatTableNode.cellPadding
                var y = frame.minY
                for (row, height) in table.rowHeights.enumerated() {
                    var x = frame.minX
                    for (column, width) in table.columnWidths.enumerated() {
                        let box = CGRect(x: x, y: y, width: width, height: height)
                        add(
                            table.cells[row][column], frame,
                            origin: CGPoint(x: x + pad.width, y: y + pad.height), box: box,
                            scroller: Scroller(kind: .table, index: tables), window: frame,
                            place: .cell(table: tables, row: row))
                        x += width
                    }
                    y += height
                }
                tables += 1
            default: break
            }
        }
        return grouped.keys.sorted { ($0 ?? -1) < ($1 ?? -1) }.compactMap {
            ChatSelectableText(region: $0, pieces: grouped[$0] ?? [])
        }
    }

    // MARK: Pressing

    private func shift(_ piece: Piece) -> CGFloat { piece.scroller.flatMap { offsets[$0] } ?? 0 }

    private func origin(of piece: Piece) -> CGPoint {
        CGPoint(x: piece.origin.x - shift(piece), y: piece.origin.y)
    }

    /// The box of a piece as it shows now: moved with its scroller, cut to what shows of it.
    private func shownBox(of piece: Piece) -> CGRect {
        let box = piece.scroller?.kind == .table ? piece.box.offsetBy(dx: -shift(piece), dy: 0) : piece.box
        return piece.window.map { piece.scroller?.kind == .table ? box.intersection($0) : box } ?? box
    }

    private func piece(near point: CGPoint) -> Piece {
        var best = pieces[0]
        var least = (CGFloat.greatestFiniteMagnitude, CGFloat.greatestFiniteMagnitude)
        for piece in pieces {
            let box = shownBox(of: piece)
            guard !box.isNull else { continue }
            let away = (
                max(box.minY - point.y, point.y - box.maxY, 0), max(box.minX - point.x, point.x - box.maxX, 0)
            )
            if away < least { (best, least) = (piece, away) }
        }
        return best
    }

    /// The caret position nearest to a point of the row.
    func index(at point: CGPoint) -> Int {
        let piece = piece(near: point)
        let origin = origin(of: piece)
        return piece.start + piece.layout.selectionIndex(at: CGPoint(x: point.x - origin.x, y: point.y - origin.y))
    }

    /// The part of the text a press on `point` means: a paragraph, one list item without its marker, a heading, a whole
    /// code block, one cell of a table. Nil when there is only blank text.
    func block(at point: CGPoint) -> NSRange? {
        let piece = piece(near: point)
        if piece.scroller?.kind == .code { return piece.length > 0 ? NSRange(piece.start..<piece.end) : nil }
        if case .cell = piece.part.place, piece.length > 0 { return NSRange(piece.start..<piece.end) }
        // A line without words (an empty cell, a blank line the person typed) means the nearest one with some.
        let blocks = pieces.filter { $0.scroller?.kind != .code }.flatMap(paragraphs)
        let origin = origin(of: piece)
        let local = CGPoint(x: point.x - origin.x, y: point.y - origin.y)
        let pressed = piece.start + piece.layout.selectionIndex(at: local)
        if let hit = blocks.first(where: { $0.whole.contains(pressed) || NSMaxRange($0.whole) == pressed }) {
            return hit.words
        }
        return blocks.min { away(from: point, $0.words) < away(from: point, $1.words) }?.words
    }

    private func away(from point: CGPoint, _ range: NSRange) -> CGFloat {
        rects(range).map { max($0.minY - point.y, point.y - $0.maxY, 0) }.min() ?? .greatestFiniteMagnitude
    }

    /// The paragraphs of a piece that have words: with their list marker (`whole`), and what is selected of them.
    private func paragraphs(of piece: Piece) -> [(whole: NSRange, words: NSRange)] {
        let text = piece.part.text
        let ns = text.string as NSString
        var out: [(whole: NSRange, words: NSRange)] = []
        var at = 0
        while at < ns.length {
            let line = ns.paragraphRange(for: NSRange(location: at, length: 0))
            at = NSMaxRange(line)
            var start = line.location
            var end = NSMaxRange(line)
            var marker = NSRange()
            if text.attribute(
                .gookoListMarker, at: start, longestEffectiveRange: &marker, in: NSRange(location: 0, length: ns.length)
            ) != nil {
                start = NSMaxRange(marker)
            }
            let blank = CharacterSet.whitespacesAndNewlines
            while end > start, Unicode.Scalar(ns.character(at: end - 1)).map(blank.contains) == true { end -= 1 }
            guard end > start else { continue }
            out.append(
                (
                    NSRange(location: piece.start + line.location, length: end - line.location),
                    NSRange(location: piece.start + start, length: end - start)
                ))
        }
        return out
    }

    // MARK: Ranges

    private func parts(of range: NSRange) -> [(piece: Piece, local: NSRange)] {
        pieces.compactMap { piece in
            let from = max(range.location, piece.start)
            let to = min(NSMaxRange(range), piece.end)
            guard to >= from else { return nil }
            return (piece, NSRange(location: from - piece.start, length: to - from))
        }
    }

    /// The text of a range as it is copied.
    func text(in range: NSRange) -> String {
        ChatPlainText.join(parts(of: range).map { piece, taken in (piece.part, taken) })
    }

    var wholeText: String { text(in: NSRange(location: 0, length: length)) }

    /// The highlight of a range in the row, cut to what shows of a code block or a table.
    func rects(_ range: NSRange) -> [CGRect] {
        parts(of: range).flatMap { piece, local -> [CGRect] in
            let origin = origin(of: piece)
            return piece.layout.selectionRects(local).compactMap { rect in
                let moved = rect.offsetBy(dx: origin.x, dy: origin.y)
                guard let window = piece.window else { return moved.width > 0.5 ? moved : nil }
                let cut = moved.intersection(window)
                return cut.isNull || cut.width <= 0.5 ? nil : cut
            }
        }
    }

    /// Around everything of a range that shows; null when nothing does.
    func frame(of range: NSRange) -> CGRect { rects(range).reduce(.null) { $0.union($1) } }

    /// The code block, with its header, that a range lies in.
    func codeBlock(of range: NSRange) -> CGRect? {
        pieces.first { $0.scroller?.kind == .code && $0.start <= range.location && NSMaxRange(range) <= $0.end }?.box
    }

    /// The caret at an index; `upstream`: closing a range rather than opening one. Held at the edge of a code block or a
    /// table it has scrolled out of.
    func caret(at index: Int, upstream: Bool = false) -> CGRect {
        let piece = pieces.last { $0.start <= index } ?? pieces[0]
        let origin = origin(of: piece)
        var caret = piece.layout.selectionCaret(at: index - piece.start, upstream: upstream)
            .offsetBy(dx: origin.x, dy: origin.y)
        // An empty cell has no line to take the height from.
        if caret.height == 0 { caret.size = CGSize(width: 2, height: piece.box.maxY - origin.y * 2 + piece.box.minY) }
        if let window = piece.window { caret.origin.x = min(max(caret.minX, window.minX), window.maxX - caret.width) }
        return caret
    }

    /// `index` moved by whole characters.
    func index(_ index: Int, movedBy characters: Int) -> Int {
        var at = index
        for _ in 0..<abs(characters) {
            if characters > 0 {
                guard at < raw.length else { break }
                at = NSMaxRange(raw.rangeOfComposedCharacterSequence(at: at))
            } else {
                guard at > 0 else { break }
                at = raw.rangeOfComposedCharacterSequence(at: at - 1).location
            }
        }
        return at
    }

    // MARK: Changes

    /// Where `range` of an earlier text of the same row is now: in the same place, or the only other place with the very
    /// same words. Nil when those words themselves changed.
    static func follow(_ range: NSRange, of old: ChatSelectableText, in texts: [ChatSelectableText])
        -> (text: ChatSelectableText, range: NSRange)?
    {
        guard NSMaxRange(range) <= old.raw.length else { return nil }
        let words = old.raw.substring(with: range)
        let same = texts.first { ($0.region == nil) == (old.region == nil) && $0.region == old.region }
        if let same, NSMaxRange(range) <= same.raw.length, same.raw.substring(with: range) == words {
            return (same, range)
        }
        let found = texts.filter { ($0.region == nil) == (old.region == nil) }.flatMap { text in
            let first = text.raw.range(of: words, options: .literal)
            guard first.location != NSNotFound else { return [(ChatSelectableText, NSRange)]() }
            let last = text.raw.range(of: words, options: [.literal, .backwards])
            return first == last ? [(text, first)] : [(text, first), (text, last)]
        }
        return found.count == 1 ? found[0] : nil
    }
}
