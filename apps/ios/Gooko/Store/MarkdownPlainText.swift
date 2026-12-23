import Foundation

/// Single-source Markdown stripper shared by offline local search (`HistoryCacheStore`)
/// and conversation list previews (`HomeShellView`).
public enum MarkdownPlainText {
    private static let regexes: [(regex: NSRegularExpression, template: String)] = {
        let specs: [(String, NSRegularExpression.Options, String)] = [
            (#"<!--gooko:[\s\S]*?(?:-->|$)"#, [], ""),
            (#"<br\s*/?>"#, [.caseInsensitive], " "),
            (#"!\[([^\[\]\n]*)\]\((?:[^()\s\n]|\([^()\s\n]*\))*\)"#, [], "$1"),
            (#"\[([^\[\]\n]*)\]\((?:[^()\s\n]|\([^()\s\n]*\))*\)"#, [], "$1"),
            // Truncated link/image at the end of a preview string
            (#"!\[([^\[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*(?:\([^()\n]*)?$"#, [], "$1"),
            (#"\[([^\[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*(?:\([^()\n]*)?$"#, [], "$1"),
            (#"(?:^|\n)[ \t]*(?:`{3,}|~{3,})[^\n]*(?=\n|$)"#, [], "\n"),
            (#"(?:^|\n)[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*(?=\n|$)"#, [], "\n"),
            (#"(?:^|\n)[ \t]*(?:>[ \t]*)*(?:#{1,6}[ \t]+|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|>[ \t]*)"#, [], "\n"),
            (#"(^|\s)#{1,6}[ \t]+"#, [], "$1"),
            (#"(\*\*|~~)([^\n]*?)\1"#, [], "$2"),
            (#"(^|[^\w`])__([^\n`]+?)__(?=[^\w`]|$)"#, [], "$1$2"),
            (#"`([^`\n]+)`"#, [], "$1"),
        ]
        return specs.compactMap { pattern, options, template in
            (try? NSRegularExpression(pattern: pattern, options: options)).map { ($0, template) }
        }
    }()

    /// Strips hidden Gooko HTML comments and Markdown syntax into single-line plain text.
    public static func strip(_ raw: String, maxChars: Int = 16_384) -> String {
        var cleaned = raw.count > maxChars ? String(raw.prefix(maxChars)) : raw
        for (regex, template) in regexes {
            let range = NSRange(cleaned.startIndex..<cleaned.endIndex, in: cleaned)
            cleaned = regex.stringByReplacingMatches(in: cleaned, options: [], range: range, withTemplate: template)
        }
        return cleaned.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// The same, with the line breaks kept and code blocks as written.
    public static func lines(_ raw: String) -> String {
        var fence: String?
        var out: [String] = []
        for line in raw.prefix(16_384).split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if let open = fence {
                if trimmed.hasPrefix(open) { fence = nil } else { out.append(String(line)) }
            } else if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                fence = String(trimmed.prefix(3))
            } else {
                out.append(strip(String(line)))
            }
        }
        return out.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
