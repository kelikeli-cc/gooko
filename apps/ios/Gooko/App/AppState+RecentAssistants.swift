import Foundation

/// Which assistants the person talks with, the last one opened first: the app opens on the last, and a chat's bar has
/// the one before it a tap away.
enum RecentAssistants {
    static let defaultsKey = "gooko.recentAssistants"

    static func opening(_ id: String, _ recent: [String]) -> [String] {
        [id] + recent.filter { $0 != id }
    }

    /// The one to go to from `current`: the last one opened before it, or the first Home lists when none was. Never
    /// changed by who has news: a button that turns into another one under the finger is pressed by mistake.
    static func other(than current: String, recent: [String], assistants: [ConversationInfo]) -> ConversationInfo? {
        let others = assistants.filter { $0.id != current }
        return recent.lazy.compactMap { id in others.first { $0.id == id } }.first ?? others.first
    }

    /// What a cold launch opens: the last one opened, the person's Gooko when there is none (or it is gone).
    static func launch(recent: [String], assistants: [ConversationInfo]) -> String? {
        recent.first { id in assistants.contains { $0.id == id } } ?? assistants.first { $0.kind == "main" }?.id
    }
}

extension AppState {
    var launchConversationId: String? {
        RecentAssistants.launch(recent: recentAssistantIds, assistants: conversations.homeAssistants)
    }

    func forgetRecentAssistants() {
        recentAssistantIds = []
        UserDefaults.standard.removeObject(forKey: RecentAssistants.defaultsKey)
    }

    /// A chat came on screen.
    func noteOpened(_ id: String) {
        guard recentAssistantIds.first != id, conversations.homeAssistants.contains(where: { $0.id == id }) else {
            return
        }
        recentAssistantIds = RecentAssistants.opening(id, recentAssistantIds)
        UserDefaults.standard.set(recentAssistantIds, forKey: RecentAssistants.defaultsKey)
    }
}
