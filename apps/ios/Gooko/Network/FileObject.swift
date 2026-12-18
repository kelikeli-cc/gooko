import CoreGraphics
import Foundation

/// Unified content-addressed file metadata (`FileObject` in `src/protocol.ts`, Protocol v12).
public struct FileObject: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let id: String
    public let name: String
    public let mediaType: String
    public let size: Int
    public let width: Int?
    public let height: Int?
    public let durationMs: Int?
    public let frames: [Int]?
    public let sourcePath: String?
    public let line: Int?

    public init(
        id: String,
        name: String,
        mediaType: String,
        size: Int,
        width: Int? = nil,
        height: Int? = nil,
        durationMs: Int? = nil,
        frames: [Int]? = nil,
        sourcePath: String? = nil,
        line: Int? = nil
    ) {
        self.id = id
        self.name = name
        self.mediaType = mediaType
        self.size = size
        self.width = width
        self.height = height
        self.durationMs = durationMs
        self.frames = frames
        self.sourcePath = sourcePath
        self.line = line
    }

    private var normalizedMime: String {
        mediaType.split(separator: ";").first?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    }

    public var isVideo: Bool { normalizedMime.hasPrefix("video/") }
    public var isSvg: Bool { normalizedMime == "image/svg+xml" }
    public var isImage: Bool { normalizedMime.hasPrefix("image/") }
    /// Bitmap images safe for inline `ChatImageNode` rendering (user-uploaded SVG routes to a file chip).
    public var isRenderableInlineImage: Bool { isImage && !isSvg }

    public var aspectRatio: CGFloat? {
        guard let width, let height, width > 0, height > 0 else { return nil }
        return CGFloat(width) / CGFloat(height)
    }

    public var inputSpec: FileInputSpec {
        FileInputSpec(id: id, name: name)
    }
}

/// Client-to-server file reference sent on `command`, `save_draft`, `update_queue`, and `create_session`.
public struct FileInputSpec: Codable, Sendable, Equatable, Hashable {
    public let id: String
    public let name: String?

    public init(id: String, name: String? = nil) {
        self.id = id
        self.name = name
    }
}

/// Tool-result image/file with provenance (`inline` vs `path`) for cross-entry dedup.
public struct ToolFileItem: Codable, Sendable, Equatable, Hashable {
    public let file: FileObject
    public let source: String

    public init(file: FileObject, source: String) {
        self.file = file
        self.source = source
    }

    public var isInline: Bool { source == "inline" }
}

/// Parsed `gooko://` resource URI (`files`, `fs`, `pending`, or trapped `unknown`).
public enum GookoURI: Sendable, Equatable {
    case file(id: String, line: Int?, lineEnd: Int?)
    case fs(path: String, kind: String?, line: Int?, lineEnd: Int?)
    case pending(kind: String, name: String)
    case unknown(raw: String)

