import UIKit

/// Text of a message as it reads, for the clipboard: no Markdown marks, list markers and line breaks kept, code
/// character for character.
enum ChatPlainText {
    /// A piece of a message in reading order: a run of prose, a code block, one cell of a table.
    struct Part {
        enum Place: Equatable {
            case block
            case cell(table: Int, row: Int)
        }

        let text: NSAttributedString
        let role: ChatTextLayout.Role
        var place: Place = .block
    }

    /// Between two parts: a tab from cell to cell, a new line from row to row, a blank line otherwise.
    static func separator(_ a: Part, _ b: Part) -> String {
        guard case .cell(let table, let row) = a.place, case .cell(let nextTable, let nextRow) = b.place,
            table == nextTable
        else { return "\n\n" }
        return row == nextRow ? "\t" : "\n"
    }

    /// `ranges`: what is taken of each part, in order. Parts at either end that give nothing leave no separator behind;
    /// a table's empty cells do, or its columns would shift.
    static func join(_ taken: [(part: Part, range: NSRange)]) -> String {
        var pieces = taken.map { (part: $0.part, text: text(of: $0.part, in: $0.range)) }
        func isNothing(_ piece: (part: Part, text: String)?) -> Bool {
            guard let piece, piece.text.isEmpty else { return false }
            return piece.part.place == .block || piece.part.text.length > 0
        }
        while isNothing(pieces.first) { pieces.removeFirst() }
        while isNothing(pieces.last) { pieces.removeLast() }
        var out = ""
        for (i, piece) in pieces.enumerated() {
            if i > 0 { out += separator(pieces[i - 1].part, piece.part) }
            out += piece.text
        }
        return out
    }

    static func text(of part: Part, in range: NSRange) -> String {
        guard range.length > 0 else { return "" }
        guard part.role == .prose else { return shown(part.text, in: range) }
        // Paragraphs are set apart on screen by their spacing: a blank line between them, none between list items.
        let ns = part.text.string as NSString
        var out = ""
        var wasList: Bool?
        var at = range.location
        while at < NSMaxRange(range) {
            let line = ns.paragraphRange(for: NSRange(location: at, length: 0))
            let next = min(NSMaxRange(line), NSMaxRange(range))
            var end = next
            while end > at, ns.character(at: end - 1) == 0x0A { end -= 1 }
            // It starts at the end of a paragraph: with the next one.
            if end == at, out.isEmpty {
                at = next
                continue
            }
            let depth = part.text.attribute(.gookoList, at: at, effectiveRange: nil) as? Int
            if let wasList { out += wasList && depth != nil ? "\n" : "\n\n" }
            let marked = part.text.attribute(.gookoListMarker, at: at, effectiveRange: nil) != nil
            if marked, let depth, depth > 1 { out += String(repeating: "  ", count: depth - 1) }
            out += shown(part.text, in: NSRange(location: at, length: end - at))
            wasList = depth != nil
            at = next
        }
        // A selection that ends with a paragraph's line break takes the break along, not a blank line.
        return out
    }

    /// The characters of a range as seen: without the marks, joiners and padding the layout put in, with the `@` its
    /// avatar stands for in a mention.
    private static func shown(_ text: NSAttributedString, in range: NSRange) -> String {
        let ns = text.string as NSString
        let out = NSMutableString()
        text.enumerateAttributes(in: range) { attributes, run, _ in
            var words = ns.substring(with: run)
            if attributes[.gookoMention] != nil { words = words.replacingOccurrences(of: "\u{FFFC}", with: "@") }
            if attributes[.link] != nil {
                for mark in ["\u{FFFC}", "\u{2060}", "\u{200B}"] {
                    words = words.replacingOccurrences(of: mark, with: "")
                }
            }
            if attributes[.gookoListMarker] != nil { words = words.replacingOccurrences(of: "\t", with: " ") }
            if attributes[.gookoPill] != nil {
                // Only the padding at the two ends of the code (`ChatMarkdown.inline`).
                var span = NSRange()
                let whole = NSRange(location: 0, length: text.length)
                text.attribute(.gookoPill, at: run.location, longestEffectiveRange: &span, in: whole)
                if run.location == span.location, words.hasPrefix("\u{202F}") { words.removeFirst() }
                if NSMaxRange(run) == NSMaxRange(span), words.hasSuffix("\u{202F}") { words.removeLast() }
            }
            out.append(words)
        }
        return (out as String).replacingOccurrences(of: "\u{2028}", with: "\n")
    }

    /// Markdown as it reads once rendered; a picture by its description.
    @MainActor
    static func render(_ markdown: String) -> String {
        let palette = ChatPalette.resolve(.current)
        let style = ChatMarkdown.Style(
            textColor: palette.label, secondaryColor: palette.secondaryLabel, linkColor: palette.link, palette: palette)
        var parts: [Part] = []
        for (index, block) in ChatMarkdown.blocks(markdown, style: style).enumerated() {
            switch block {
            case .text(let text): parts.append(Part(text: text, role: .prose))
            case .code(_, let code): parts.append(Part(text: NSAttributedString(string: code), role: .asWritten))
            case .table(let rows):
                let columns = rows.map(\.count).max() ?? 0
                for (row, cells) in rows.enumerated() {
                    // Empty cells at a row's end are not in it.
                    let padded = cells + Array(repeating: NSAttributedString(), count: columns - cells.count)
                    parts += padded.map { Part(text: $0, role: .prose, place: .cell(table: index, row: row)) }
                }
            case .image(let alt, _):
                if !alt.isEmpty { parts.append(Part(text: NSAttributedString(string: alt), role: .asWritten)) }
            case .rule, .imageStrip: break
            }
        }
        return join(parts.map { ($0, NSRange(location: 0, length: $0.text.length)) })
    }
}

extension ChatRow {
    /// The Markdown of a reply as it was written.
    var markdownText: String? {
        guard case .assistant(let segments, _, _, let files, _, _, _, _) = kind else { return nil }
        let texts = segments.compactMap { segment -> String? in
            if case .text(_, let markdown) = segment { return GookoURI.humanize(markdown, files: files) }
            return nil
        }
        // Folded turns without trailing `.text` keep intermediate `.narration` steps copyable.
        let narrations = segments.flatMap { segment -> [String] in
            guard case .process(_, let steps) = segment else { return [] }
            return steps.compactMap {
                if case .narration(_, let text) = $0 { GookoURI.humanize(text, files: files) } else { nil }
            }
        }
        let joined = (texts.isEmpty ? narrations : texts).joined(separator: "\n\n")
        return joined.isEmpty ? nil : joined
    }

    /// The whole message as it reads, for "Copy all": rendered where the list renders Markdown, the person's own words
    /// as written. A picture alone has no words: its Markdown.
    @MainActor
    var readableText: String? {
        let rendered: String? =
            switch kind {
            case .user, .thinking: nil
            case .assistant: markdownText.map(ChatPlainText.render)
            case .notice, .trigger, .runResultCards, .compaction, .routineResult: copyableText.map(ChatPlainText.render)
            }
        return rendered.flatMap { $0.isEmpty ? nil : $0 } ?? copyableText
    }
}
