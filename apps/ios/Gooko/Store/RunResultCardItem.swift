import Foundation

/// Optional remaining background-notes section below run-result cards, already formatted on the server.
public struct RunResultCardsRest: Sendable, Equatable {
    public let label: String
    public let body: String

    public init(label: String, body: String) {
        self.label = label
        self.body = body
    }
}

/// A delegation result card carried inside a projected `notes` notice, mirroring Desktop `RunResultCards.tsx`.
public struct RunResultCardItem: Sendable, Equatable {
    public enum State: String, Sendable, Equatable {
        case done
        case asking
        case error
        case stopped
    }

    public let conversationId: String
    public let title: String
    public let state: State
    public let reply: String
    public let at: Double
    public let cut: Bool
    public let questions: [String]
    public let files: [String: FileObject]
    public let embeddedFileIds: [String]
    public let galleryIds: [String]

    public init(
        conversationId: String,
        title: String,
        state: State,
        reply: String,
        at: Double,
        cut: Bool = false,
        questions: [String] = [],
        files: [String: FileObject] = [:],
        embeddedFileIds: [String] = [],
        galleryIds: [String] = []
    ) {
        self.conversationId = conversationId
        self.title = title
        self.state = state
        self.reply = reply
        self.at = at
        self.cut = cut
        self.questions = questions
        self.files = files
        self.embeddedFileIds = embeddedFileIds
        self.galleryIds = galleryIds
    }

    public init(from card: RunResultCard) {
        self.init(
            conversationId: card.conversationId,
            title: card.title,
            state: State(rawValue: card.state) ?? .done,
            reply: card.reply,
            at: card.at,
            cut: card.cut == true,
            questions: card.questions ?? [],
            files: card.files ?? [:],
            embeddedFileIds: card.embeddedFileIds ?? [],
            galleryIds: card.galleryIds ?? []
        )
    }

    /// Resolved gallery visuals (`galleryIds` present in `files`, renderable inline images).
    public var galleryFiles: [FileObject] {
        galleryIds.compactMap { id in
            guard let f = files[id], f.isRenderableInlineImage else { return nil }
            return f
        }
    }

    /// Mirrors Desktop `isExpandedRunCard`: opens directly when awaiting a decision or carrying visuals.
    public var isExpanded: Bool {
        state == .asking || !galleryFiles.isEmpty || !questions.isEmpty
            || files.values.contains { $0.isRenderableInlineImage || $0.isVideo }
    }

    public var plainSnippet: String {
        Self.plainPreview(GookoURI.humanize(reply, files: files))
    }

    public var formattedClock: String {
        let date = Date(timeIntervalSince1970: at / 1000)
        let cal = Calendar.current
        let hour = cal.component(.hour, from: date)
        let minute = cal.component(.minute, from: date)
        return String(format: "%02d:%02d", hour, minute)
    }

    /// Strips fenced code blocks, hidden Gooko tags, and inline Markdown for a clean single-line snippet.
    public static func plainPreview(_ text: String) -> String {
        var s = String(text.prefix(4096))
        s = s.replacingOccurrences(of: #"<!--gooko:[\s\S]*?(?:-->|$)"#, with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: #"(`{3,}|~{3,})[\s\S]*?(?:\1|$)"#, with: " ", options: .regularExpression)
        s = s.replacingOccurrences(of: #"<br\s*/?>"#, with: " ", options: [.regularExpression, .caseInsensitive])
        s = s.replacingOccurrences(
            of: #"!\[([^\]\n]*)\]\((?:[^()\s\n]|\([^()\s\n]*\))*\)"#, with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(
            of: #"\[([^\]\n]*)\]\((?:[^()\s\n]|\([^()\s\n]*\))*\)"#, with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(
            of: #"(?:^|\n)[ \t]*(?:#{1,6}\s+|>\s*|[-*+]\s+)"#, with: " ", options: .regularExpression)
        s = s.replacingOccurrences(of: #"(?:^|\s)#{1,6}\s+"#, with: " ", options: .regularExpression)
        s = s.replacingOccurrences(of: #"(\*\*|__|~~)([^\n]*?)\1"#, with: "$2", options: .regularExpression)
        s = s.replacingOccurrences(of: #"`([^`\n]+)`"#, with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
