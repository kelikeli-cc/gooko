import Foundation

/// Closes the unfinished end of a streamed Markdown reply before it is parsed, the way it is heading: `**bo` shows as
/// bold `bo`, a lone `-` waits to become a list item, a half-typed fence waits for the rest of its line, a table header
/// gets its delimiter row early. Only the end is cut or appended, so every earlier block parses to the same text and
/// keeps its cached layout. The final, stored message is parsed as written.
///
/// The rules are those of remend (Streamdown, which the desktop app uses) and MarkdownView's streaming tail, written
/// anew; the shared cases are in `test/fixtures/markdown-streaming-tail.json`.
enum ChatStreamingTail {
    static func repair(_ markdown: String) -> String {
        guard !markdown.isEmpty else { return markdown }
        var lines = markdown.components(separatedBy: "\n")
        let last = lines[lines.count - 1]
        let fence = openFence(after: lines.dropLast())
        if let fence {
            // Inside code nothing is Markdown; only a closing fence still being typed waits.
            if isPartialClose(last, of: fence) { lines[lines.count - 1] = "" }
            return lines.joined(separator: "\n")
        }
        if fenceOpener(last) != nil {
            lines[lines.count - 1] = ""
            return lines.joined(separator: "\n")
        }
        if let delimiter = earlyDelimiter(lines) {
            if last.isEmpty || isPartialDelimiter(last) { lines.removeLast() }
            return lines.joined(separator: "\n") + "\n" + delimiter
        }
        guard !last.isEmpty else { return markdown }
        if isDanglingMarker(last, previous: lines.count > 1 ? lines[lines.count - 2] : nil) {
            lines[lines.count - 1] = ""
        } else {
            lines[lines.count - 1] = repairInline(last)
        }
        return lines.joined(separator: "\n")
    }

    // MARK: Fences

    private struct Fence {
        let char: Character
        let length: Int
    }

    /// A fence-opening line (up to three spaces in, or after a list marker): its character and length.
    private static func fenceOpener(_ line: String) -> Fence? {
        var rest = Substring(line)
        let indent = rest.prefix(while: { $0 == " " }).count
        guard indent <= 3 else { return nil }
        rest = rest.dropFirst(indent)
        if let marker = rest.first, "-*+".contains(marker), rest.dropFirst().first == " " {
            rest = rest.dropFirst(2).drop(while: { $0 == " " })
        }
        guard let char = rest.first, char == "`" || char == "~" else { return nil }
        let length = rest.prefix(while: { $0 == char }).count
        guard length >= 3 else { return nil }
        // A backtick fence's info string has no backticks (otherwise it is inline code).
        if char == "`", rest.dropFirst(length).contains("`") { return nil }
        return Fence(char: char, length: length)
    }

    private static func openFence(after lines: ArraySlice<String>) -> Fence? {
        var open: Fence?
        for line in lines {
            if let fence = open {
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                if trimmed.count >= fence.length, trimmed.allSatisfy({ $0 == fence.char }) { open = nil }
            } else {
                open = fenceOpener(line)
            }
        }
        return open
    }

    private static func isPartialClose(_ line: String, of fence: Fence) -> Bool {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        return !trimmed.isEmpty && trimmed.count < fence.length && trimmed.allSatisfy { $0 == fence.char }
    }

    // MARK: Tables

