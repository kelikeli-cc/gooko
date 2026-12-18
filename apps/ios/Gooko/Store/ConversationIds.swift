import Foundation

/// What a conversation id says by itself (src/shared/conversation-ids.ts): `main_<user>` is a person's own Gooko,
/// `assistant_<user>_<slug>` an assistant; sessions and runs never have `_`. For when only the id is known: a listed
/// conversation has its `kind`.
enum ConversationIds {
    private static let mainPrefix = "main_"
    private static let assistantPrefix = "assistant_"

    static func isMain(_ id: String) -> Bool { id.hasPrefix(mainPrefix) }

    static func isAssistant(_ id: String) -> Bool { parseAssistant(id) != nil }

    /// A person's Gooko or an assistant.
    static func isLongTerm(_ id: String) -> Bool { isMain(id) || id.hasPrefix(assistantPrefix) }

    /// The person and slug of an assistant's conversation id.
    static func parseAssistant(_ id: String) -> (userId: String, slug: String)? {
        guard id.hasPrefix(assistantPrefix) else { return nil }
        let parts = id.dropFirst(assistantPrefix.count).split(separator: "_", omittingEmptySubsequences: false)
        guard parts.count == 2, !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
        return (String(parts[0]), String(parts[1]))
    }

    /// What an assistant's default bubble color is hashed from: the person and the assistant, not how its id is
    /// spelled, so the color stays (apps/desktop/src/views/Conversation.tsx resolveBubbleTone does the same).
    static func colorSeed(_ id: String) -> String {
        parseAssistant(id).map { "\($0.userId):\($0.slug)" } ?? id
    }

    /// The kind an id alone says: "main", "assistant", or "session" for anything else.
    static func kind(of id: String) -> String {
        isMain(id) ? "main" : isAssistant(id) ? "assistant" : "session"
    }
}
