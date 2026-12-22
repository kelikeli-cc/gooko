import SwiftUI

extension EnvironmentValues {
    /// Opens the new-task sheet the root owns (`RootTabsView`), so a deep link closes it and a task started in another
    /// project opens under that project's page.
    @Entry var openNewTask: (NewTaskSeed) -> Void = { _ in }
    /// Selects one of the root's tabs (the chat's title menu opens the inbox).
    @Entry var openTab: (AppTab) -> Void = { _ in }
    /// Swaps the conversation on screen for another in the same stack (`HomeRoute.switching`); nil outside a stack.
    @Entry var switchConversation: ((String) -> Void)? = nil
}

/// The app's tabs: Home (assistants, then projects, two levels: the map), "For you" (the list of tasks), and search.
enum AppTab: String, Hashable {
    case home, inbox, search
}

struct RootTabsView: View {
    @Bindable var appState: AppState
    /// Not restored across launches: a cold launch always opens Home, on the assistant last talked with.
    @State private var tab: AppTab = .home
    @State private var homePath: [HomeRoute]
    /// What the launch opened by itself.
    @State private var launchPath: [HomeRoute]
    /// Nothing opened, switched or sent to the background since launch. A launch that found no assistant yet (first
    /// pairing, a purged cache) opens one once the list arrives; a notification tapped at launch replaces what is on
    /// screen in place.
    @State private var untouchedSinceLaunch = true
    @Environment(\.scenePhase) private var scenePhase
    @State private var inboxPath: [HomeRoute] = []
    @State private var searchPath: [HomeRoute] = []
    @State private var showSettings = false
    @State private var newTaskSeed: NewTaskSeed?

    init(appState: AppState) {
        self.appState = appState
        // `bootstrap()` has restored the cached list before this view exists, so the first frame is already the chat.
        let launch = HomeRoute.launch(
            assistantId: appState.launchConversationId, pendingDeepLink: appState.pendingDeepLinkConversationId)
        _homePath = State(initialValue: launch)
        _launchPath = State(initialValue: launch)
    }