    private static func tableCells(_ line: String) -> Int? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("|"), trimmed.filter({ $0 == "|" }).count >= 2 else { return nil }
        var cells = trimmed.split(separator: "|", omittingEmptySubsequences: false)
        if cells.first?.trimmingCharacters(in: .whitespaces).isEmpty == true { cells.removeFirst() }
        if cells.last?.trimmingCharacters(in: .whitespaces).isEmpty == true { cells.removeLast() }
        return cells.isEmpty ? nil : cells.count
    }

    private static func isPartialDelimiter(_ line: String) -> Bool {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        return !trimmed.isEmpty && trimmed.allSatisfy { "|:- ".contains($0) }
    }

    /// A table header just written (its line finished, the delimiter row not yet, or only part of it): the delimiter row
    /// to show it as a table now. A header only starts a table at the top, after a blank line or after a heading.
    private static func earlyDelimiter(_ lines: [String]) -> String? {
        guard lines.count >= 2 else { return nil }
        let last = lines[lines.count - 1]
        guard last.isEmpty || isPartialDelimiter(last) else { return nil }
        let header = lines[lines.count - 2]
        guard let cells = tableCells(header) else { return nil }
        if lines.count >= 3 {
            let before = lines[lines.count - 3].trimmingCharacters(in: .whitespaces)
            guard before.isEmpty || before.hasPrefix("#") else { return nil }
        }
        return "|" + String(repeating: " --- |", count: cells)
    }

    // MARK: Block markers

    private static let orderedItem = try! NSRegularExpression(pattern: #"^\s*\d+[.)]\s"#)

    /// A last line that is only the start of a block: a list or task marker, a heading's hashes, a quote's `>`, a
    /// setext underline or a rule. Shown, it would flash as an empty item, a stray symbol or a heading of the line above.
    private static func isDanglingMarker(_ line: String, previous: String?) -> Bool {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return false }
        if trimmed.count == 1, "-*+>".contains(trimmed) { return true }
        if trimmed.allSatisfy({ $0 == "#" }), trimmed.count <= 6 { return true }
        if trimmed.allSatisfy({ $0 == ">" }) { return true }
        if trimmed.allSatisfy({ $0 == "=" }) || trimmed.allSatisfy({ $0 == "-" }) { return true }
        // A task marker still being typed: `- [`, `- [ ]`, `- [x]`.
        if let marker = trimmed.first, "-*+".contains(marker),
            trimmed.dropFirst().trimmingCharacters(in: .whitespaces).range(
                of: #"^\[[ xX]?\]?$"#, options: .regularExpression) != nil
        {
            return true
        }
        if trimmed.range(of: #"^\d+[.)]$"#, options: .regularExpression) != nil { return true }
        // A bare number is the next item of an ordered list only right under an item of one.
        if trimmed.range(of: #"^\d+$"#, options: .regularExpression) != nil, let previous {
            let range = NSRange(previous.startIndex..., in: previous)
            return orderedItem.firstMatch(in: previous, range: range) != nil
        }
        return false
    }

    // MARK: Inline

    /// The last line's inline syntax: unfinished pictures, links, tags and entities wait; emphasis, strikethrough and
    /// code spans opened on it close.
    static func repairInline(_ line: String) -> String {
        var text = line
        // A picture shows once its address is complete (a half address is never fetched).
        if let start = text.range(of: "![", options: .backwards), !text[start.upperBound...].contains(")") {
            text = String(text[..<start.lowerBound])
        }
        text = linkText(text)
        text = dropUnfinishedTag(text)
        var chars = Array(text)
        if chars.last == "\\" {
            let run = chars.reversed().prefix(while: { $0 == "\\" }).count
            if run % 2 == 1 { chars.removeLast() }
        }
        if chars.last == "[" { chars.removeLast() }
        return closeSpans(chars)
    }

    /// `[text](https://exa` shows its text until the address is complete (then it is a link), as on desktop.
    private static func linkText(_ text: String) -> String {
        guard let open = text.range(of: "](", options: .backwards),
            !text[open.upperBound...].contains(")"),
            let bracket = text[..<open.lowerBound].range(of: "[", options: .backwards),
            !text[bracket.upperBound..<open.lowerBound].contains("]")
        else { return text }
        return String(text[..<bracket.lowerBound]) + text[bracket.upperBound..<open.lowerBound]
    }

    /// `<di`, `</sp`, `<a href="ht`, `<https://exa`, `&amp` at the very end wait for the rest.
    private static func dropUnfinishedTag(_ text: String) -> String {
        if let lt = text.range(of: "<", options: .backwards), !text[lt.upperBound...].contains(">"),
            let next = text[lt.upperBound...].first, next.isLetter || next == "/" || next == "!"
        {
            return String(text[..<lt.lowerBound]).replacingOccurrences(
                of: #"\s+$"#, with: "", options: .regularExpression)
        }
        if let amp = text.range(of: #"(^|\s)&[A-Za-z#0-9]+$"#, options: .regularExpression) {
            return String(text[..<amp.lowerBound])
        }
        return text
    }

    private struct Opener {
        let char: Character
        var count: Int
        /// Where the run starts and ends in the line.
        let start: Int
        let end: Int
    }

    /// Closes emphasis (`*`, `_`), strikethrough (`~~`) and code spans left open on the line, innermost first. A marker
    /// with nothing after it yet (`Hello **`) is dropped instead of closed.
    private static func closeSpans(_ chars: [Character]) -> String {
        var stack: [Opener] = []
        var code: (length: Int, start: Int)?
        var index = 0
        // A list marker at the start of the line is not emphasis.
        let leading = chars.prefix(while: { $0 == " " }).count
        if leading < chars.count, "-*+".contains(chars[leading]), leading + 1 < chars.count, chars[leading + 1] == " " {
            index = leading + 2
        }
        while index < chars.count {
            let char = chars[index]
            if char == "`" {
                let run = chars[index...].prefix(while: { $0 == "`" }).count
                if let open = code {
                    if open.length == run { code = nil }
                } else {
                    code = (run, index)
                }
                index += run
                continue
            }
            if code != nil {
                index += 1
                continue
            }
            if char == "\\" {
                index += 2
                continue
            }
            guard char == "*" || char == "_" || char == "~" else {
                index += 1
                continue
            }
            let run = chars[index...].prefix(while: { $0 == char }).count
            let before: Character? = index > 0 ? chars[index - 1] : nil
            let after: Character? = index + run < chars.count ? chars[index + run] : nil
            defer { index += run }
            if char == "~", run != 2 { continue }
            // Between two word characters a marker is text: any letters for `_` (`snake_case`), Latin letters and
            // digits for `*` (`2*3`; between Chinese characters `**` is emphasis).
            func word(_ c: Character?) -> Bool {
                guard let c, c.isLetter || c.isNumber else { return false }
                return char == "_" || c.isASCII
            }
            if word(before), word(after) { continue }
            let canClose = before.map { !$0.isWhitespace } ?? false
            let canOpen = after.map { !$0.isWhitespace } ?? true
            if canClose, let top = stack.last, top.char == char {
                var remaining = run
                while remaining > 0, let open = stack.last, open.char == char {
                    let used = min(open.count, remaining)
                    remaining -= used
                    if open.count == used {
                        stack.removeLast()
                    } else {
                        stack[stack.count - 1].count -= used
                    }
                }
                continue
            }
            if canOpen {
                stack.append(Opener(char: char, count: min(run, 3), start: index, end: index + run))
            }
        }
        var out = chars
        var closers = ""
        if let open = code {
            // Nothing after the backticks yet: wait for the code.
            if open.start + open.length >= out.count {
                out.removeSubrange(open.start...)
            } else {
                closers += String(repeating: "`", count: open.length)
            }
        }
        // Markers at the very end with nothing after them wait; the rest close, innermost first.
        while let top = stack.last, top.end >= trimmedEnd(out) {
            out.removeSubrange(top.start..<min(top.end, out.count))
            stack.removeLast()
        }
        if closers.isEmpty, stack.isEmpty { return String(out[..<trimmedEnd(out)]) }
        for open in stack.reversed() { closers += String(repeating: open.char, count: open.count) }
        return String(out[..<trimmedEnd(out)]) + closers
    }

    private static func trimmedEnd(_ chars: [Character]) -> Int {
        var end = chars.count
        while end > 0, chars[end - 1].isWhitespace { end -= 1 }
        return end
    }
}
