import Foundation

/// What a session changed (`sessions.diff.get`): committed on its branch, or not committed yet.
struct SessionDiff: Decodable, Equatable {
    enum Scope: String, Hashable { case branch, working }

    struct File: Decodable, Equatable, Hashable, Identifiable {
        let status: String
        let path: String
        let added: Int
        let removed: Int
        let binary: Bool?

        var id: String { path }
        var name: String { path.split(separator: "/").last.map(String.init) ?? path }
        var folder: String { path.split(separator: "/").dropLast().joined(separator: "/") }
        /// The letter for it; a file git does not track yet is a new one.
        var mark: String { status.hasPrefix("?") ? "A" : String(status.prefix(1)) }
    }

    let files: [File]
    let totalAdded: Int
    let totalRemoved: Int
    let selectedFile: String?
    let patch: String?
    let binary: Bool?
    let truncated: Bool?
}

/// One line of a file's changes as the screen shows it.
struct DiffLine: Equatable, Identifiable {
    enum Kind { case added, removed, context, gap, note }

    let id: Int
    let kind: Kind
    /// Its line in the file as it is now; for a removed line, in the file as it was.
    let number: Int?
    let text: String

    /// The line for a narrow screen: its indent apart, so a long line goes on under its own start, and room to break
    /// between any two characters (a break the system picks puts a hyphen into the code).
    var wrapping: (indent: String, text: String) {
        let plain = text.replacingOccurrences(of: "\t", with: "  ")
        let indent = plain.prefix { $0 == " " }
        let code = plain.dropFirst(indent.count)
        return (
            String(indent.prefix(Self.widestIndent)),
            code.isEmpty ? " " : code.map(String.init).joined(separator: "\u{200B}")
        )
    }
    private static let widestIndent = 16

    /// Reads a unified diff of one file. The header goes, except what it alone says (a rename, a mode); a hunk's
    /// `@@` line becomes a gap with the function it names.
    static func parse(_ patch: String) -> [DiffLine] {
        var lines: [DiffLine] = []
        var notes: [String] = []
        var old = 0
        var new = 0
        var inHunk = false
        func add(_ kind: Kind, _ number: Int?, _ text: Substring) {
            lines.append(DiffLine(id: lines.count, kind: kind, number: number, text: String(text)))
        }
        var raws = patch.replacingOccurrences(of: "\r\n", with: "\n").split(
            separator: "\n", omittingEmptySubsequences: false)
        if raws.last?.isEmpty == true { raws.removeLast() }
        for raw in raws {
            if raw.hasPrefix("diff --git ") {
                inHunk = false
            } else if let hunk = raw.wholeMatch(of: /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)/) {
                old = Int(hunk.1) ?? 0
                new = Int(hunk.2) ?? 0
                inHunk = true
                // The first lines of a file have nothing hidden before them.
                if !lines.isEmpty || new > 1 { add(.gap, nil, hunk.3) }
            } else if !inHunk {
                if raw.contains(#/^(rename|copy) (from|to) |^(old|new|new file|deleted file) mode /#) {
                    notes.append(String(raw))
                }
            } else if raw.hasPrefix("+") {
                add(.added, new, raw.dropFirst())
                new += 1
            } else if raw.hasPrefix("-") {
                add(.removed, old, raw.dropFirst())
                old += 1
            } else if raw.hasPrefix("\\") {
                add(.note, nil, raw.dropFirst(2))
            } else {
                add(.context, new, raw.dropFirst())
                old += 1
                new += 1
            }
        }
        guard lines.isEmpty else { return lines }
        return notes.enumerated().map { DiffLine(id: $0, kind: .note, number: nil, text: $1) }
    }
}
