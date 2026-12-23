import Testing

@testable import Gooko

@Suite("Mention navigation")
struct MentionNavigationTests {
    @Test("A chip pushes its conversation, so Back returns to the one it was in")
    func push() {
        #expect(
            HomeRoute.afterMention([.conversation("main")], target: "assistant_biscuit") == [
                .conversation("main"), .conversation("assistant_biscuit"),
            ])
        #expect(
            HomeRoute.afterMention([.project("app"), .conversation("s1")], target: "main") == [
                .project("app"), .conversation("s1"), .conversation("main"),
            ]
        )
    }

    @Test("A conversation already in the stack is popped back to, not pushed again")
    func popBack() {
        let path: [HomeRoute] = [.conversation("main"), .conversation("assistant_biscuit")]
        #expect(HomeRoute.afterMention(path, target: "main") == [.conversation("main")])
        let deep: [HomeRoute] = [
            .project("app"), .conversation("s1", jumpSeq: 4), .conversation("main"), .conversation("assistant_biscuit"),
        ]
        #expect(HomeRoute.afterMention(deep, target: "s1") == [.project("app"), .conversation("s1", jumpSeq: 4)])
        // Back and forth never grows the stack.
        var stack: [HomeRoute] = [.conversation("main")]
        for target in ["assistant_biscuit", "main", "assistant_biscuit", "main"] {
            stack = HomeRoute.afterMention(stack, target: target)
        }
        #expect(stack == [.conversation("main")])
    }

    @Test("The conversation on screen stays as it is")
    func same() {
        let path: [HomeRoute] = [.conversation("main"), .conversation("assistant_biscuit")]
        #expect(HomeRoute.afterMention(path, target: "assistant_biscuit") == path)
        #expect(HomeRoute.afterMention([.conversation("main")], target: "main") == [.conversation("main")])
    }
}

@Suite("Launch and switching")
struct LaunchNavigationTests {
    @Test(
        "A cold launch opens an assistant over Home, unless a notification or link is opening another, or there is none"
    )
    func launch() {
        #expect(HomeRoute.launch(assistantId: "main", pendingDeepLink: nil) == [.conversation("main")])
        #expect(HomeRoute.launch(assistantId: "main", pendingDeepLink: "s1").isEmpty)
        #expect(HomeRoute.launch(assistantId: nil, pendingDeepLink: nil).isEmpty)
    }

    @Test("The title menu swaps the conversation on top, so Back still leads where it did and the stack never grows")
    func switching() {
        #expect(HomeRoute.switching([.conversation("main")], to: "pip") == [.conversation("pip")])
        #expect(
            HomeRoute.switching([.project("app"), .conversation("s1")], to: "pip") == [
                .project("app"), .conversation("pip"),
            ])
        // Already in the stack (a mention went deeper): back to it.
        #expect(
            HomeRoute.switching([.conversation("main"), .conversation("pip")], to: "main") == [.conversation("main")])
        var stack: [HomeRoute] = [.conversation("main")]
        for target in ["pip", "biscuit", "main", "pip"] {
            stack = HomeRoute.switching(stack, to: target)
        }
        #expect(stack == [.conversation("pip")])
        // Leaving the chats for another tab: back on this one is its list, under any chain of mentions.
        #expect(HomeRoute.leavingConversations([.conversation("main"), .conversation("pip")]).isEmpty)
        #expect(HomeRoute.leavingConversations([.project("app"), .conversation("s1")]) == [.project("app")])
        #expect(HomeRoute.leavingConversations([.project("site")]) == [.project("site")])
        // Nothing on top to swap (not reachable from a chat, but total): it opens on top.
        #expect(HomeRoute.switching([], to: "main") == [.conversation("main")])
    }
}

@Suite("Chat switcher")
struct ChatSwitcherTests {
    private func conv(
        _ id: String, kind: String, updatedAt: Double = 0, setup: String = "ready", running: Bool = false,
        unread: Bool = false
    ) -> ConversationInfo {
        ConversationInfo(
            id: id, kind: kind, title: id, cwd: "/tmp", project: nil, branch: nil, origin: "gooko",
            setup: setup, setupStage: nil, error: nil, running: running, createdAt: 0, extraDirs: [],
            workspaces: nil, model: nil, unread: unread, unsentMessage: nil, updatedAt: updatedAt, preview: nil,
            lastClientDeviceId: nil, pr: nil)
    }

    @Test("The menu lists the assistants as Home does: Gooko first, then by latest activity, no sessions or archived")
    func order() {
        let list = [
            conv("pip", kind: "assistant", updatedAt: 5), conv("s1", kind: "session", updatedAt: 9),
            conv("main", kind: "main", updatedAt: 1), conv("old", kind: "assistant", updatedAt: 2, setup: "archived"),
            conv("biscuit", kind: "assistant", updatedAt: 7),
        ]
        #expect(list.homeAssistants.map(\.id) == ["main", "biscuit", "pip"])
    }

    @Test(
        "The app opens on the assistant last talked with; the one before it is the other in its bar, whoever has news")
    func recentAssistants() {
        let assistants = [
            conv("main", kind: "main"), conv("pip", kind: "assistant", updatedAt: 9, unread: true),
            conv("biscuit", kind: "assistant", updatedAt: 1),
        ]
        func other(_ current: String, _ recent: [String]) -> String? {
            RecentAssistants.other(than: current, recent: recent, assistants: assistants)?.id
        }
        var recent: [String] = []
        // Nothing opened yet: Gooko; beside it the first of the rest.
        #expect(RecentAssistants.launch(recent: recent, assistants: assistants) == "main")
        #expect(other("main", recent) == "pip")
        for id in ["main", "biscuit"] { recent = RecentAssistants.opening(id, recent) }
        #expect(RecentAssistants.launch(recent: recent, assistants: assistants) == "biscuit")
        #expect(other("biscuit", recent) == "main")
        // Back and forth between two; the same before the switch has been noted and after.
        #expect(other("main", recent) == "biscuit")
        recent = RecentAssistants.opening("main", recent)
        #expect(recent == ["main", "biscuit"] && other("main", recent) == "biscuit")
        // One that is gone is passed over, and alone there is no other.
        #expect(RecentAssistants.launch(recent: ["gone", "pip"], assistants: assistants) == "pip")
        #expect(other("main", ["main", "gone"]) == "pip")
        #expect(RecentAssistants.other(than: "main", recent: recent, assistants: [assistants[0]]) == nil)
    }

    @Test("One word per assistant: working beats unread beats a draft, and nothing when quiet")
    func status() {
        let busy = conv("a", kind: "assistant", running: true, unread: true)
        #expect(ChatSwitcherMenu.status(of: busy, hasDraft: true) == L10n.t("home.running"))
        let unread = conv("a", kind: "assistant", unread: true)
        #expect(ChatSwitcherMenu.status(of: unread, hasDraft: true) == L10n.t("home.unreadA11y"))
        let quiet = conv("a", kind: "assistant")
        #expect(ChatSwitcherMenu.status(of: quiet, hasDraft: true) == L10n.t("chat.switcher.draft"))
        #expect(ChatSwitcherMenu.status(of: quiet, hasDraft: false) == nil)
    }
}