    var body: some View {
        // The list's badge is red, so it counts only what has stopped on the person (`TaskInbox.badgeCount`).
        let blocking = TaskInbox.badgeCount(appState.tasks)

        TabView(selection: $tab) {
            Tab(L10n.t("tab.home"), systemImage: "house", value: AppTab.home) {
                HomeShellView(
                    appState: appState,
                    path: $homePath,
                    onOpenSettings: { showSettings = true },
                    onNewTask: { newTaskSeed = NewTaskSeed() }
                )
            }
            Tab(L10n.t("home.inbox"), systemImage: "tray", value: AppTab.inbox) {
                NavigationStack(path: $inboxPath) {
                    TasksView(appState: appState, onOpenConversation: { inboxPath.append(.conversation($0)) })
                        .navigationDestination(for: HomeRoute.self) { route in
                            HomeDestination(appState: appState, route: route, path: $inboxPath)
                        }
                }
            }
            .badge(blocking)
            Tab(value: AppTab.search, role: .search) {
                SearchTabView(appState: appState, path: $searchPath)
            }
        }
        .environment(\.openNewTask) { newTaskSeed = $0 }
        .environment(\.openTab) { target in
            // Leaving a chat for another tab leaves it: back on this tab is its list. And the inbox opens on itself,
            // not on a conversation left open in its stack.
            withTransaction(\.disablesAnimations, true) {
                switch tab {
                case .home: homePath = HomeRoute.leavingConversations(homePath)
                case .inbox: inboxPath = HomeRoute.leavingConversations(inboxPath)
                case .search: searchPath = HomeRoute.leavingConversations(searchPath)
                }
                if target == .inbox { inboxPath = [] }
            }
            tab = target
        }
        .onChange(of: appState.launchConversationId) { _, id in
            // Also in place of what the launch opened, when that assistant turns out to be gone.
            guard untouchedSinceLaunch, let id, tab == .home, homePath.isEmpty || homePath == launchPath,
                !showSettings, newTaskSeed == nil, appState.pendingDeepLinkConversationId == nil,
                !launchPath.contains(where: { route in
                    appState.conversations.homeAssistants.contains { route == .conversation($0.id) }
                })
            else { return }
            launchPath = [.conversation(id)]
            withTransaction(\.disablesAnimations, true) { homePath = launchPath }
        }
        // Anything the person opens first wins over the launch's chat.
        .onChange(of: homePath) { _, path in
            if path != launchPath { untouchedSinceLaunch = false }
        }
        .onChange(of: tab) { untouchedSinceLaunch = false }
        .onChange(of: showSettings) { _, shown in if shown { untouchedSinceLaunch = false } }
        .onChange(of: newTaskSeed) { _, seed in if seed != nil { untouchedSinceLaunch = false } }
        .onChange(of: scenePhase) { _, phase in if phase == .background { untouchedSinceLaunch = false } }
        .sheet(isPresented: $showSettings) {
            NavigationStack {
                ConnectionSettingsView(appState: appState)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button(L10n.t("common.done")) { showSettings = false }
                        }
                    }
            }
        }
        .sheet(item: $newTaskSeed) { seed in
            NewTaskSheet(appState: appState, seed: seed) { id, project in
                openOnHome(id, project: project, isSession: true)
            }
        }
        // What archiving a session with its task left behind, whichever screen finished it.
        .alert(
            L10n.t("tasks.sessionKept"),
            isPresented: Binding(
                get: { appState.board.keptNote != nil }, set: { if !$0 { appState.board.keptNote = nil } })
        ) {
            Button(L10n.t("common.close"), role: .cancel) { appState.board.keptNote = nil }
        } message: {
            Text(appState.board.keptNote ?? "")
        }
        // A mention chip opens its conversation in the tab it was tapped in.
        .onChange(of: appState.pendingMentionConversationId) { _, target in
            guard let target else { return }
            switch tab {
            case .home: homePath = HomeRoute.afterMention(homePath, target: target)
            case .inbox: inboxPath = HomeRoute.afterMention(inboxPath, target: target)
            case .search: searchPath = HomeRoute.afterMention(searchPath, target: target)
            }
            appState.pendingMentionConversationId = nil
        }
        .onChange(of: appState.pendingDeepLinkConversationId, initial: true) { _, target in
            guard let target else { return }
            showSettings = false
            newTaskSeed = nil
            let conversation = appState.conversations.first { $0.id == target }
            openOnHome(target, project: conversation?.project, isSession: conversation?.kind == "session")
            appState.pendingDeepLinkConversationId = nil
        }
    }

    private func openOnHome(_ id: String, project: String?, isSession: Bool) {
        let inPlace = untouchedSinceLaunch && tab == .home
        tab = .home
        let path = HomeRoute.home(
            for: id, project: project, isSession: isSession, projects: appState.projects.map(\.id))
        // A notification tapped at launch replaces the launch's chat (or empty Home) in place rather than sliding
        // over it; any later one slides in as usual.
        if inPlace {
            withTransaction(\.disablesAnimations, true) { homePath = path }
        } else {
            homePath = path
        }
    }
}

/// What a route shows, the same in every tab's stack.
struct HomeDestination: View {
    @Bindable var appState: AppState
    let route: HomeRoute
    @Binding var path: [HomeRoute]

    var body: some View {
        switch route {
        case .project(let projectId):
            ProjectSessionsView(
                appState: appState, projectId: projectId, onOpenConversation: { path.append(.conversation($0)) })
        case .tasks(let shelf):
            TaskShelfView(appState: appState, shelf: shelf, onOpenConversation: { path.append(.conversation($0)) })
        case .conversation(let conversationId, let jumpSeq, let archived, let archivedTitle):
            ChatView(
                appState: appState,
                conversationId: conversationId,
                initialJumpSeq: jumpSeq,
                isArchived: archived,
                archivedTitle: archivedTitle
            )
            .modifier(
                ChatSwitchFade(fades: appState.switchFadeConversationId == conversationId) {
                    appState.switchFadeConversationId = nil
                }
            )
            // Inside the id: a switch is a new chat coming on screen.
            .onAppear { appState.noteOpened(conversationId) }
            // Below the fade: a switch swaps the route at the same depth, and the fade starts over with the new one.
            .id("\(conversationId)-\(jumpSeq ?? 0)")
            .environment(\.switchConversation) { target in
                appState.switchFadeConversationId = target
                withTransaction(\.disablesAnimations, true) { path = HomeRoute.switching(path, to: target) }
            }
            // A conversation is the whole screen: its composer sits where the tab bar would.
            .toolbarVisibility(.hidden, for: .tabBar)
        }
    }
}