    public static func isValidFileId(_ id: String) -> Bool {
        id.count == 64 && id.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }
    }

    private static let lineFragmentRegex = try? NSRegularExpression(
        pattern: #"^L?(\d+)(?:-L?(\d+))?$"#, options: [.caseInsensitive])

    /// `L10`, `L10-L20`, `L10-20` or `10`, as the desktop app reads it (`LINE_FRAGMENT_RE`).
    private static func parseLineFragment(_ fragment: String?) -> (Int?, Int?) {
        guard let fragment, !fragment.isEmpty, let regex = lineFragmentRegex else { return (nil, nil) }
        let ns = fragment as NSString
        guard let m = regex.firstMatch(in: fragment, range: NSRange(location: 0, length: ns.length)) else {
            return (nil, nil)
        }
        guard let start = Int(ns.substring(with: m.range(at: 1))), start > 0 else { return (nil, nil) }
        if m.range(at: 2).location != NSNotFound, let end = Int(ns.substring(with: m.range(at: 2))), end >= start {
            return (start, end)
        }
        return (start, nil)
    }

    /// Parses any `gooko:` URI (case-insensitive); returns `nil` for non-`gooko:` URLs.
    public static func parse(_ raw: String) -> GookoURI? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.lowercased().hasPrefix("gooko:") else { return nil }
        guard let comps = URLComponents(string: trimmed), let host = comps.host?.lowercased() else {
            return .unknown(raw: trimmed)
        }
        let (line, lineEnd) = parseLineFragment(comps.fragment)
        switch host {
        case "files":
            let id = comps.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
            guard isValidFileId(id) else { return .unknown(raw: trimmed) }
            return .file(id: id, line: line, lineEnd: lineEnd)
        case "fs":
            guard let targetPath = comps.queryItems?.first(where: { $0.name == "path" })?.value, !targetPath.isEmpty
            else {
                return .unknown(raw: trimmed)
            }
            let kind = comps.queryItems?.first(where: { $0.name == "kind" })?.value
            let cleanKind = (kind == "dir" || kind == "file") ? kind : nil
            return .fs(path: targetPath, kind: cleanKind, line: line, lineEnd: lineEnd)
        case "pending":
            let rawKind = comps.queryItems?.first(where: { $0.name == "kind" })?.value
            let kind = rawKind == "img" ? "img" : "link"
            let name = comps.queryItems?.first(where: { $0.name == "name" })?.value ?? ""
            return .pending(kind: kind, name: name)
        default:
            return .unknown(raw: trimmed)
        }
    }

    // The same patterns as the desktop app's `humanizeGookoUris` (apps/desktop/src/files/resolver.ts).
    private static let fileURIRegex = try? NSRegularExpression(
        pattern: #"gooko://files/([0-9a-f]{64})(#L?\d+(?:-L?\d+)?)?"#,
        options: [.caseInsensitive]
    )
    private static let fsURIRegex = try? NSRegularExpression(
        pattern: #"gooko://fs/?\?([^\s)>\]"']+)"#,
        options: [.caseInsensitive]
    )

    /// Rewrites `gooko://files/<id>` and `gooko://fs?path=...` back to readable paths/names for clipboard copy, the
    /// way the desktop app does: code (fenced blocks, code spans) stays as written, and a path with spaces or
    /// parentheses inside a Markdown link destination is wrapped in `<...>` so the link stays valid.
    public static func humanize(_ markdown: String, files: [String: FileObject]? = nil) -> String {
        guard markdown.range(of: "gooko://", options: .caseInsensitive) != nil else { return markdown }
        var open: String?
        return markdown.components(separatedBy: "\n").map { line in
            let inside = open != nil
            open = nextFence(open, line)
            return inside || open != nil ? line : humanizeOutsideCodeSpans(line, files: files)
        }.joined(separator: "\n")
    }

    /// The fence open after `line` (its marker), or nil outside code: `src/shared/markdown-fences.ts` `nextFence`.
    static func nextFence(_ open: String?, _ line: String) -> String? {
        if let open, let mark = open.first {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.count >= open.count && trimmed.allSatisfy({ $0 == mark }) ? nil : open
        }
        let body = line.drop(while: { $0.isWhitespace })
        guard let mark = body.first, mark == "`" || mark == "~" else { return nil }
        let marker = body.prefix(while: { $0 == mark })
        guard marker.count >= 3 else { return nil }
        if mark == "`" && body.dropFirst(marker.count).contains("`") { return nil }
        return String(marker)
    }

    private static func humanizeOutsideCodeSpans(_ line: String, files: [String: FileObject]?) -> String {
        guard line.range(of: "gooko://", options: .caseInsensitive) != nil else { return line }
        guard line.contains("`") else { return humanizeSegment(line, files: files) }
        let chars = Array(line)
        var out = ""
        var i = 0
        var plainStart = 0
        while i < chars.count {
            guard chars[i] == "`" else {
                i += 1
                continue
            }
            var ticks = 1
            while i + ticks < chars.count && chars[i + ticks] == "`" { ticks += 1 }
            guard let close = backtickRun(in: chars, length: ticks, from: i + ticks) else {
                i += ticks
                continue
            }
            out += humanizeSegment(String(chars[plainStart..<i]), files: files)
            out += String(chars[i..<(close + ticks)])
            i = close + ticks
            plainStart = i
        }
        if plainStart < chars.count { out += humanizeSegment(String(chars[plainStart...]), files: files) }
        return out
    }

    /// Where `length` backticks in a row start at or after `from` (the next code span delimiter), if anywhere.
    private static func backtickRun(in chars: [Character], length: Int, from: Int) -> Int? {
        var j = from
        while j + length <= chars.count {
            if chars[j..<(j + length)].allSatisfy({ $0 == "`" }) { return j }
            j += 1
        }
        return nil
    }

    private static func humanizeSegment(_ segment: String, files: [String: FileObject]?) -> String {
        let afterFiles = replacingMatches(of: fileURIRegex, in: segment) { m, source in
            let id = source.substring(with: m.range(at: 1)).lowercased()
            guard let file = files?[id] else { return nil }
            let fragment = m.range(at: 2).location != NSNotFound ? source.substring(with: m.range(at: 2)) : ""
            let label = file.sourcePath?.isEmpty == false ? file.sourcePath! : file.name
            return humanizedTarget(label + fragment, source: source, at: m.range.location)
        }
        return replacingMatches(of: fsURIRegex, in: afterFiles) { m, source in
            let queryAndHash = source.substring(with: m.range(at: 1))
            let hashStart = queryAndHash.firstIndex(of: "#")
            let query = hashStart.map { String(queryAndHash[..<$0]) } ?? queryAndHash
            let hash = hashStart.map { String(queryAndHash[$0...]) } ?? ""
            guard let path = queryValue("path", in: query), !path.isEmpty else { return nil }
            return humanizedTarget(path + hash, source: source, at: m.range.location)
        }
    }

    /// A query parameter decoded the way `URLSearchParams` decodes it (`+` is a space); nil when malformed.
    private static func queryValue(_ name: String, in query: String) -> String? {
        for pair in query.split(separator: "&", omittingEmptySubsequences: true) {
            let parts = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            guard parts.first.map(String.init) == name else { continue }
            let raw = parts.count > 1 ? String(parts[1]) : ""
            return raw.replacingOccurrences(of: "+", with: " ").removingPercentEncoding
        }
        return nil
    }

    private static func humanizedTarget(_ target: String, source: NSString, at location: Int) -> String {
        let inLinkDestination =
            location >= 2 && source.substring(with: NSRange(location: location - 2, length: 2)) == "]("
        let needsBrackets =
            target.rangeOfCharacter(from: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "()")))
            != nil
        return inLinkDestination && needsBrackets ? "<\(target)>" : target
    }

    private static func replacingMatches(
        of regex: NSRegularExpression?, in text: String, with replacement: (NSTextCheckingResult, NSString) -> String?
    ) -> String {
        guard let regex else { return text }
        let source = text as NSString
        let out = NSMutableString(string: text)
        for m in regex.matches(in: text, range: NSRange(location: 0, length: source.length)).reversed() {
            if let value = replacement(m, source) { out.replaceCharacters(in: m.range, with: value) }
        }
        return out as String
    }
}
