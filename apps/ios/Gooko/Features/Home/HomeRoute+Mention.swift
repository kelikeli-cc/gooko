extension HomeRoute {
    /// Where a tapped mention chip leads from `path`: back to the target's conversation when it is already in the
    /// stack (mentions back and forth do not grow it), nowhere when it is the one on screen, else one step deeper.
    static func afterMention(_ path: [HomeRoute], target: String) -> [HomeRoute] {
        let index = path.lastIndex {
            if case .conversation(let id, _, _, _) = $0 { return id == target }
            return false
        }
        if let index { return Array(path[...index]) }
        return path + [.conversation(target)]
    }

    /// Home's stack at a cold launch: straight into the assistant last talked with (Home one swipe back), unless a
    /// notification or a link is about to open another conversation, or there is none yet (no cached list).
    static func launch(assistantId: String?, pendingDeepLink: String?) -> [HomeRoute] {
        guard pendingDeepLink == nil, let assistantId else { return [] }
        return [.conversation(assistantId)]
    }

    /// The stack after switching conversations from a chat's bar: back to the target when it is already in the
    /// stack, else the conversation on top is swapped for it (switching never grows the stack, and Back still leads
    /// where it did).
    static func switching(_ path: [HomeRoute], to target: String) -> [HomeRoute] {
        let index = path.lastIndex {
            if case .conversation(let id, _, _, _) = $0 { return id == target }
            return false
        }
        if let index { return Array(path[...index]) }
        guard case .conversation = path.last else { return path + [.conversation(target)] }
        return path.dropLast() + [.conversation(target)]
    }

    /// A tab's stack once its chat is left for another tab (the title menu): the conversations on top go, so coming back
    /// to the tab shows its list, not the chat with the tab bar hidden again.
    static func leavingConversations(_ path: [HomeRoute]) -> [HomeRoute] {
        var path = path
        while case .conversation = path.last { path.removeLast() }
        return path
    }

    /// Home's stack for a conversation opened from outside (a notification, a link, a task just started): a session
    /// under its project's page, so Back lands where it lives; an assistant straight off Home.
    static func home(
        for id: String, project: String?, isSession: Bool, projects: [String]
    ) -> [HomeRoute] {
        guard isSession else { return [.conversation(id)] }
        return [.project(HomeProjectItem.routeId(project: project, projects: projects)), .conversation(id)]
    }
}
