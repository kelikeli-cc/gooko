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
    /// It stands open: it waits on the person, or has pictures to see (src/run-card-view.ts).
    public let isExpanded: Bool
    /// What a closed card says of its reply, on one line.
    public let preview: String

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
        galleryIds: [String] = [],
        isExpanded: Bool = false,
        preview: String = ""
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
        self.isExpanded = isExpanded
        self.preview = preview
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
            galleryIds: card.galleryIds ?? [],
            isExpanded: card.expanded == true,
            preview: card.preview ?? ""
        )
    }

    /// Resolved gallery visuals (`galleryIds` present in `files`, renderable inline images).
    public var galleryFiles: [FileObject] {
        galleryIds.compactMap { id in
            guard let f = files[id], f.isRenderableInlineImage else { return nil }
            return f
        }
    }

    public var formattedClock: String {
        let date = Date(timeIntervalSince1970: at / 1000)
        let cal = Calendar.current
        let hour = cal.component(.hour, from: date)
        let minute = cal.component(.minute, from: date)
        return String(format: "%02d:%02d", hour, minute)
    }
}
