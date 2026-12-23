import Foundation

/// What to ask next in a ready, idle session: the step the server puts forward (`next` of `session_info`,
/// src/sessions/next-steps.ts), whose message is sent as the person's own. Only a step that is a message: merging and
/// marking as done have their own controls here.
struct SessionNextAction: Equatable {
    let title: String
    let symbol: String
    let prompt: String

    static func resolve(conversation: ConversationInfo, info: JSONValue?) -> SessionNextAction? {
        guard conversation.kind == "session",
            conversation.setup == "ready",
            !conversation.running,
            let next = info?["next"]?.stringValue,
            let step = info?["steps"]?.arrayValue?.first(where: { $0["kind"]?.stringValue == next }),
            let prompt = step["prompt"]?.stringValue,
            let (title, symbol) = button(next)
        else { return nil }
        return SessionNextAction(title: title, symbol: symbol, prompt: prompt)
    }

    /// None for a step this version does not know.
    private static func button(_ kind: String) -> (title: String, symbol: String)? {
        switch kind {
        case "resolve_conflicts": (L10n.t("session.next.resolveConflicts"), "arrow.triangle.branch")
        case "fix_ci": (L10n.t("session.next.fixCi"), "wrench.and.screwdriver")
        case "address_reviews": (L10n.t("session.next.addressReviews"), "text.bubble")
        case "open_pr": (L10n.t("session.next.commitAndPr"), "arrow.up.circle")
        default: nil
        }
    }
}
