import Foundation

// What `conversations.records.list` answers (aligned with src/protocol.ts).

/// What of one conversation `conversations.records.list` lists.
public enum RecordKind: String, Codable, Sendable, CaseIterable, Identifiable {
    case message, media, file, link

    public var id: String { rawValue }
}

public struct MessageRecord: Codable, Sendable, Equatable {
    public let role: String
    /// Who wrote a `user` message that another assistant sent.
    public let senderName: String?
    public let snippet: String
    public let highlights: [[Int]]
}

public struct LinkRecord: Codable, Sendable, Equatable {
    public let url: String
    public let title: String
    public let host: String
    public let iconKind: String?
}

/// A message, a picture or video, a file or a link of one conversation, and where it is.
public struct ConversationRecord: Decodable, Sendable, Equatable, Identifiable {
    public enum Content: Sendable, Equatable {
        case message(MessageRecord)
        case media(FileObject)
        case file(FileObject)
        case link(LinkRecord)
    }

    public let seq: Int
    public let entryId: String
    public let timestampMs: Double
    public let content: Content

    /// A message is listed once, and so are a file and a link: where they came up last.
    public var id: String {
        switch content {
        case .message: "message:\(seq)"
        case .media(let file), .file(let file): "file:\(file.id)"
        case .link(let link): "link:\(link.url)"
        }
    }

    private enum CodingKeys: String, CodingKey {
        case kind, seq, entryId, timestampMs, file
    }

    public init(seq: Int, entryId: String, timestampMs: Double, content: Content) {
        self.seq = seq
        self.entryId = entryId
        self.timestampMs = timestampMs
        self.content = content
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        seq = try container.decode(Int.self, forKey: .seq)
        entryId = try container.decode(String.self, forKey: .entryId)
        timestampMs = try container.decode(Double.self, forKey: .timestampMs)
        content =
            switch try container.decode(RecordKind.self, forKey: .kind) {
            case .message: .message(try MessageRecord(from: decoder))
            case .media: .media(try container.decode(FileObject.self, forKey: .file))
            case .file: .file(try container.decode(FileObject.self, forKey: .file))
            case .link: .link(try LinkRecord(from: decoder))
            }
    }
}

/// One page of them, newest first; `cursor` (absent: that was all) asks for the ones before.
public struct ConversationRecordsResponse: Decodable, Sendable, Equatable {
    public let records: [ConversationRecord]
    public let cursor: String?
    public let indexing: SearchIndexingProgress?
}
