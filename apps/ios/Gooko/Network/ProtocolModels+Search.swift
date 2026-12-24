import Foundation

// Search and history around a message (aligned with src/protocol.ts).

public struct SearchIndexingProgress: Codable, Sendable, Equatable {
    public let done: Int
    public let total: Int
}

public struct SearchConversationHit: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let kind: String
    public let title: String
    public let project: String?
    public let branch: String?
    public let archived: Bool
    public let updatedAt: Double
    public let preview: String?
    public let pr: ConversationPrSummary?
}

public struct SearchEntityHit: Codable, Sendable, Equatable, Identifiable {
    public var id: String { "\(kind):\(key):\(conversationId):\(seq)" }
    public let kind: String
    public let key: String
    public let title: String
    public let subtitle: String?
    public let url: String?
    public let iconKind: String?
    public let conversationId: String
    public let conversationTitle: String
    public let conversationKind: String
    public let project: String?
    public let archived: Bool
    public let seq: Int
    public let entryId: String
    public let timestampMs: Double
    public let count: Int
    public let prTone: PrTone?
    public let prNumber: Int?
}

public struct SearchMessageHit: Codable, Sendable, Equatable, Identifiable {
    public var id: String { "\(conversationId):\(seq)" }
    public let conversationId: String
    public let conversationTitle: String
    public let conversationKind: String
    public let project: String?
    public let archived: Bool
    public let seq: Int
    public let entryId: String
    public let role: String
    public let timestampMs: Double
    public let snippet: String
    public let highlights: [[Int]]
}

public struct SearchResponse: Codable, Sendable, Equatable {
    public let query: String
    public let tookMs: Double
    public let indexing: SearchIndexingProgress?
    public let conversations: [SearchConversationHit]
    public let entities: [SearchEntityHit]
    public let messages: [SearchMessageHit]
    public let totalMessages: Int?

    public static let empty = SearchResponse(
        query: "",
        tookMs: 0,
        indexing: nil,
        conversations: [],
        entities: [],
        messages: [],
        totalMessages: nil
    )
}

public struct HistoryAroundResponse: Codable, Sendable, Equatable {
    public let conversation: String
    public let epoch: Int
    public let entries: [ProjectedEntry]
    public let total: Int
    public let hasOlder: Bool
    public let hasNewer: Bool
    public let info: ConversationInfo?
}
