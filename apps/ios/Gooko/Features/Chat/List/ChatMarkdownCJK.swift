import Foundation

/// Chinese next to Markdown marks, made to read as on desktop (`apps/desktop/src/markdownCjk.ts`, `markdownBreaks.ts`).
///
/// - CommonMark takes `**` as bold only beside a space or between letters, so `读**《算法之美》**里` (a mark between a
///   Chinese letter and a book title mark) stays as written. A stand-in space goes beside such a mark before parsing
///   and comes out again after it: `*`, `**`, `***` and `~~`, only where the punctuation or the letter beside it is CJK.
/// - A single `~` is text (`25~30，31~35`, `~/Code`): the parser would take two of them as one strike.
/// - A bare URL wrapped in emphasis (`**https://a.com/**，然后`) runs on past the closing mark; `<URL>` ends it.
extension ChatMarkdown {
    /// U+2006 SIX-PER-EM SPACE: whitespace to CommonMark, and not something the models write.
    static let cjkSentinel: Character = "\u{2006}"

    private static let bareURLBeforeMark = try! NSRegularExpression(
        pattern: #"(^|[^\w*_~])(\*{1,3}|_{1,3}|~{1,2})(https?://[^\s<>`*_~（）]+)\2(?=[\s\p{P}\p{Script=Han}]|$)"#
    )
    private static let codeSpan = try! NSRegularExpression(pattern: #"(`+)[\s\S]*?\1"#)

    static func cjkFriendlyEmphasis(_ markdown: String) -> String {
        guard markdown.contains(where: { $0 == "*" || $0 == "~" }) else { return markdown }
        var fence: String?
        let lines = markdown.split(separator: "\n", omittingEmptySubsequences: false).map { line -> String in
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if let open = fence {
                if trimmed.hasPrefix(open) { fence = nil }
                return String(line)
            }
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                fence = String(trimmed.prefix(3))
                return String(line)
            }
            guard line.contains(where: { $0 == "*" || $0 == "~" }) else { return String(line) }
            return emphasisLine(Array(closeAutolinkEmphasis(String(line))))
        }
        return lines.joined(separator: "\n")
    }

    /// `**https://a.com/**` → `**<https://a.com/>**`, outside code spans.
    private static func closeAutolinkEmphasis(_ line: String) -> String {
        guard line.contains("://") else { return line }
        let ns = line as NSString
        var out = ""
        var last = 0
        func rewrite(_ part: String) -> String {
            bareURLBeforeMark.stringByReplacingMatches(
                in: part, range: NSRange(location: 0, length: (part as NSString).length), withTemplate: "$1$2<$3>$2")
        }
        for span in codeSpan.matches(in: line, range: NSRange(location: 0, length: ns.length)) {
            out +=
                rewrite(ns.substring(with: NSRange(location: last, length: span.range.location - last)))
                + ns.substring(with: span.range)
            last = span.range.location + span.range.length
        }
        return out + rewrite(ns.substring(from: last))
    }

    private static func isCJK(_ c: Character?) -> Bool {
        guard let scalar = c?.unicodeScalars.first?.value else { return false }
        switch scalar {
        case 0x1100...0x11FF, 0x2E80...0x2FFF, 0x3000...0x303F, 0x3040...0x30FF, 0x3100...0x31FF, 0x3400...0x4DBF,
            0x4E00...0x9FFF, 0xAC00...0xD7AF, 0xF900...0xFAFF, 0xFE30...0xFE4F, 0xFF00...0xFFEF, 0x2018...0x201F,
            0x2026, 0x2014, 0x00B7, 0x20000...0x3FFFF:
            return true
        default:
            return false
        }
    }

    /// One line, outside code spans: emphasis runs open and close in turn per kind of run.
    private static func emphasisLine(_ chars: [Character]) -> String {
        func isSpace(_ c: Character?) -> Bool { c == nil || c!.isWhitespace }
        func isPunct(_ c: Character?) -> Bool { c.map { $0.isPunctuation || $0.isSymbol } ?? false }
        func isLetter(_ c: Character?) -> Bool { !isSpace(c) && !isPunct(c) }
        func run(at i: Int, of mark: Character) -> Int {
            var j = i
            while j < chars.count, chars[j] == mark { j += 1 }
            return j - i
        }
        /// Inside a URL or `<…>` autolink: from the last space before `i`, the word holds `://` or starts with `www.`.
        func inURL(_ i: Int) -> Bool {
            var start = i
            while start > 0, !chars[start - 1].isWhitespace { start -= 1 }
            let word = String(chars[start..<i])
            return word.contains("://") || word.hasPrefix("www.") || word.hasPrefix("<")
        }

        var out = ""
        var open: [String: Bool] = [:]
        var i = 0
        while i < chars.count {
            let c = chars[i]
            if c == "\\", i + 1 < chars.count {
                out.append(c)
                out.append(chars[i + 1])
                i += 2
                continue
            }
            if c == "`" {
                let ticks = run(at: i, of: "`")
                // A code span runs to the next run of as many backticks; without one the backticks are text.
                var end: Int?
                var j = i + ticks
                while j < chars.count {
                    if chars[j] == "`" {
                        let other = run(at: j, of: "`")
                        if other == ticks { end = j + other; break }
                        j += other
                    } else {
                        j += 1
                    }
                }
                let stop = end ?? i + ticks
                out.append(contentsOf: chars[i..<stop])
                i = stop
                continue
            }
            guard c == "*" || c == "~" else {
                out.append(c)
                i += 1
                continue
            }
            let count = run(at: i, of: c)
            let marks = String(repeating: c, count: count)
            if c == "~", count == 1 {
                out += inURL(i) ? "~" : "\\~"
                i += 1
                continue
            }
            if (c == "*" && count > 3) || (c == "~" && count != 2) {
                out += marks
                i += count
                continue
            }
            let before: Character? = i > 0 ? chars[i - 1] : nil
            let after: Character? = i + count < chars.count ? chars[i + count] : nil
            let cjkSide = isCJK(before) || isCJK(after)
            if open[marks] != true {
                // Not before a space. Without a closing run yet it is spaced too: the same rule as desktop.
                if !isSpace(after) {
                    if isPunct(after), isLetter(before), cjkSide { out.append(cjkSentinel) }
                    open[marks] = true
                }
                out += marks
            } else {
                out += marks
                if isPunct(before), isLetter(after), cjkSide { out.append(cjkSentinel) }
                open[marks] = false
            }
            i += count
        }
        return out
    }

    /// The parsed text without the stand-in spaces `cjkFriendlyEmphasis` put in (single O(N) backward pass).
    static func removingCJKSentinels(_ text: AttributedString) -> AttributedString {
        guard text.characters.contains(cjkSentinel) else { return text }
        var text = text
        var cursor = text.characters.endIndex
        while cursor > text.characters.startIndex {
            let prev = text.characters.index(before: cursor)
            if text.characters[prev] == cjkSentinel {
                text.characters.remove(at: prev)
            }
            cursor = prev
        }
        return text
    }
}
