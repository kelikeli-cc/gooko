import Foundation

public enum MarkdownContentPart: Sendable, Equatable, Identifiable {
    case text(id: Int, markdown: String)
    case image(id: Int, alt: String, source: String)

    public var id: Int {
        switch self {
        case .text(let id, _): id
        case .image(let id, _, _): id
        }
    }
}

/// Splits standalone Markdown image lines (`![alt](path)`) outside code fences so they render as interactive
/// `ChatImageView` cards (with `/v1/files/:id`, retry, and fullscreen pinch-to-zoom) while keeping surrounding prose intact.
public enum MarkdownImageSplitter {
    private static var standaloneImageRegex: Regex<(Substring, Substring, Substring)> {
        /^!\[([^\]]*)\]\((.+)\)$/
    }

    public static func split(_ markdown: String) -> [MarkdownContentPart] {
        guard markdown.contains("![") else {
            return [.text(id: 0, markdown: markdown)]
        }

        let lines = markdown.split(separator: "\n", omittingEmptySubsequences: false)
        var parts: [MarkdownContentPart] = []
        var buffer: [Substring] = []
        var fenceChar: Character?
        var fenceLen = 0
        var nextId = 0

        func flushBuffer() {
            let joined = buffer.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            buffer.removeAll(keepingCapacity: true)
            if !joined.isEmpty {
                parts.append(.text(id: nextId, markdown: joined))
                nextId += 1
            }
        }

        for line in lines {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if let activeFence = fenceChar {
                buffer.append(line)
                if trimmed.allSatisfy({ $0 == activeFence }) && trimmed.count >= fenceLen {
                    fenceChar = nil
                    fenceLen = 0
                }
                continue
            }

            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                let ch = trimmed.first!
                let count = trimmed.prefix(while: { $0 == ch }).count
                if count >= 3 {
                    fenceChar = ch
                    fenceLen = count
                }
                buffer.append(line)
                continue
            }

            if trimmed.hasPrefix("!["), trimmed.hasSuffix(")"),
                let match = trimmed.firstMatch(of: standaloneImageRegex),
                let source = parseTarget(String(match.output.2))
            {
                flushBuffer()
                parts.append(.image(id: nextId, alt: String(match.output.1), source: source))
                nextId += 1
            } else {
                buffer.append(line)
            }
        }

        flushBuffer()
        if parts.isEmpty {
            return [.text(id: 0, markdown: markdown)]
        }
        return parts
    }

    private static func parseTarget(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed.hasPrefix("<") {
            guard let closeIdx = trimmed.firstIndex(of: ">") else { return nil }
            let inner = String(trimmed[trimmed.index(after: trimmed.startIndex)..<closeIdx]).trimmingCharacters(
                in: .whitespacesAndNewlines)
            return inner.isEmpty ? nil : inner
        }
        // Strip optional Markdown image title: `path "title"` or `path 'title'`.
        if let quoteRange = trimmed.range(of: #" (?:"[^"]*"|'[^']*')$"#, options: .regularExpression) {
            let target = String(trimmed[..<quoteRange.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
            return target.isEmpty ? nil : target
        }
        return trimmed
    }
}
